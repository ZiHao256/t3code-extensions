// 后台扩展（apiVersion 4 的 entries.server）：把该运行的后台脚本交给 Electron 主进程写盘，T3 后台从那里加载（见 server.mjs）。
// 入口 t3xServerBridge.claim() 只能领一次：宿主模块加载时先领走，之后才启用扩展，界面扩展拿不到它。

const serverBridge = typeof window === "undefined" ? null : (window.t3xServerBridge?.claim?.() ?? null);
let serverSent = null; // 上次交给主进程的集合签名
let serverQueued = false;
let serverStatus = {}; // T3 后台写的状态：id -> { state, error, sha256 }
let serverSha = {}; // 主进程收下的版本：id -> sha256，用来认出状态是不是当前这份代码的
let serverSyncError = null;
const serverKeep = new Set(); // 正在卸载、还没写完盘的 id：写盘成功前不让主进程删它的数据
let statusTimers = [];

const hasServer = (rec) => t3xEntryList(rec.manifest).server.length > 0;
const serverCode = (rec) => rec.files[t3xEntryList(rec.manifest).server[0]];

// 签名只用来判断集合变没变，长度 + FNV-1a 就够；完整性由主进程算 SHA-256。记录换新时缓存跟着丢。
function serverKey(rec) {
  if (rec.serverKey) return rec.serverKey;
  const code = serverCode(rec) ?? "";
  let h = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) h = Math.imul(h ^ code.charCodeAt(i), 16777619);
  rec.serverKey = `${rec.manifest.id}@${rec.manifest.version}:${code.length}:${(h >>> 0).toString(16)}`;
  return rec.serverKey;
}

function queueServerSync() {
  // 扩展数据没读出来时 records 是空的：这时同步会让主进程把所有后台扩展当成已卸载、删掉数据。
  if (!serverBridge || !ready || !persistent || serverQueued) return;
  serverQueued = true;
  queueMicrotask(() => {
    serverQueued = false;
    syncServer();
  });
}

async function syncServer() {
  // installed 列出所有装着的扩展（不只带后台的）：升级成纯界面版本时不删它的后台数据，只有卸载才删。
  const installed = [...new Set([...records.keys(), ...serverKeep])].sort();
  const running = [...records.values()].filter((r) => hasServer(r) && shouldRun(r));
  const lang = isZh() ? "zh" : "en"; // 后台扩展的 t3x.lang()
  const sig = JSON.stringify([installed, running.map(serverKey).sort(), lang]);
  if (sig === serverSent) return;
  serverSent = sig; // 失败了也不清：同一份内容不反复重试，集合变化时再发
  try {
    const result = await serverBridge.sync({
      installed,
      lang,
      extensions: running.map((r) => ({ id: r.manifest.id, version: r.manifest.version, code: serverCode(r) })),
    });
    serverSha = Object.fromEntries((result?.extensions ?? []).map((e) => [e.id, e.sha256]));
    serverSyncError = null;
  } catch (error) {
    serverSyncError = String(error?.message ?? error);
    console.error(TAG, "后台扩展同步失败", error);
  }
  refreshServerStatus();
  bump();
}

if (serverBridge) subscribeLang(queueServerSync); // 切语言时告诉后台

/** apiVersion 6：host.server.call(name, data) 调用扩展自己的后台用 t3x.handle 登记的函数；没有后台入口的扩展没有这个接口。 */
function serverApi(rec, life) {
  if (!hasServer(rec)) return undefined;
  const listeners = new Map(); // 事件名 -> Set<{ fn, onMissed }>
  let listening = false;
  let round = 0; // 没人听了就换一轮：还挂在后台的那次不再算数，不会把停听期间的事件给后来的人
  let joined = null; // 正在接上事件：call() 等它，先 on 再 call 取完整状态时，中间的变化不会漏
  // 有人听才去取：一次取不到新的就由后台挂着（最多 25 秒），所以平时几乎没有开销
  async function listenEvents() {
    if (listening) return;
    listening = true;
    const mine = round;
    let cursor = null;
    let late = false; // 第一次就没接上：接上之前的变化都没收到
    let wait = 1000;
    let settle;
    joined = new Promise((resolve) => (settle = resolve));
    const tell = (what, run) => {
      try {
        run();
      } catch (error) {
        console.error(TAG, rec.manifest.id, what, error);
      }
    };
    while (life.alive && mine === round) {
      try {
        const next = await serverBridge.call(rec.manifest.id, "@events", cursor);
        if (!life.alive || mine !== round) break;
        const missed = next.missed || (!cursor && late);
        cursor = next.cursor;
        wait = 1000;
        settle();
        if (missed) for (const l of [...listeners.values()].flatMap((set) => [...set])) if (l.onMissed) tell("onMissed", l.onMissed);
        for (const { event, data } of next.events) for (const l of [...(listeners.get(event) ?? [])]) tell(event, () => l.fn(data));
      } catch {
        late = !cursor;
        settle(); // 后台没起来时 call() 自己会报错，不用一直等
        // 后台在重启或重载：过一会儿再接上，逐次放慢，最多 15 秒
        await new Promise((resolve) => setTimeout(resolve, wait));
        wait = Math.min(wait * 2, 15_000);
      }
    }
    if (mine === round) listening = false;
    settle();
  }
  const api = {
    /**
     * apiVersion 10：听后台用 t3x.emit(event, data) 推来的事件；返回取消函数。先 on 再 call 取完整状态，中间的变化不会漏。
     * onMissed：后台重启过、积压太多丢了一些时调用，这时应重新取一次完整状态。
     */
    on(event, fn, { onMissed } = {}) {
      needUiApi(rec, "host.server.on");
      if (!life.alive) return () => {};
      if (!serverBridge?.call) throw new Error(L("后台代码只能在 T3 Code Extensions 桌面版里运行", "Background code runs only in the T3 Code Extensions desktop app."));
      if (!listeners.has(event)) listeners.set(event, new Set());
      const listener = { fn, onMissed };
      listeners.get(event).add(listener);
      const off = () => {
        const set = listeners.get(event);
        set?.delete(listener);
        if (set?.size === 0) listeners.delete(event);
        if (listening && !listeners.size) round++, (listening = false);
        forget(life, off);
      };
      life.disposers.push(off);
      listenEvents();
      return off;
    },
    /**
     * apiVersion 10：一直拿着最新的一份：先 call(name, data) 取一次交给 fn，之后每次收到 event 都重新取。返回取消函数。
     * 同时只取一份，取的时候又变了就取完再取，所以旧的不会盖掉新的；取不到（后台在重启）就过 3 秒再试。
     */
    watch(name, event, fn, data) {
      let stopped = false;
      let loading = false;
      let again = false;
      let failed = false;
      let timer;
      const load = async () => {
        if (loading) return void (again = true);
        clearTimeout(timer);
        loading = true;
        do {
          again = false;
          let next;
          try {
            await joined;
            if (stopped) return;
            next = await api.call(name, data);
            if (stopped) return;
            failed = false;
          } catch (error) {
            if (stopped) return;
            if (!failed) console.error(TAG, rec.manifest.id, name, error); // 一直取不到时只记一次
            failed = true;
            continue;
          }
          try {
            await fn(next);
          } catch (error) {
            console.error(TAG, rec.manifest.id, name, error); // fn 自己出错，重新取也没用
          }
        } while (again);
        loading = false;
        if (failed) timer = setTimeout(load, 3000);
      };
      const off = api.on(event, load, { onMissed: load });
      const stop = () => {
        stopped = true;
        clearTimeout(timer);
        off();
        forget(life, stop);
      };
      if (!life.alive) return stop;
      life.disposers.push(stop);
      load();
      return stop;
    },
    async call(name, data) {
      const check = () => {
        if (!life.alive) throw new Error(L("扩展已停用", "The extension is disabled"));
      };
      check();
      if (!serverBridge?.call) throw new Error(L("后台代码只能在 T3 Code Extensions 桌面版里运行", "Background code runs only in the T3 Code Extensions desktop app."));
      await joined;
      check(); // 等的时候可能停用了
      try {
        return await serverBridge.call(rec.manifest.id, name, data);
      } catch (error) {
        // ipcRenderer.invoke 会给主进程的错误加上前缀，扩展拿到的只留说明
        throw new Error(String(error?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:Error: )?(?:t3x: )?/, ""));
      }
    },
  };
  return Object.freeze(api);
}

/** T3 后台发现目录变化后才加载，过一会儿再读几次状态。设置页打开时也调用。 */
function refreshServerStatus() {
  if (!serverBridge) return;
  for (const t of statusTimers) clearTimeout(t);
  statusTimers = [0, 1500, 5000].map((ms) => setTimeout(readServerStatus, ms));
}

async function readServerStatus() {
  try {
    const next = (await serverBridge.status())?.extensions ?? {};
    if (JSON.stringify(next) === JSON.stringify(serverStatus)) return;
    serverStatus = next;
    bump();
  } catch (error) {
    console.error(TAG, "读取后台扩展状态失败", error);
  }
}

/** 卡片上显示的后台问题；没有问题或还没加载完时返回 null。 */
function serverErrorOf(rec) {
  if (!hasServer(rec) || !shouldRun(rec)) return null;
  if (!serverBridge) return L("后台代码只能在 T3 Code Extensions 桌面版里运行", "Background code runs only in the T3 Code Extensions desktop app.");
  if (serverSyncError) return L(`后台代码没能交给 T3：${serverSyncError}`, `Couldn’t hand the background code to T3: ${serverSyncError}`);
  const s = serverStatus[rec.manifest.id];
  if (!s || s.sha256 !== serverSha[rec.manifest.id]) return null;
  return s.state === "error" ? L(`后台代码出错：${s.error}`, `Background code error: ${s.error}`) : null;
}
