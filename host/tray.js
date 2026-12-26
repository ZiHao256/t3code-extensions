// apiVersion 7：host.tray 让扩展在菜单栏放一个图标（manifest 要声明 permissions: ["tray"]），点开是原生菜单（items）
// 或弹出小窗（popover）。图标、菜单由主进程显示（tray-main.cjs），扩展 id 由宿主按调用方填。
// 9 起 Windows 也能用（任务栏通知区域）：图标按平台画（tray-icon.js），主进程那边的环境（深浅色、缩放）变了就重画。
// 弹出小窗：宿主 window.open 一个 about:blank 小窗（主进程把它做成菜单栏下面的面板），把 T3 窗口的样式和主题照搬过去，
// 扩展的 React 组件经 host.tray.Popover 用 portal 画进去：还在 T3 的 React 树里，hooks、T3 的数据都照常能用。
// 停用、卸载时宿主去掉图标和小窗，T3 窗口关掉、重载时主进程去掉。
const hasTray = (rec) => rec.manifest.permissions?.includes("tray") === true;
const traySelectListeners = new Map(); // 扩展 id -> Set<fn>
const trayPopups = new Map(); // 扩展 id -> { win, root, open, stop, token, opening, subs }
const trayRedraws = new Map(); // 扩展 id -> 按上次的内容重画（图标环境变了时调）
let trayHooked = false;
let trayEnv = null; // 主进程给的图标环境 { platform, dark, scale }
const PNG_URL_PREFIX = "data:image/png;base64,";
const ipcText = (error) => String(error?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:Error: )?(?:t3x: )?/, "");
// 小窗的底：页面透明（圆角、阴影由扩展的内容画），样式表照搬 T3 的，这几条放最后盖过 T3 给 body 的背景
const POPUP_BASE_CSS = "html,body{margin:0!important;padding:0!important;background:transparent!important;overflow:hidden!important;height:100%}.t3x-popover-root{height:100%}";

function popupOf(id) {
  let p = trayPopups.get(id);
  if (!p) trayPopups.set(id, (p = { win: null, root: null, open: false, stop: null, token: null, opening: null, subs: new Set() }));
  return p;
}
const emitPopup = (p) => {
  for (const fn of [...p.subs]) fn();
};
/** 小窗里的内容出错时画的提示：小窗页面是透明的，底色、圆角自己画。具体的错误在 设置 → 扩展 那一行。 */
function PopoverError() {
  const text = L("这个小窗出错了。关掉再点开会重试；还不行就到 T3 的 设置 → 扩展 里更新这个扩展。", "This popover ran into an error. Close it and open it again to retry; if that doesn’t help, update the extension in T3’s Settings → Extensions.");
  return React.createElement("div", { role: "alert", style: { padding: 16, borderRadius: 12, border: "1px solid var(--border)", background: "var(--popover)", color: "var(--popover-foreground)", fontSize: 13, lineHeight: "20px" } }, text);
}
const subscribePopup = (id) => (fn) => {
  const p = popupOf(id);
  p.subs.add(fn);
  return () => p.subs.delete(fn);
};

function hookTray(tray) {
  if (trayHooked) return;
  trayHooked = true;
  tray.onSelect((extId, itemId) => {
    for (const f of traySelectListeners.get(extId) ?? []) {
      try {
        f(itemId);
      } catch (error) {
        console.error(TAG, extId, "菜单栏点击处理出错", error);
      }
    }
  });
  tray.onEnv?.((env) => {
    trayEnv = env;
    for (const fn of [...trayRedraws.values()]) fn();
  });
  tray.onPopover?.((extId, open) => {
    const p = trayPopups.get(extId);
    if (!p) return;
    p.open = open === true;
    emitPopup(p);
  });
  tray.onReopen?.((extId, token, size) => {
    if (trayPopups.has(extId)) reopenPopup(extId, size, tray, token).catch((error) => console.error(TAG, extId, "打开菜单栏小窗失败", error));
  });
}

/** 把 T3 窗口 <head> 里的样式表复制到小窗并跟着增删改，<html> 的 class、style、lang、data-*（主题、深浅色）同步过去。 */
function mirrorDocument(doc) {
  const src = document;
  const clones = new Map();
  const base = doc.createElement("style");
  base.textContent = POPUP_BASE_CSS;
  doc.head.appendChild(base);
  const isStyle = (n) => n.nodeName === "STYLE" || (n.nodeName === "LINK" && /\bstylesheet\b/i.test(n.rel ?? ""));
  // 按源 <head> 里的顺序插：同优先级的规则谁在后谁赢，两边顺序要一样
  const add = (n) => {
    if (!isStyle(n) || clones.has(n)) return;
    const c = doc.importNode(n, true);
    clones.set(n, c);
    let next = n.nextElementSibling;
    while (next && !clones.has(next)) next = next.nextElementSibling;
    doc.head.insertBefore(c, next ? clones.get(next) : base);
  };
  const syncRoot = () => {
    const from = src.documentElement;
    const to = doc.documentElement;
    for (const a of [...to.attributes]) if (!from.hasAttribute(a.name)) to.removeAttribute(a.name);
    for (const a of from.attributes) to.setAttribute(a.name, a.value);
  };
  for (const n of src.head.children) add(n);
  syncRoot();
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.target === src.documentElement && r.type === "attributes") {
        syncRoot();
        continue;
      }
      if (r.type === "attributes") {
        const c = clones.get(r.target); // 样式节点改了 href、media、disabled 等
        if (c) r.target.hasAttribute(r.attributeName) ? c.setAttribute(r.attributeName, r.target.getAttribute(r.attributeName)) : c.removeAttribute(r.attributeName);
        continue;
      }
      for (const n of r.addedNodes) add(n);
      for (const n of r.removedNodes) {
        clones.get(n)?.remove();
        clones.delete(n);
      }
      const style = r.target.nodeName === "STYLE" ? r.target : r.target.parentNode?.nodeName === "STYLE" ? r.target.parentNode : null;
      if (style && clones.has(style)) clones.get(style).textContent = style.textContent; // 扩展 / T3 改了 <style> 的内容
    }
  });
  mo.observe(src.head, { childList: true, subtree: true, characterData: true, attributes: true });
  mo.observe(src.documentElement, { attributes: true });
  return () => mo.disconnect();
}

/**
 * 给带小窗的图标开 about:blank 小窗（主进程按 t3x-tray:<id>:<开窗口令> 认出来），已经有了就不重开。
 * 只看口令，不看 win.closed：主进程的小窗没了一定会发新口令，而 closed 和消息谁先到不一定。
 */
function ensurePopup(id, size, tray, token) {
  const p = popupOf(id);
  if (p.win && (!token || token === p.token)) return p;
  if (!token) throw new Error(L("开不了菜单栏小窗", "Couldn’t open the menu bar popover")); // 主进程那边小窗还在、这边丢了（不该发生）
  const win = window.open("about:blank", `t3x-tray:${id}:${token}`, `width=${size.width},height=${size.height}`);
  if (!win) throw new Error(L("开不了菜单栏小窗", "Couldn’t open the menu bar popover"));
  const doc = win.document;
  const root = doc.createElement("div");
  root.className = "t3x-popover-root";
  doc.body.appendChild(root);
  p.stop?.();
  p.stop = mirrorDocument(doc);
  // Esc 收起：扩展自己处理了（preventDefault）就不管
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented) tray.popover(id, false).catch(() => {});
  });
  Object.assign(p, { win, root, token, open: false });
  emitPopup(p);
  return p;
}

const POPUP_READY_MS = 400;
/** 新小窗能看了：样式表载完、画过一帧；一直载不完也不多等，免得点了图标没反应。 */
function popupReady(win) {
  const links = [...win.document.head.children].filter((n) => n.nodeName === "LINK" && !n.sheet && !n.disabled); // 停用的不会载入，也没有 load
  const settled = (link) => new Promise((resolve) => ["load", "error"].forEach((ev) => link.addEventListener(ev, resolve)));
  const painted = Promise.all(links.map(settled)).then(() => new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))));
  return Promise.race([painted, new Promise((resolve) => win.setTimeout(resolve, POPUP_READY_MS))]); // 用小窗的定时器：T3 窗口在后台时它自己的会被拖慢
}

/** macOS 上点图标：主进程已经销毁旧小窗，换一个新的，画好了叫它打开（原因见 tray-main.cjs 的 reopen）。 */
async function reopenPopup(id, size, tray, token) {
  const p = ensurePopup(id, size, tray, token);
  const win = (p.opening = p.win);
  await popupReady(win);
  if (p.opening !== win) return; // 等的时候扩展关了它、停用了、又换了窗口，或者同一个口令来了两次、已经打开过
  p.opening = null;
  await tray.popover(id, true);
}

// 只清这边：窗口由主进程销毁（clear、不带 popover 的 set、窗口关掉时），这里 close() 只会被它当成“收起”
function closePopup(id) {
  const p = trayPopups.get(id);
  if (!p) return;
  p.stop?.();
  Object.assign(p, { win: null, root: null, open: false, stop: null, token: null, opening: null });
  emitPopup(p);
}

function trayApi(rec, life) {
  const id = rec.manifest.id;
  const bridge = () => {
    if (!hasTray(rec)) throw new Error(L('host.tray 要在 permissions 里声明 "tray"', 'host.tray requires the "tray" permission'));
    if (!life.alive) throw new Error(L("扩展已停用", "The extension is disabled"));
    if (!serverBridge?.tray) throw new Error(L("菜单栏只能在 T3 Code Extensions 桌面版里用", "The menu bar is available only in the T3 Code Extensions desktop app."));
    return serverBridge.tray;
  };
  const send = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      throw new Error(ipcText(error));
    }
  };
  // icon：扩展包 assets 里的 PNG 路径，或者扩展自己画的 PNG data URL（比如带状态标签的图标）
  const iconUrl = (icon) => {
    if (icon === undefined || icon === null) return null;
    if (typeof icon === "string" && icon.startsWith(PNG_URL_PREFIX)) return icon;
    const url = typeof icon === "string" && rec.manifest.assets?.includes(icon) && Object.hasOwn(rec.files, icon) ? rec.files[icon] : undefined;
    if (typeof url === "string" && url.startsWith(PNG_URL_PREFIX)) return url;
    throw new Error(L(`icon 要是扩展包里声明的 PNG 或 PNG 的 data URL：${String(icon).slice(0, 80)}`, `icon must be a PNG declared in the extension’s assets or a PNG data URL: ${String(icon).slice(0, 80)}`));
  };
  // { onDark, onLight }：两张都要是能用的 PNG（缺一张时换了深浅才出错，这里就报）
  const iconOf = (icon) => {
    if (!icon || typeof icon !== "object") return iconUrl(icon);
    const pair = { onDark: iconUrl(icon.onDark), onLight: iconUrl(icon.onLight) };
    if (!pair.onDark || !pair.onLight) throw new Error(L("icon 的 onDark、onLight 都要给", "icon needs both onDark and onLight"));
    return pair;
  };
  let shown = false;
  let op = 0; // set / clear 的序号：图标画好、回执回来时已经有更新的操作，就不再往下走
  let last = null; // 最近一次 set 的内容：图标环境变了时按它重画（主进程拒收的不算，退回上一份收下的）
  let good = null;
  const redraw = () => last && set(last).catch((error) => console.error(TAG, id, "重画菜单栏图标失败", error));
  // 同一个扩展的 Popover / usePopover 都用这两个
  const subscribe = subscribePopup(id);
  function Popover({ children }) {
    const root = React.useSyncExternalStore(subscribe, () => trayPopups.get(id)?.root ?? null);
    const open = React.useSyncExternalStore(subscribe, () => trayPopups.get(id)?.open === true);
    // 小窗里出错只换掉小窗的内容，外面的图标、状态照常；开关一次小窗就重试
    return root ? bind.portal(React.createElement(Guard, { rec, resetKey: open, fallback: React.createElement(PopoverError) }, children), root) : null;
  }
  /**
   * 显示或更新菜单栏图标：{ title?, tooltip?, icon?（包里的 PNG、PNG 的 data URL，或 { onDark, onLight }）, template?（默认 true，单色图，宿主按平台着色）,
   *   status?: { color, text? }（状态点和状态文字）, items?: [{ id, label, detail?, tooltip?, disabled?, separatorBefore? }], popover?: { width, height } }。
   */
  async function set(spec = {}) {
    const { title, tooltip, icon, template, status, items, popover } = spec;
    const tray = bridge();
    const url = iconOf(icon);
    const st = trayStatus(status);
    if (st && !url) throw new Error(L("status 要和 icon 一起用", "status needs an icon"));
    hookTray(tray);
    if (!shown) {
      shown = true;
      trayRedraws.set(id, redraw);
      life.disposers.push(() => {
        if (trayRedraws.get(id) === redraw) trayRedraws.delete(id);
        closePopup(id);
        tray.clear(id).catch((error) => console.error(TAG, id, "去掉菜单栏图标失败", error));
      });
    }
    const mine = ++op;
    const mineSpec = (last = { ...spec }); // 自己的一份：resize 改大小时不动扩展的对象
    if (!trayEnv) {
      const env = await send(() => tray.env());
      trayEnv ??= env; // 等的时候推送先到了：推送的更新
    }
    let res;
    try {
      const look = await trayLook({ title, tooltip, icon: url, template, status: st }, trayEnv);
      if (mine !== op || !life.alive) return;
      res = await send(() => tray.set(id, { ...look, items, popover }));
    } catch (error) {
      if (last === mineSpec) last = good;
      throw error;
    }
    good = mineSpec;
    if (mine !== op || !life.alive) return;
    if (popover) ensurePopup(id, popover, tray, res?.openToken);
    else closePopup(id);
  }
  const platform = { win32: "windows", linux: "linux" }[serverBridge?.tray?.platform] ?? "macos";
  return Object.freeze({
    /** 这个平台上图标怎么显示：{ platform: "macos" | "windows" | "linux", inlineText（title、status.text 能不能显示在图标旁边，只有 macOS 能） }；不是桌面版时 null。 */
    features: serverBridge?.tray ? Object.freeze({ platform, inlineText: platform === "macos" }) : null,
    set,
    async clear() {
      const tray = bridge();
      op++;
      last = null;
      closePopup(id);
      return send(() => tray.clear(id));
    },
    /** 原生菜单项被点时调 fn(itemId)；返回取消函数，停用时自动取消。 */
    onSelect(fn) {
      const tray = bridge();
      if (typeof fn !== "function") throw new Error(L("onSelect 需要一个函数", "onSelect needs a function"));
      hookTray(tray);
      const set = traySelectListeners.get(id) ?? new Set();
      traySelectListeners.set(id, set);
      const wrapped = (itemId) => fn(itemId); // 同一个 fn 注册两次也各算一次
      set.add(wrapped);
      const off = () => {
        set.delete(wrapped);
        if (set.size === 0 && traySelectListeners.get(id) === set) traySelectListeners.delete(id);
      };
      life.disposers.push(off);
      return off;
    },
    /** 组件：把 children 画进弹出小窗（还在当前 React 树里，hooks 照常用）。小窗还没开时什么都不画。 */
    Popover,
    /** hook：{ open, close({ focusWindow? }), resize({ width, height }) }。focusWindow 时收起后把 T3 窗口提到前面。 */
    usePopover() {
      const open = React.useSyncExternalStore(subscribe, () => trayPopups.get(id)?.open === true);
      return React.useMemo(
        () => ({
          open,
          close: (opts) => {
            popupOf(id).opening = null; // 还没画好的也不打开了
            return send(() => bridge().popover(id, false, { focusWindow: opts?.focusWindow === true }));
          },
          resize: (size) => {
            // 重画时按 set 的内容再交一次：带上改过的大小，不缩回去
            for (const s of new Set([last, good])) if (s?.popover && size && typeof size === "object") s.popover = { width: size.width, height: size.height };
            return send(() => bridge().resize(id, size));
          },
        }),
        [open],
      );
    },
  });
}
