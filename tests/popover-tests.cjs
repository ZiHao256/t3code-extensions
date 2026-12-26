"use strict";
// apiVersion 7 的菜单栏弹出小窗：主进程把 window.open 的 about:blank 做成面板（tray-main.cjs），窗口里照搬样式、portal 画内容（tray.js）。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const trayMain = require("../host/tray-main.cjs");
const { PNG, fakeElectron } = require("./fake-electron.cjs");

const ROOT = path.join(__dirname, "..");
const TOKEN = "T".repeat(24);
const BLANK = (id, token) => ({ url: "about:blank", frameName: `t3x-tray:${id}:${token}` });

/** 够 tray.js 用的假 DOM：节点、属性、head / body、importNode、事件。 */
function fakeDoc() {
  const doc = { listeners: {} };
  class El {
    constructor(name) {
      Object.assign(this, { nodeName: name.toUpperCase(), children: [], attrs: new Map(), parentNode: null, textContent: "", rel: "", className: "" });
    }
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    }
    insertBefore(c, ref) {
      c.parentNode = this;
      this.children.splice(this.children.indexOf(ref), 0, c);
      return c;
    }
    remove() {
      this.parentNode?.children.splice(this.parentNode.children.indexOf(this), 1);
      this.parentNode = null;
    }
    get attributes() {
      return [...this.attrs].map(([name, value]) => ({ name, value }));
    }
    setAttribute(n, v) {
      this.attrs.set(n, String(v));
    }
    removeAttribute(n) {
      this.attrs.delete(n);
    }
    hasAttribute(n) {
      return this.attrs.has(n);
    }
    get disabled() {
      return this.attrs.has("disabled");
    }
    getAttribute(n) {
      return this.attrs.get(n) ?? null;
    }
    addEventListener(ev, fn) {
      ((this.on ??= {})[ev] ??= []).push(fn);
    }
    get nextElementSibling() {
      const list = this.parentNode?.children ?? [];
      return list[list.indexOf(this) + 1] ?? null;
    }
  }
  doc.createElement = (n) => new El(n);
  doc.importNode = (n) => Object.assign(new El(n.nodeName), { rel: n.rel, textContent: n.textContent, attrs: new Map(n.attrs) });
  doc.addEventListener = (ev, fn) => (doc.listeners[ev] ??= []).push(fn);
  doc.documentElement = new El("html");
  doc.head = doc.documentElement.appendChild(new El("head"));
  doc.body = doc.documentElement.appendChild(new El("body"));
  return doc;
}

function loadTray({ bridge, main, opened, observers }) {
  const src = ["tray-icon.js", "tray.js"].map((f) => fs.readFileSync(path.join(ROOT, "host", f), "utf8")).join("\n");
  const React = { useSyncExternalStore: (sub, get) => (sub(() => {}), get()), useMemo: (fn) => fn(), createElement: (type, props, children) => ({ type, props, children }) };
  const bind = { portal: (children, root) => ({ portal: children, root }) };
  const window = {
    open(...args) {
      const win = { args, closed: false, document: fakeDoc(), close() { this.closed = true; }, timers: [], setTimeout(fn, ms) { this.timers.push([fn, ms]); }, frames: [], requestAnimationFrame(fn) { this.frames.push(fn); } };
      opened.push(win);
      return win;
    },
  };
  class MutationObserver {
    constructor(cb) {
      Object.assign(this, { cb, targets: [] });
      observers.push(this);
    }
    observe(t) {
      this.targets.push(t);
    }
    disconnect() {
      this.dead = true;
    }
  }
  return new Function("serverBridge", "L", "TAG", "React", "bind", "document", "window", "MutationObserver", "Guard", `${src}\nreturn { trayApi };`)(bridge, (zh) => zh, "[t3x]", React, bind, main, window, MutationObserver, "Guard");
}

/** core.js 里真的 Guard 类，配一个只有 setState 的 Component。 */
function loadGuard() {
  const [src] = /^class Guard extends React\.Component \{\n[\s\S]*?\n\}$/m.exec(fs.readFileSync(path.join(ROOT, "host/core.js"), "utf8"));
  class Component {
    constructor(props) {
      this.props = props;
    }
    setState(s) {
      this.state = { ...this.state, ...s };
    }
  }
  return new Function("React", "L", "TAG", "bump", `${src}\nreturn Guard;`)({ Component }, (zh) => zh, "[t3x]", () => {});
}

module.exports = (test) => {
  test("弹出小窗（主进程）：只放行带一次性口令的 about:blank，子窗不受信任，做成面板摆在图标下面，失焦、关窗都是收起", () => {
    const { electron, log, trays, sender, popover } = fakeElectron();
    const distrusted = [];
    const m = trayMain.createTrays(electron, (wc) => distrusted.push(wc), "darwin");
    // macOS 上点图标先换新窗口：窗口里的宿主开好了再叫主进程打开
    let win = null;
    const click = () => {
      trays[0].emit("click");
      const [channel, id, token] = w1.sent.at(-1) ?? [];
      if (channel !== "t3x:tray:reopen") return;
      win = popover();
      assert.equal(w1.handler(BLANK(id, token)).action, "allow");
      w1.emit("did-create-window", win, BLANK(id, token));
      m.popover(w1, id, true);
    };
    const w1 = sender(1);
    m.intercept(w1);
    w1.setWindowOpenHandler(() => ({ action: "allow" })); // T3 自己的规则：这里假设它什么都放行
    const t3Popouts = []; // T3 0.1.16 的 did-create-window：主窗口开出的子窗都当会话弹窗登记
    w1.on("did-create-window", (_win, details) => t3Popouts.push(details.frameName));
    assert.deepEqual(w1.handler({ url: "https://x.test/", frameName: "" }), { action: "allow" }, "不是 t3x-tray: 的名字照 T3 的规则");
    assert.deepEqual(w1.handler(BLANK("bar", "A".repeat(24))), { action: "deny" }, "t3x-tray: 的名字不交给 T3 的规则：没有口令一律不开");

    const { openToken } = m.set(w1, "bar", { icon: PNG, popover: { width: 360, height: 400 }, items: [{ id: "quit", label: "退出" }] });
    assert.match(openToken, /^[A-Za-z0-9_-]{24}$/);
    assert.equal(m.set(w1, "bar", { icon: PNG, popover: { width: 360, height: 400 }, items: [{ id: "quit", label: "退出" }] }).openToken, openToken, "没用掉之前几次 set 给同一个口令");
    assert.equal(trays[0].menu, null, "有小窗时点图标不弹原生菜单");
    trays[0].emit("right-click");
    assert.deepEqual(log.at(-1), ["popUp", 1], "右键弹原生菜单");
    for (const bad of [{ url: "https://x.test/", frameName: `t3x-tray:bar:${openToken}` }, BLANK("bar", "B".repeat(24)), BLANK("other", openToken), BLANK("bar", "short")]) assert.deepEqual(w1.handler(bad), { action: "deny" }, JSON.stringify(bad));
    const view = sender(9, "webview");
    m.intercept(view);
    assert.deepEqual(view.handler(BLANK("bar", openToken)), { action: "deny" }, "别的 webContents（webview）拿着口令也不行");
    const allowed = w1.handler(BLANK("bar", openToken));
    assert.equal(allowed.action, "allow");
    assert.deepEqual([allowed.overrideBrowserWindowOptions.type, allowed.overrideBrowserWindowOptions.show, allowed.overrideBrowserWindowOptions.width, allowed.overrideBrowserWindowOptions.transparent], ["panel", false, 360, true]);
    assert.deepEqual(w1.handler(BLANK("bar", openToken)), { action: "deny" }, "口令只能用一次：同一窗口里的 iframe 抢不到第二个");

    const other = popover();
    w1.emit("did-create-window", other, { url: "https://x.test/", frameName: "" });
    assert(distrusted.includes(other.webContents) && !other.destroyed, "T3 自己开的子窗也不当主窗口，但不动它");
    const first = (win = popover());
    w1.emit("did-create-window", win, BLANK("bar", openToken));
    assert(distrusted.includes(win.webContents), "小窗不能用宿主的 IPC");
    assert.deepEqual(win.webContents.handler(), { action: "deny" }, "小窗自己不能再开窗口");
    assert.equal(win.webContents.throttling, false, "关着时也排版：打开前大小就对了，打开后不跳");
    assert.equal(m.set(w1, "bar", { icon: PNG, popover: { width: 360, height: 400 } }).openToken, undefined, "小窗在了就不再发口令");
    const stray = popover();
    w1.emit("did-create-window", stray, BLANK("bar", openToken));
    assert(stray.destroyed, "口令对不上的 t3x-tray: 子窗关掉，不挂到图标上");
    assert.deepEqual(t3Popouts, [""], "T3 自己的子窗照样交给 T3；t3x-tray: 的小窗不当会话弹窗（不登记、不改缩放和开窗规则）");

    click();
    assert(first.destroyed && !first.visible && win !== first, "macOS 会把藏着的面板钉在某个桌面：藏过的不再显示，换新的");
    assert(win.visible && distrusted.includes(win.webContents));
    assert.deepEqual(win.bounds, { x: 1074, y: 31, width: 360, height: 400 }, "图标正下方（离菜单栏留 6），右边不出屏幕");
    assert.deepEqual(w1.sent.at(-1), ["t3x:tray:popover", "bar", true]);
    assert.deepEqual(win.allSpaces, [true, { visibleOnFullScreen: true, skipTransformProcessType: true }], "不能让 Electron 藏 Dock：T3 会丢掉菜单栏");
    click();
    assert(!win.visible, "再点收起");
    assert.deepEqual(w1.sent.at(-1), ["t3x:tray:popover", "bar", false]);

    m.popover(w1, "bar", true);
    assert(win.visible);
    win.emit("blur");
    assert(!win.visible, "失焦收起");
    assert.deepEqual(w1.sent.at(-1), ["t3x:tray:popover", "bar", false]);
    click();
    assert(!win.visible, "点图标导致的失焦：刚收起的不马上又打开");
    const realNow = Date.now;
    Date.now = () => realNow() + 1000;
    try {
      click();
    } finally {
      Date.now = realNow;
    }
    assert(win.visible, "过了保护期再点就打开");
    win.close();
    assert(!win.visible && !win.destroyed, "用户关小窗（Cmd+W）只是收起，下次还能点开");
    assert.deepEqual(w1.sent.at(-1), ["t3x:tray:popover", "bar", false]);

    m.resize(w1, "bar", { width: 300, height: 9999 });
    assert.deepEqual([win.bounds.width, win.bounds.height], [300, 760], "大小夹在上限里");
    assert.throws(() => m.resize(w1, "nope", { width: 300, height: 300 }), /没有弹出小窗/);

    m.popover(w1, "bar", true);
    assert(win.visible);
    m.popover(w1, "bar", false, { focusWindow: true });
    assert(!win.visible);
    assert.deepEqual(log.slice(-3), ["show", "focus", ["app.focus", { steal: true }]], "收起后把 T3 窗口提到前面");

    m.popover(w1, "bar", true);
    assert.deepEqual(m.set(w1, "bar", { icon: PNG, items: [{ id: "quit", label: "退出" }] }), {});
    assert(win.destroyed, "不要小窗了就销毁");
    assert.deepEqual(w1.sent.at(-1), ["t3x:tray:popover", "bar", false]);
    assert.deepEqual(trays[0].menu.map((x) => x.label), ["退出"], "去掉小窗后点开就是原生菜单");
    const again = m.set(w1, "bar", { icon: PNG, popover: { width: 360, height: 400 } }).openToken;
    assert(again && again !== openToken, "再要小窗时发新口令");
    const win3 = popover();
    w1.handler(BLANK("bar", again));
    w1.emit("did-create-window", win3, BLANK("bar", again));
    m.clear(w1, "bar");
    assert(trays[0].destroyed && win3.destroyed, "去掉图标时小窗一起销毁");

    const pets = m.set(w1, "pets", { icon: PNG, popover: { width: 360, height: 400 } }).openToken;
    const win2 = popover();
    w1.handler(BLANK("pets", pets));
    w1.emit("did-create-window", win2, BLANK("pets", pets));
    w1.emit("did-navigate");
    assert(win2.destroyed && m.count() === 0, "窗口重载时图标和小窗都去掉");
  });

  test("弹出小窗换新窗口：macOS 每次点开都换，没开好时再点、内容更新都不会卡住；Windows、Linux 一直用同一个", () => {
    const make = (platform) => {
      const fake = fakeElectron();
      const m = trayMain.createTrays(fake.electron, () => {}, platform);
      const w = fake.sender(1);
      m.intercept(w);
      const spec = { icon: PNG, popover: { width: 360, height: 400 } };
      const open = (token) => {
        const win = fake.popover();
        if (w.handler(BLANK("bar", token)).action !== "allow") return null;
        w.emit("did-create-window", win, BLANK("bar", token));
        return win;
      };
      return { ...fake, m, w, spec, open, first: open(m.set(w, "bar", spec).openToken), reopens: () => w.sent.filter((x) => x[0] === "t3x:tray:reopen") };
    };
    const mac = make("darwin");
    mac.m.resize(mac.w, "bar", { width: 320, height: 300 });
    mac.trays[0].emit("click");
    assert(mac.first.destroyed && !mac.log.includes("popover.show"), "旧的先销毁，新的好了才显示");
    const [, , token, size] = mac.reopens()[0];
    assert.deepEqual(size, { width: 320, height: 300 }, "新窗口按最近一次的大小开");
    assert.equal(mac.m.set(mac.w, "bar", mac.spec).openToken, token, "还没开好时扩展更新内容：拿到的是同一个口令");
    mac.trays[0].emit("click");
    assert.equal(mac.reopens()[1][2], token, "还没开好又点：同一个口令再叫一次，窗口里那次失败了也能补上");
    const second = mac.open(token);
    assert(!second.visible);
    mac.trays[0].emit("click");
    const third = mac.open(mac.reopens()[2][2]);
    assert(second.destroyed && third, "开好了还没显示时又点：再换一个");
    mac.m.popover(mac.w, "bar", true);
    assert(third.visible);

    for (const platform of ["win32", "linux"]) {
      const other = make(platform);
      for (let i = 0; i < 3; i++) other.m.popover(other.w, "bar", i % 2 === 0);
      other.m.popover(other.w, "bar", false);
      const realNow = Date.now;
      Date.now = () => realNow() + 1000;
      try {
        other.trays[0].emit("click");
      } finally {
        Date.now = realNow;
      }
      assert(other.first.visible && !other.first.destroyed && other.reopens().length === 0, platform);
    }
  });

  test("弹出小窗（窗口里）：照搬 T3 的样式和主题、portal 画内容、Esc 收起、开关状态、停用时关掉", async () => {
    const main = fakeDoc();
    main.documentElement.setAttribute("class", "dark");
    main.documentElement.setAttribute("lang", "zh");
    const css = main.head.appendChild(main.createElement("style"));
    css.textContent = "a{}";
    const link = main.head.appendChild(Object.assign(main.createElement("link"), { rel: "stylesheet" }));
    main.head.appendChild(main.createElement("meta"));
    const calls = [];
    let onPopover = null;
    let onEnv = null;
    let onReopen = null;
    let held = false; // 主进程处理 set 那会儿小窗还在：不发口令
    const bridge = {
      tray: {
        env: async () => ({ platform: "macos", dark: true, scale: 2 }),
        onEnv: (fn) => (onEnv = fn),
        set: async (id, spec) => {
          calls.push(["set", id, spec.popover ?? null, spec.icon?.slice(0, 22) ?? null]);
          if (spec.title === "bad") throw new Error("t3x: title 不对");
          return spec.popover && !held ? { openToken: TOKEN } : {};
        },
        clear: async (id) => calls.push(["clear", id]),
        popover: async (id, open, opts) => calls.push(["popover", id, open, opts ?? null]),
        resize: async (id, size) => calls.push(["resize", id, size]),
        onSelect: () => {},
        onPopover: (fn) => (onPopover = fn),
        onReopen: (fn) => (onReopen = fn),
      },
    };
    const opened = [];
    const observers = [];
    const { trayApi } = loadTray({ bridge, main, opened, observers });
    const life = { alive: true, disposers: [] };
    const api = trayApi({ manifest: { id: "bar", permissions: ["tray"], assets: ["icon.png"] }, files: { "icon.png": PNG } }, life);

    assert.equal(api.Popover({ children: "内容" }), null, "小窗还没开时什么都不画");
    await api.set({ icon: "icon.png", popover: { width: 360, height: 400 } });
    assert.deepEqual(opened[0].args, ["about:blank", `t3x-tray:bar:${TOKEN}`, "width=360,height=400"], "用主进程发的开窗口令开");
    const doc = opened[0].document;
    const root = doc.body.children[0];
    assert.equal(root.className, "t3x-popover-root");
    const drawn = api.Popover({ children: "内容" });
    assert.equal(drawn.root, root, "portal 进小窗的根节点");
    assert.deepEqual([drawn.portal.type, drawn.portal.children, drawn.portal.props.rec.manifest.id, drawn.portal.props.resetKey], ["Guard", "内容", "bar", false], "小窗里另有一层错误边界：里面出错不会卸掉外面的图标");
    assert.match(drawn.portal.props.fallback.type().children, /小窗出错了/);
    assert.deepEqual(doc.head.children.map((n) => n.nodeName), ["STYLE", "LINK", "STYLE"], "复制样式表（meta 不要），最后是宿主的底");
    assert.match(doc.head.children.at(-1).textContent, /background:transparent!important/);
    assert.deepEqual(doc.documentElement.attributes, [{ name: "class", value: "dark" }, { name: "lang", value: "zh" }], "深浅色、语言跟着 T3 窗口");

    const mo = observers[0];
    const added = main.head.appendChild(main.createElement("style"));
    added.textContent = ".ext{}";
    mo.cb([{ type: "childList", target: main.head, addedNodes: [added], removedNodes: [] }]);
    assert.deepEqual(doc.head.children.map((n) => n.textContent.slice(0, 6)), ["a{}", "", ".ext{}", "html,b"], "后加的样式插在宿主的底前面");
    css.textContent = "a{color:red}";
    mo.cb([{ type: "characterData", target: { nodeName: "#text", parentNode: css }, addedNodes: [], removedNodes: [] }]);
    assert.equal(doc.head.children[0].textContent, "a{color:red}", "样式内容变了跟着变");
    const early = main.head.insertBefore(main.createElement("style"), css);
    early.textContent = ".early{}";
    mo.cb([{ type: "childList", target: main.head, addedNodes: [early], removedNodes: [] }]);
    assert.deepEqual(doc.head.children.map((n) => n.textContent.slice(0, 6)), [".early", "a{colo", "", ".ext{}", "html,b"], "插在前面的样式在小窗里也在前面（层叠顺序一样）");
    link.setAttribute("media", "print");
    mo.cb([{ type: "attributes", target: link, attributeName: "media", addedNodes: [], removedNodes: [] }]);
    assert.equal(doc.head.children[2].getAttribute("media"), "print", "样式节点的属性（media、href…）跟着改");
    mo.cb([{ type: "childList", target: main.head, addedNodes: [], removedNodes: [link, early] }]);
    assert.equal(doc.head.children.length, 3, "删掉的样式表小窗里也删");
    main.documentElement.setAttribute("class", "light");
    main.documentElement.removeAttribute("lang");
    mo.cb([{ type: "attributes", target: main.documentElement, addedNodes: [], removedNodes: [] }]);
    assert.deepEqual(doc.documentElement.attributes, [{ name: "class", value: "light" }]);

    assert.equal(api.usePopover().open, false);
    onPopover("bar", true);
    assert.equal(api.usePopover().open, true, "主进程说开了");
    assert.equal(api.Popover({ children: "内容" }).portal.props.resetKey, true, "开关一次就重试");
    doc.listeners.keydown[0]({ key: "Escape", defaultPrevented: false });
    assert.deepEqual(calls.at(-1), ["popover", "bar", false, null], "Esc 收起");
    await api.usePopover().close({ focusWindow: true });
    assert.deepEqual(calls.at(-1), ["popover", "bar", false, { focusWindow: true }]);
    await api.usePopover().resize({ width: 360, height: 300 });
    assert.deepEqual(calls.at(-1), ["resize", "bar", { width: 360, height: 300 }]);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    onEnv({ platform: "macos", dark: false, scale: 2 });
    await tick();
    assert.deepEqual(calls.at(-1).slice(0, 3), ["set", "bar", { width: 360, height: 300 }], "环境变了重画：带上 resize 后的大小，不缩回去");
    await assert.rejects(api.set({ icon: "icon.png", title: "bad", popover: { width: 360, height: 500 } }), /title 不对/);
    onEnv({ platform: "macos", dark: true, scale: 2 });
    await tick();
    assert.deepEqual(calls.at(-1).slice(0, 3), ["set", "bar", { width: 360, height: 300 }], "主进程拒收的不重试：按上一份收下的重画");

    await api.set({ icon: PNG, template: false, popover: { width: 360, height: 400 } });
    assert.equal(opened.length, 1, "小窗开着就不重开");
    assert.deepEqual(calls.at(-1), ["set", "bar", { width: 360, height: 400 }, "data:image/png;base64,"], "可以直接给扩展自己画的 PNG");
    await assert.rejects(api.set({ icon: "data:image/svg+xml;base64,AAAA" }), /PNG/);

    // macOS 点图标：主进程销毁旧窗口、发新口令；这边换新窗口，样式表载完、画过一帧才叫它打开
    const T2 = "U".repeat(24);
    main.head.appendChild(Object.assign(main.createElement("link"), { rel: "stylesheet" }));
    onReopen("bar", T2, { width: 360, height: 300 });
    assert.deepEqual(opened[1].args, ["about:blank", `t3x-tray:bar:${T2}`, "width=360,height=300"], "旧窗口的 closed 还没变也换（销毁和消息不保证先后）");
    assert(mo.dead && api.Popover({ children: "内容" }).root === opened[1].document.body.children[0], "内容画进新窗口，旧的不再同步样式");
    await tick();
    assert.notDeepEqual(calls.at(-1), ["popover", "bar", true, null], "样式表没载完先不打开");
    const sheets = opened[1].document.head.children.filter((x) => x.nodeName === "LINK");
    assert.equal(sheets.length, 2);
    sheets[0].on.load[0]();
    await tick();
    assert.notDeepEqual(calls.at(-1), ["popover", "bar", true, null], "要等全部样式表");
    sheets[1].on.error[0](); // 载不了的也算有结果
    await tick();
    const shows = () => calls.filter((c) => c[0] === "popover" && c[2] === true).length;
    const frame = async (win) => {
      for (const fn of win.frames.splice(0)) fn();
      await tick();
    };
    await frame(opened[1]);
    assert.equal(shows(), 0, "第一帧回调时还没画出来");
    await frame(opened[1]);
    assert.deepEqual(calls.at(-1), ["popover", "bar", true, null]);
    assert.equal(shows(), 1);

    // 主进程还没收到开窗时又点了一下：同一个口令来两次，只开一个窗口、只显示一次
    const expire = async (win) => {
      for (const [fn, ms] of win.timers.splice(0)) {
        assert(ms > 0 && ms <= 400, "样式表一直载不完也要打开");
        fn();
        await tick();
      }
    };
    const reopen = (c) => onReopen("bar", c.repeat(24), { width: 360, height: 300 });
    reopen("V");
    reopen("V");
    assert.equal(opened.length, 3);
    await expire(opened[2]);
    assert.equal(shows(), 2, "中间要是收起过，第二次会又弹出来");
    // 点击刚销毁旧窗口，之前那次 set 的回执才到（没有口令）：不报错，等 reopen 来换
    opened[2].closed = true;
    held = true;
    await api.set({ icon: PNG, popover: { width: 360, height: 300 } });
    held = false;
    // 等的时候又换了一个：前一个不再叫打开
    reopen("W");
    reopen("X");
    assert.equal(opened.length, 5);
    await expire(opened[3]);
    assert.equal(shows(), 2);
    await expire(opened[4]);
    assert.equal(shows(), 3);
    // 等的时候扩展关了它：不再弹出来
    reopen("Y");
    await api.usePopover().close();
    await expire(opened[5]);
    assert.equal(shows(), 3, "已经要求关掉的不再打开");
    // 停用的样式表不会载入，也没有 load 事件：不等它
    for (const n of main.head.children) if (n.nodeName === "LINK") n.setAttribute("disabled", "");
    reopen("Z");
    await tick();
    await frame(opened[6]);
    await frame(opened[6]);
    assert.equal(shows(), 4);
    onReopen("nope", T2, { width: 360, height: 300 });
    assert.equal(opened.length, 7, "不认识的扩展不理");

    await api.set({ icon: PNG });
    assert(observers.at(-1).dead, "不要小窗了：停止同步样式（窗口由主进程销毁）");
    assert.equal(api.Popover({ children: "内容" }), null);

    // set 的回执回来之前又 clear 了：不能再开小窗
    const late = api.set({ icon: PNG, popover: { width: 360, height: 400 } });
    await api.clear();
    await late;
    assert.equal(opened.length, 7, "被 clear 取代的 set 不开小窗");
    assert.deepEqual(calls.at(-1), ["clear", "bar"]);

    await api.set({ icon: PNG, popover: { width: 360, height: 400 } });
    assert.equal(opened.length, 8);
    for (const fn of life.disposers.splice(0).reverse()) fn();
    assert(observers.at(-1).dead && api.Popover({ children: "内容" }) === null, "停用时停止同步样式、不再画");
    assert.deepEqual(calls.at(-1), ["clear", "bar"], "停用时让主进程去掉图标和小窗");
  });

  test("错误边界：出错时画 fallback 并记到扩展那一行，resetKey 变了才重试，没给 resetKey 的一直是 fallback", () => {
    const Guard = loadGuard();
    const step = (g, props) => {
      const prev = g.props;
      g.props = props;
      g.componentDidUpdate(prev);
      return g.render();
    };
    const rec = { manifest: { id: "bar" }, error: null };
    const props = { rec, fallback: "提示", children: "内容", resetKey: true };
    const g = new Guard(props);
    assert.equal(g.render(), "内容");
    const { error } = console;
    console.error = () => {};
    try {
      g.componentDidCatch(new Error("坏了"));
    } finally {
      console.error = error;
    }
    g.setState(Guard.getDerivedStateFromError());
    assert.match(rec.error, /坏了/);
    assert.equal(step(g, { ...props }), "提示", "只是重画：不重试，免得一直出错一直画");
    assert.equal(step(g, { ...props, resetKey: false }), "内容");
    const { resetKey, ...plain } = props;
    const other = new Guard(plain);
    other.setState(Guard.getDerivedStateFromError());
    assert.equal(step(other, { ...plain }), "提示");
  });
};
