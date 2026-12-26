"use strict";
// apiVersion 10：界面位置、整页、面板、命令、菜单、代码块（host/slots.js），T3 原生组件表（lib/ui-kit.cjs），后台推事件。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const pure = require("../host/pure.js");
const serverMain = require("../host/server-main.cjs");
const { UI_KIT } = require("../lib/ui-kit.cjs");
const { readExtension, runtime } = require("../lib/build.cjs");

const ROOT = path.join(__dirname, "..");
const source = (f) => fs.readFileSync(path.join(ROOT, "host", f), "utf8").split("// @node-only")[0];

/** 真的 core.js + slots.js，T3 那边换成替身；组件只看 createElement 出来的树。 */
function load() {
  const calls = { nav: [], panels: [], toasts: [], errors: [], threads: {} };
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children: children.length > 1 ? children : children[0] } });
  // 布局 effect 马上执行，清理函数留给测试调用（相当于卸载）
  const React = { Component: class {}, createElement, useSyncExternalStore: (_, get) => get(), useEffect() {}, useLayoutEffect: (f) => void (calls.unmount = f()), useCallback: (f) => f, isValidElement: () => false };
  const shells = { "e1:t1": { projectId: "p1", title: "会话一" }, "e1:t2": { projectId: "p2", title: "会话二" } };
  const bind = {
    React,
    ui: { Kbd: "kbd", SidebarInset: "inset", PageHeader: "header", PageContainer: "container" },
    banner: { Attachment: "attachment", Item: "item" },
    threadShell: (r) => shells[`${r.environmentId}:${r.threadId}`] ?? null,
    panelThread: (r) => calls.mainOf?.[r.threadId] ?? r,
    panels: { getState: () => ({ byThreadKey: calls.threads, open: (r, s) => calls.panels.push(["open", r.threadId, s]), closeSurface: (r, id) => calls.panels.push(["close", r.threadId, id]) }) },
  };
  const noop = () => ({});
  const code = `${source("pure.js")}\n${source("core.js").replace("function showToast(", "function realToast(")}\n${source("slots.js")}\nconst h = React.createElement;
    return { makeApi, records, store, addEntry, deactivate, Slot, SlotEntries, CodeBlock, PageView, PanelSurface, paletteItems, panelActions, panelTitle, withMenu, runMenu, onShortcut, setActiveChat, setNavigate, listThreads, hidingVersion, trackComposer, PanelIcon, settingsUi,
      setChat(c, composer) { lastChat = c; setActiveChat(c); return trackComposer(c, composer); } };`;
  const names = { agentApi: noop, outputsApi: noop, serverApi: noop, trayApi: noop, t3Api: noop, systemApi: noop, queueServerSync() {}, showToast: (t) => calls.toasts.push(t), hasT3: (r) => r.manifest.permissions?.includes("t3-internals"), t3xIcon: (n) => `icon:${n}`, ProjectIcon: noop, ProviderIcon: noop, location: { hash: "#/", pathname: "/" }, window: {}, console: { error: (...a) => calls.errors.push(a.join(" ")) } };
  const host = new Function("bind", ...Object.keys(names), code)(bind, ...Object.values(names));
  host.setNavigate((to) => calls.nav.push(to));
  const add = (id, manifest = {}) => {
    const rec = { manifest: { id, apiVersion: 10, name: id, version: "1.0.0", permissions: ["ui"], ...manifest }, files: {}, status: "on" };
    const life = { alive: true, disposers: [] };
    rec.life = life;
    host.records.set(id, rec);
    host.store.set("t3x:enabled", { ...host.store.get("t3x:enabled", {}), [id]: true }).catch(() => {});
    return { rec, life, api: host.makeApi(rec, life) };
  };
  return { host, calls, add };
}
/** 一个位置里实际画出来的扩展组件：[组件, props]。 */
const drawn = (host, props) => {
  const outer = host.Slot(props);
  return outer ? host.SlotEntries(outer.props).map((g) => [g.props.children.type, g.props.children.props]) : [];
};

module.exports = (test, official) => {
  test("快捷键：写法、匹配、显示；右键菜单插在最后一组前面", () => {
    const p = pure.t3xParseShortcut;
    for (const bad of ["b", "shift", "mod+", "mod+mod+b", "hyper+b", "shift+a", "alt+a", "alt+shift+a", "f0", "f13", 3, ""]) assert.equal(p(bad, true), null, String(bad));
    const ev = (o) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: "", code: "", ...o });
    const mac = p("mod+shift+B", true);
    assert(pure.t3xMatchShortcut(mac, ev({ metaKey: true, shiftKey: true, key: "B", code: "KeyB" })));
    assert(!pure.t3xMatchShortcut(mac, ev({ ctrlKey: true, shiftKey: true, key: "B" })) && !pure.t3xMatchShortcut(mac, ev({ metaKey: true, key: "b" })));
    assert(pure.t3xMatchShortcut(p("mod+shift+b", false), ev({ ctrlKey: true, shiftKey: true, key: "B" })));
    assert(pure.t3xMatchShortcut(p("mod+alt+u", true), ev({ metaKey: true, altKey: true, key: "¨", code: "KeyU" })), "Alt 会改 key，按 code 认");
    assert.deepEqual([pure.t3xShortcutLabel(mac, true), pure.t3xShortcutLabel(p("mod+shift+b", false), false), pure.t3xShortcutLabel(p("f5", true), true)], ["⇧⌘B", "Ctrl+Shift+B", "F5"]);
    const items = [{ id: "a" }, { id: "b", separatorBefore: true }, { id: "del", separatorBefore: true }];
    assert.deepEqual(pure.t3xInsertMenu(items, [{ id: "x" }, { id: "y" }]).map((i) => [i.id, !!i.separatorBefore]), [["a", false], ["b", true], ["x", true], ["y", false], ["del", true]]);
    assert.equal(pure.t3xInsertMenu(items, []), items);
    assert.deepEqual(pure.t3xInsertMenu([{ id: "a" }], [{ id: "x" }]).map((i) => i.id), ["a", "x"]);
  });

  test("界面位置：排序、按会话启用、消息和行的内容、旧 apiVersion 拒绝、停用后收回", () => {
    const { host, add } = load();
    const [a, b] = [add("aa"), add("bb", { permissions: ["ui", "t3-internals"] })];
    const [A, B] = [() => null, () => null];
    a.api.register("chat.header", A, { order: 5 });
    b.api.register("chat.header", B);
    const thread = { environmentId: "e1", threadId: "t1", extra: 1 };
    assert.deepEqual(drawn(host, { name: "chat.header", thread }).map((d) => d[0]), [B, A], "order 小的在前");
    assert.deepEqual({ ...drawn(host, { name: "chat.header", thread })[0][1] }, { environmentId: "e1", threadId: "t1", projectId: "p1", title: "会话一", children: undefined });
    // 在 p1 关掉 aa：只在 p1 的会话里不显示，侧栏这类和会话无关的位置照常
    host.store.set("t3x:scoped", { aa: { "proj:e1:p1": false } }).catch(() => {});
    a.api.register("sidebar.section", A);
    assert.deepEqual(drawn(host, { name: "chat.header", thread }).map((d) => d[0]), [B]);
    assert.equal(drawn(host, { name: "chat.header", thread: { environmentId: "e1", threadId: "t2" } }).length, 2);
    assert.equal(drawn(host, { name: "sidebar.section" }).length, 1);
    host.store.set("t3x:scoped", {}).catch(() => {});
    // 消息：只给整理过的字段，同一条消息引用不变；raw 只给声明了 t3-internals 的
    const message = { id: "m1", role: "user", text: "hi", createdAt: "x", secret: 1 };
    a.api.register("message.actions", A);
    const one = drawn(host, { name: "message.actions", thread, message })[0][1].message;
    assert.deepEqual({ ...one }, { id: "m1", role: "user", text: "hi", streaming: false, createdAt: "x", updatedAt: null, runId: null });
    assert.equal(drawn(host, { name: "message.actions", thread, message })[0][1].message, one);
    a.api.register("timeline.row", A);
    b.api.register("timeline.row", B);
    const row = { id: "r1", kind: "work", inner: 1 };
    assert.deepEqual(drawn(host, { name: "timeline.row", thread, row }).map((d) => d[1].row.raw), [undefined, row]);
    // 停用
    host.deactivate(a.rec);
    assert.deepEqual(drawn(host, { name: "chat.header", thread }).map((d) => d[0]), [B]);
    assert.equal(host.Slot({ name: "sidebar.section" }), null);
    a.api.register("chat.header", A);
    assert.equal(drawn(host, { name: "chat.header", thread }).length, 1, "停用后再登记不生效");
    // 旧 apiVersion：老位置能用，新位置和新接口都要写 10，免得装到旧宿主上才出错
    const old = add("old", { apiVersion: 9 });
    old.api.register("chat.overlay", A);
    assert.throws(() => old.api.register("sidebar.top", A), /apiVersion 10/);
    assert.throws(() => old.api.toast({ title: "x" }), /apiVersion 10/);
    assert.throws(() => old.api.pages.register({ id: "p", title: "x", Component: A }), /apiVersion 10/);
    assert.throws(() => b.api.register("nope", A), /未知挂载点/);
    assert.throws(() => b.api.register("toString", A), /未知挂载点/);
  });

  test("命令、右键菜单、面板、整页、代码块、输入框", async () => {
    const { host, calls, add } = load();
    const { rec, api } = add("aa");
    const C = () => null;
    const ran = [];
    host.setChat({ environmentId: "e1", threadId: "t1", projectId: "p1" }, null);
    api.commands.register({ id: "go", title: () => "去", shortcut: "ctrl+shift+g", keywords: ["k"], when: (c) => c.threadId === "t1", run: (c) => ran.push(c.projectId) });
    api.commands.register({ id: "bad", title: "坏的", run: async () => { throw new Error("不行"); } });
    assert.throws(() => api.commands.register({ id: "go", title: "x", run: C }), /已经有 go/);
    assert.throws(() => api.commands.register({ id: "z", title: "x", shortcut: "g", run: C }), /快捷键/);
    assert.throws(() => api.commands.register({ id: "z z", title: "x", run: C }), /id 无效/);
    const items = host.paletteItems("cls");
    assert.deepEqual(items.map((i) => [i.value, i.title, i.kind]), [["t3x:aa:go", "去", "action"], ["t3x:aa:bad", "坏的", "action"]]);
    await items[0].run();
    await items[1].run(); // 命令出错不往 T3 里抛，提示用户
    assert.deepEqual([ran, calls.toasts[0].title, calls.toasts[0].description], [["p1"], "“坏的”没有完成", "不行"]);
    const key = (o) => ({ ctrlKey: true, shiftKey: true, metaKey: false, altKey: false, key: "G", code: "KeyG", prevented: false, preventDefault() { this.prevented = true; }, ...o });
    const [hit, taken] = [key(), key({ defaultPrevented: true })];
    host.onShortcut(hit);
    host.onShortcut(taken);
    assert.deepEqual([hit.prevented, taken.prevented, ran.length], [true, false, 2], "T3 自己处理过的按键不抢");
    // 右键菜单：子菜单、出错的扩展不影响别人、停用后点了也不会执行
    api.menus.register("thread", (c) => [{ id: "m", label: c.title, children: [{ id: "n", label: "里", run: (x) => ran.push(x.threadId) }] }, null]);
    add("cc").api.menus.register("thread", () => { throw new Error("菜单坏了"); });
    const ref = { environmentId: "e1", threadId: "t2" };
    const menu = host.withMenu("thread", ref, [{ id: "delete", separatorBefore: true }]);
    assert.deepEqual([menu.length, menu[0].label, menu[0].children[0].label, menu[1].id], [2, "会话二", "里", "delete"]);
    assert.equal(host.runMenu("thread", ref, "delete"), false);
    assert.equal(host.runMenu("thread", ref, menu[0].children[0].id), true);
    assert.equal(ran.at(-1), "t2");
    api.menus.register("project", (c) => [{ id: "p", label: `${c.title} ${c.path}`, run: () => ran.push(c.projectId) }]);
    const project = { environmentId: "e1", id: "p9", displayName: "名字", workspaceRoot: "/w" };
    const pm = host.withMenu("project", project, []);
    assert.equal(pm[0].label, "名字 /w");
    assert(host.runMenu("project", project, pm[0].id) && ran.at(-1) === "p9");
    // 面板
    api.panels.register({ id: "info", title: () => "面板", Component: C, available: (c) => c.threadId === "t1" });
    assert.deepEqual(host.panelActions("e1", "e1:t1").map((a) => [a.label, a.shortcut, a.available]), [["面板", "1", true]]);
    host.panelActions("e1", "e1:t1")[0].onClick();
    api.panels.open("info", { params: { x: 1 } });
    const surface = calls.panels[1][2];
    assert.deepEqual(surface, { id: "t3x:aa:info", kind: "t3x", extensionId: "aa", panelId: "info" });
    const view = host.PanelSurface({ threadRef: { environmentId: "e1", threadId: "t1" }, surface, visible: true }).props.children.props.children;
    assert.deepEqual([view.type, view.props.params, view.props.projectId, view.props.visible], [C, { x: 1 }, "p1", true]);
    assert.equal(host.panelTitle(surface), "面板");
    api.panels.close("info");
    assert.deepEqual(calls.panels.at(-1), ["close", "t1", "t3x:aa:info"]);
    assert.throws(() => api.panels.open("nope"), /没有 nope/);
    // 整页
    api.pages.register({ id: "home", title: "首页", Component: C, width: "full" });
    api.pages.open("home", { bot: "1" });
    api.openThread({ environmentId: "e/1", threadId: "t1" });
    assert.deepEqual(calls.nav, [{ to: "/ext/aa/home", search: { bot: "1" } }, { to: "/e%2F1/t1", search: {} }]);
    assert.throws(() => api.openThread({ threadId: "t1" }), /参数无效/);
    // 代码块：后登记的优先；没人认的语言、扩展停用后用 T3 自己画的
    api.codeBlocks.register(["Dot", "gv"], C);
    api.codeBlocks.register("memo", { $$typeof: Symbol.for("react.memo"), type: C });
    assert.throws(() => api.codeBlocks.register("x", { type: C }), /组件/);
    const block = (language) => host.CodeBlock({ language, code: "x", streaming: false, native: "native", thread: { environmentId: "e1", threadId: "t1" } });
    assert.equal(block("DOT").props.children.type, C);
    assert.equal(block("DOT").props.fallback, "native");
    assert.equal(block("js"), "native");
    // 输入框
    const log = [];
    const handle = { current: { getSendContext: () => ({ answeringPendingUserInput: false }), readSnapshot: () => ({ value: "草稿" }), insertTextAtEnd: (t) => (log.push(["insert", t]), true), focusAtEnd: () => log.push(["focus"]), resetCursorState: (o) => log.push(["cursor", o.cursor]) } };
    const prompt = { current: "草稿" };
    host.setChat({ environmentId: "e1", threadId: "t1", projectId: "p1" }, { handle, prompt, target: "d1", setPrompt: (d, t) => log.push(["draft", d, t]) });
    assert.deepEqual([api.composer.getText(), api.composer.insert("加"), api.composer.setText("新的"), api.composer.focus(), prompt.current], ["草稿", true, true, true, "新的"]);
    assert.deepEqual(log, [["insert", "加"], ["draft", "d1", "新的"], ["cursor", 2], ["focus"]]);
    host.setActiveChat(null); // 离开聊天页
    assert.deepEqual([api.composer.getText(), api.composer.setText("x"), host.panelActions("e1", undefined).length, host.paletteItems("").length], [null, false, 0, 1]);
    const native = block("dot");
    host.deactivate(rec);
    assert(native !== "native" && block("dot") === "native");
    assert.equal(host.PanelSurface({ threadRef: { environmentId: "e1", threadId: "t1" }, surface }).props.what, "面板不可用");
    assert.throws(() => api.toast({ title: "x" }), /已停用/);
  });

  test("后台推事件：先对位置，再按顺序给；重新加载后从头给；名字不能占用", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-ev-"));
    const src = path.join(dir, "host.mjs");
    fs.copyFileSync(path.join(ROOT, "host", "server.mjs"), src);
    const { t3xCreateServerHost } = await import(pathToFileURL(src).href);
    const code = (n) => `export function activate(t3x) { let bad = ""; try { t3x.handle("@events", () => 1); } catch (e) { bad = e.message; }
      t3x.handle("t3x.events", () => "扩展自己的"); // 旧扩展能用的名字照样能用
      t3x.handle("late", () => { globalThis.t3xLate = () => t3x.emit("num", 0); });
      t3x.handle("fill", ([n, size]) => { for (let i = 0; i < n; i++) t3x.emit("num", String(i).padEnd(size, "x")); });
      t3x.handle("push", (d) => { for (const x of d) t3x.emit("num", x); }); t3x.handle("bad", () => bad); t3x.handle("big", () => t3x.emit("num", "x".repeat(300000))); t3x.emit("hello", ${n}); }`;
    const install = (n) => serverMain.sync(dir, { installed: ["ev"], extensions: [{ id: "ev", version: `1.0.${n}`, code: code(n) }] });
    install(1);
    const host = t3xCreateServerHost({ dir, log: { info() {}, error() {} } });
    try {
      await host.start();
      const call = (name, data) => serverMain.call(dir, "ev", name, data);
      const first = await call("@events", null);
      assert.deepEqual([first.events, first.cursor.seq], [[], 1], "第一次来只告诉现在的位置");
      const waiting = call("@events", first.cursor); // 挂着等
      await call("push", [1, 2]);
      let got = await waiting;
      if (got.events.length < 2) got = { cursor: got.cursor, events: [...got.events, ...(await call("@events", got.cursor)).events] };
      assert.deepEqual(got.events.map((e) => [e.event, e.data]), [["num", 1], ["num", 2]]);
      assert.match(await call("bad"), /调用名无效/);
      assert.equal(await call("t3x.events"), "扩展自己的");
      assert.equal(got.missed, false);
      await assert.rejects(call("big"), /超过 256 KB/);
      // 积压很多：分几次给，每次都不超过调用的大小上限，一条不少；超过总上限才丢，并且说一声
      const drain = async (from) => {
        const all = { nums: [], rounds: 0, missed: false, cursor: from };
        do {
          const next = await call("@events", all.cursor);
          all.cursor = next.cursor;
          all.rounds += 1;
          all.missed ||= next.missed;
          all.nums.push(...next.events.map((e) => parseInt(e.data, 10)));
        } while (all.rounds < 20 && all.nums.at(-1) !== drain.last);
        return all;
      };
      await call("fill", [25, 200_000]); // 约 5 MB
      drain.last = 24;
      const big = await drain(got.cursor);
      assert.deepEqual([big.nums, big.missed], [Array.from({ length: 25 }, (_, i) => i), false]);
      assert(big.rounds >= 5, `分了 ${big.rounds} 次`);
      await call("fill", [201, 5]);
      drain.last = 200;
      const lost = await drain(big.cursor);
      assert.deepEqual([lost.nums.length, lost.nums[0], lost.missed], [200, 1, true]);
      got = { cursor: lost.cursor };
      await call("late"); // 停用后才到的回调还在推：不能抛错，不然整个后台会退出
      install(2); // 重新加载：换了一代，从头给
      const again = await call("@events", got.cursor);
      assert.deepEqual([again.events.map((e) => [e.event, e.data]), again.missed], [[["hello", 2]], true]);
      assert.notEqual(again.cursor.epoch, got.cursor.epoch);
      globalThis.t3xLate();
      delete globalThis.t3xLate;
    } finally {
      await host.stop?.();
      if (process.platform !== "win32") fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("窗口听事件：先接上再取状态，后台重启或丢了事件时通知，取消后不留东西", async () => {
    const replies = []; // 每次取事件的结果，由测试一个个放出来
    const calls = [];
    const bridge = {
      call: (id, name, data) => (calls.push([name, data]), name === "@events" ? new Promise((resolve, reject) => replies.push({ resolve, reject })) : Promise.resolve("状态")),
    };
    const back = bridge.call;
    const timers = [];
    const names = { t3xEntryList: () => ({ server: ["server.mjs"] }), L: (zh) => zh, subscribeLang() {}, needUiApi() {}, forget: (life, off) => life.disposers.splice(life.disposers.indexOf(off), 1), TAG: "t3x", console: { error() {} }, setTimeout: (f) => timers.push(f), clearTimeout() {} };
    const serverApi = new Function("window", ...Object.keys(names), `${source("background.js")}\nreturn serverApi;`)({ t3xServerBridge: { claim: () => bridge } }, ...Object.values(names));
    const life = { alive: true, disposers: [] };
    const api = serverApi({ manifest: { id: "ev" } }, life);
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    const got = [];
    const off = api.on("x", (d) => got.push(d), { onMissed: () => got.push("重取") });
    api.on("x", () => { throw new Error("坏"); });
    const state = api.call("state").then((v) => got.push(v));
    await tick();
    assert.deepEqual(calls, [["@events", null]], "还没接上时不取状态");
    replies.shift().resolve({ cursor: 1, events: [] });
    await state;
    assert.deepEqual([calls.map((c) => c[0]), got], [["@events", "@events", "state"], ["状态"]]);
    replies.shift().resolve({ cursor: 2, events: [{ event: "x", data: "a" }, { event: "y", data: "b" }], missed: false });
    await tick();
    replies.shift().reject(new Error("后台在重启"));
    await tick();
    timers.shift()();
    await tick();
    assert.deepEqual(calls.at(-1), ["@events", 2], "接着上次的位置");
    replies.shift().resolve({ cursor: 3, events: [{ event: "x", data: "c" }], missed: true });
    await tick();
    assert.deepEqual(got, ["状态", "a", "重取", "c"], "先让它重取，再给之后的事件；一个监听出错不影响别的");
    off();
    assert.equal(life.disposers.length, 1);
    // watch：同时只取一份，取的时候又变了就再取；取不到过一会儿再试；停用后不再取
    const seen = [];
    let answer = [];
    let count = 0;
    bridge.call = (id, name) => (name === "@events" ? new Promise((resolve) => replies.push({ resolve })) : (count++, new Promise((resolve, reject) => answer.push({ resolve, reject }))));
    const w = { alive: true, disposers: [] };
    const live = serverApi({ manifest: { id: "ev" } }, w);
    const stop = live.watch("state", "x", (v) => seen.push(v));
    replies.at(-1).resolve({ cursor: 1, events: [] });
    await tick();
    replies.at(-1).resolve({ cursor: 2, events: [{ event: "x" }, { event: "x" }] });
    await tick();
    assert.equal(count, 1, "上一份还没回来，不同时再取");
    answer.shift().resolve("旧");
    await tick();
    answer.shift().reject(new Error("在重启"));
    await tick();
    timers.pop()();
    await tick();
    answer.shift().resolve("新");
    await tick();
    assert.deepEqual([seen, count], [["旧", "新"], 3]);
    replies.at(-1).resolve({ cursor: 3, events: [{ event: "x" }] });
    await tick();
    w.alive = false;
    for (const f of w.disposers.splice(0)) f();
    const left = timers.length;
    answer.shift().reject(new Error("扩展已停用"));
    await tick();
    assert.deepEqual([seen.length, timers.length], [2, left], "停用后不再重试");
    stop();
    // fn 自己出错：记下来，不反复重取
    const own = { alive: true, disposers: [] };
    const mineApi = serverApi({ manifest: { id: "ev" } }, own);
    const before = [count, timers.length];
    const end = mineApi.watch("state", "x", async () => { throw new Error("画不出来"); });
    replies.at(-1).resolve({ cursor: 1, events: [] });
    await tick();
    answer.shift().resolve("值");
    await tick();
    assert.deepEqual([count, timers.length], [before[0] + 1, before[1]]);
    // 都不听了再重新听：停听期间的事件不给新来的，重新对位置
    const old = replies.at(-1);
    end();
    const later = [];
    mineApi.on("x", (v) => later.push(v));
    old.resolve({ cursor: 2, events: [{ event: "x", data: "旧的" }] });
    await tick();
    replies.at(-1).resolve({ cursor: 3, events: [] });
    await tick();
    replies.at(-1).resolve({ cursor: 4, events: [{ event: "x", data: "新的" }] });
    await tick();
    assert.deepEqual(later, ["新的"]);
    // 刚登记就取消：不用再取
    const soon = [count, serverApi({ manifest: { id: "ev" } }, { alive: true, disposers: [] })];
    soon[1].watch("state", "x", () => {})();
    replies.at(-1).resolve({ cursor: 1, events: [] });
    await tick();
    assert.equal(count, soon[0]);
    count = 3;
    answer = [];
    // 等接上事件时停用了：不再发出去
    const gone = { alive: true, disposers: [] };
    const goner = serverApi({ manifest: { id: "ev" } }, gone);
    goner.on("x", () => {});
    const pending = goner.call("state");
    gone.alive = false;
    replies.at(-1).resolve({ cursor: 1, events: [] });
    await assert.rejects(pending, /已停用/);
    assert.equal(count, 3);
    bridge.call = back;
    // 一开始后台就没起来：取状态不用一直等；接上后也要重取
    const late = serverApi({ manifest: { id: "ev" } }, { alive: true, disposers: [] });
    late.on("x", () => {}, { onMissed: () => got.push("补") });
    replies.at(-1).reject(new Error("没起来"));
    assert.equal(await late.call("state"), "状态");
    timers.pop()();
    await tick();
    replies.at(-1).resolve({ cursor: 1, events: [] });
    await tick();
    assert.equal(got.at(-1), "补");
  });

  test("扩展给的函数出错、停用后点旧菜单、并排的会话：不影响 T3，也不作用到别处", async () => {
    const { host, calls, add } = load();
    const { rec, life, api } = add("aa");
    const C = () => null;
    const boom = () => { throw new Error("坏了"); };
    const main = { environmentId: "e1", threadId: "t1", projectId: "p1" };
    const side = { environmentId: "e1", threadId: "t2", projectId: "p2" };
    host.setChat(main, null);
    // 出错的跳过，其余照常
    api.commands.register({ id: "w", title: "x", when: boom, run: C });
    api.commands.register({ id: "t", title: boom, run: C });
    api.commands.register({ id: "ok", title: "好的", icon: C, run: C });
    api.panels.register({ id: "av", title: "x", available: boom, Component: C });
    api.panels.register({ id: "ti", title: boom, Component: C });
    api.panels.register({ id: "ok", title: "面板", Component: C });
    const palette = host.paletteItems("");
    assert.deepEqual([palette.map((i) => i.title), host.panelActions("e1", "e1:t1").map((a) => a.label)], [["好的"], ["面板"]]);
    assert.equal(palette[0].icon.props.fallback, "icon:plugin", "图标出错换成默认的");
    assert.equal(host.panelTitle({ extensionId: "aa", panelId: "ti" }), "扩展");
    // 面板：用列表画出来时的会话；关掉的标签页不留参数
    const openHere = host.panelActions("e1", "e1:t1")[0].onClick;
    api.panels.open("ok", { params: { a: 1 } });
    calls.threads["e1:t1"] = { surfaces: [] }; // 用户在 T3 里关掉了
    host.setChat(side, null);
    openHere();
    await null;
    assert.equal(calls.panels.at(-1)[1], "t1");
    host.panelActions("e1", "e1:tgbot:9")[0].onClick(); // 弹出的窗口开着别的会话；会话 id 里可以有冒号
    await null;
    assert.equal(calls.panels.pop()[1], "tgbot:9");
    const surface = calls.panels.at(-1)[2];
    calls.threads["e1:t1"] = { surfaces: [surface] };
    api.panels.open("ok", { thread: side, params: { b: 2 } });
    const params = (thread) => host.PanelSurface({ threadRef: thread, surface }).props.children.props.children.props.params;
    assert.deepEqual([params(main), params(side)], [{}, { b: 2 }]);
    // side chat 里打开的：T3 放进主会话的面板，组件收到的仍是 side chat 和它的参数
    calls.mainOf = { t2: main };
    api.panels.open("ok", { thread: side, params: { c: 3 } });
    const shown = host.PanelSurface({ threadRef: main, surface }).props.children.props.children.props;
    assert.deepEqual([shown.threadId, shown.params], ["t2", { c: 3 }]);
    // 命令面板开着时换了会话：按执行这一刻的来
    const where = [];
    api.commands.register({ id: "here", title: "这里", when: (c) => c.threadId !== "t9", run: (c) => where.push(c.threadId) });
    host.setChat(main, null);
    const here = host.paletteItems("").find((i) => i.value.endsWith(":here"));
    host.setChat(side, null);
    await here.run();
    host.setChat({ ...main, threadId: "t9" }, null);
    await here.run();
    assert.deepEqual([where, calls.toasts.at(-1).description], [["t2"], "在当前会话里不能用"]);
    // 菜单：点的时候不重新问扩展，换了顺序也不会点错；停用后点了只提示
    let n = 0;
    const ran = [];
    api.menus.register("thread", () => [{ id: "m", label: `第 ${++n} 次`, run: () => ran.push(n) }]);
    const ref = { ...main };
    const [item] = host.withMenu("thread", ref, []);
    host.runMenu("thread", ref, item.id);
    await null;
    assert.deepEqual([item.label, n, ran], ["第 1 次", 1, [1]]);
    assert.deepEqual(host.withMenu("thread", {}, ["原来的"]), ["原来的"], "没有会话时不加");
    // 输入框：各写各的；agent 提问时不盖掉草稿
    const box = (name, log, asking = false) => ({ handle: { current: { getSendContext: () => ({ answeringPendingUserInput: asking }), readSnapshot: () => ({ value: name }), insertTextAtEnd: (t) => (log.push(t), true), focusAtEnd() {}, resetCursorState() {} } }, prompt: { current: name }, target: name, setPrompt: (d, t) => log.push(`${d}=${t}`) });
    const [a, b] = [[], []];
    const leaveSide = host.trackComposer({ ...side, embedded: true }, box("旁边", b, true));
    host.setChat(main, box("主", a));
    assert.deepEqual([api.composer.getText(), api.composer.getText({ thread: side }), api.composer.insert("x", { thread: side }), api.composer.setText("y", { thread: side }), api.composer.setText("z")], ["主", "旁边", true, false, true]);
    assert.deepEqual([a, b], [["主=z"], ["x"]]);
    leaveSide();
    assert.equal(api.composer.getText({ thread: side }), null);
    // 代码块按它自己的会话判断
    api.codeBlocks.register("dot", C);
    host.store.set("t3x:scoped", { aa: { "proj:e1:p2": false } }).catch(() => {});
    const block = (thread) => host.CodeBlock({ language: "dot", code: "", native: "native", thread });
    assert.deepEqual([block(side), block(main).props.children.props.threadId], ["native", "t1"]);
    // 取消、停用之后，已经画出来的命令和菜单不再执行
    const count = life.disposers.length;
    api.commands.register({ id: "tmp", title: "x", run: C })();
    assert.equal(life.disposers.length, count, "自己取消的不留在清理列表里");
    host.deactivate(rec);
    calls.toasts.length = 0;
    await palette[0].run();
    host.runMenu("thread", ref, item.id);
    await null;
    assert.deepEqual([ran.length, calls.toasts.map((t) => t.description)], [1, ["扩展已停用", "扩展已停用"]]);
  });

  test("侧栏藏起会话、页面选中状态、设置页的组件", () => {
    const { host, calls, add } = load();
    const { rec, api } = add("aa");
    const threads = [{ environmentId: "e1", id: "t1", projectId: "p1", title: "一" }, { environmentId: "e1", id: "t2", projectId: "p2", title: "二" }];
    assert.deepEqual([host.listThreads(threads) === threads, host.hidingVersion()], [true, 0]);
    const off = api.sidebar.hideThreads((t) => t.projectId === "p2" && t.title === "二");
    add("cc").api.sidebar.hideThreads(() => { throw new Error("坏了"); });
    const out = host.listThreads(threads);
    assert.deepEqual(out.map((t) => t.id), ["t1"]);
    assert.equal(host.listThreads(threads), out, "没有变化时是同一个数组");
    off();
    assert.equal(host.listThreads(threads), threads);
    assert.throws(() => api.sidebar.hideThreads("p2"), /函数/);
    // 页面：id 和参数都要对上
    api.pages.register({ id: "home", title: "首页", Component: () => null });
    host.PageView({ extensionId: "aa", pageId: "home", search: { bot: 7 } });
    assert.deepEqual([["home"], ["home", { bot: "7" }], ["home", { bot: "8" }], ["hom"], ["home2"]].map((a) => api.pages.useIsOpen(...a)), [true, true, false, false, false]);
    calls.unmount();
    assert.equal(api.pages.useIsOpen("home"), false);
    host.deactivate(rec);
    const kit = host.settingsUi({ Row: "设置页的" });
    assert.deepEqual([kit.Row, kit.Kbd, host.settingsUi({}) === kit], ["设置页的", "kbd", true]);
  });

  test("示例 ui-tour 用到了每个位置", () => {
    const ext = readExtension(path.join(ROOT, "examples", "ui-tour"));
    for (const slot of Object.keys(pure.SLOTS)) if (!["chat.overlay", "composer.effort"].includes(slot)) assert(ext.files["web.js"].includes(`host.register("${slot}"`), slot);
    for (const [, name] of ext.files["web.js"].matchAll(/\bui\.([A-Z]\w+)/g)) assert(["Icon", "ComposerBanner", "ProjectIcon", "ProviderIcon"].includes(name) || Object.values(UI_KIT).some((m) => name in m), `ui.${name}`);
  });

  test("类型定义和实际接口对得上：组件名、界面位置、host 的各组接口", () => {
    const dts = fs.readFileSync(path.join(ROOT, "types", "t3x.d.ts"), "utf8");
    const typed = [...dts.slice(dts.indexOf("type UiName ="), dts.indexOf("export type Ui =")).matchAll(/"(\w+)"/g)].map((m) => m[1]);
    const kit = Object.values(UI_KIT).flatMap((m) => Object.keys(m));
    assert.deepEqual([...typed, "Section", "Row", "Tooltip"].sort(), [...kit].sort());
    const slots = [...dts.slice(dts.indexOf("export interface Slots {"), dts.indexOf("export interface Page {")).matchAll(/^ {2}"?([\w.]+)"?: /gm)].map((m) => m[1]);
    assert.deepEqual(slots, Object.keys(pure.SLOTS));
    const hostType = dts.slice(dts.indexOf("export interface Host {"), dts.indexOf("export interface T3x {"));
    const api = load().add("aa").api;
    for (const k of Object.keys(api)) assert(new RegExp(`^ {2}${k}\\??[:(<]`, "m").test(hostType), `types/t3x.d.ts 缺少 host.${k}`);
  });

  if (!official) return;
  test("host.ui 的每个组件都是 T3 里的那个（按 data-slot 或特征核对）", () => {
    const has = (s) => (body) => body.includes(s);
    // 组件名换成 data-slot 就是 T3 的写法；对不上名字的列在这里
    const special = {
      Tooltip: has("label:"), Spinner: has("role:`status`"), Menu: has("actionsRef"), Popover: has("actionsRef"), Select: has("actionsRef"), Dialog: has("ownerDocument"), DialogPopup: has("dialog-popup"),
      MenuLabel: has("menu-label"), SelectLabel: has("select-group-label"), InputGroupInput: has("unstyled:!0"),
      Section: has("hideTitle:"), Row: has("resetAction:"), PageHeader: has("--workspace-topbar-height"), PageContainer: has("mx-auto flex w-full flex-col"), ScrollArea: has("scroll-area"),
    };
    const kebab = (n) => n.replace(/[A-Z]/g, (c, i) => (i ? "-" : "") + c.toLowerCase());
    for (const [file, names] of Object.entries(UI_KIT)) {
      const src = official(`apps/server/dist/client/assets/${file}`);
      const locals = new Map([...src.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((x) => { const [l, e = l] = x.split(" as "); return [e, l]; })));
      for (const [name, exp] of Object.entries(names)) {
        const local = locals.get(exp);
        assert(local, `${file} 没有导出 ${exp}（${name}）`);
        const at = src.search(new RegExp(`function ${local.replace(/\$/g, "\\$")}\\(`));
        assert(at >= 0, `${name}：${file} 的 ${exp} 不是组件函数`);
        const end = src.indexOf("}function ", at);
        const body = src.slice(at, end < 0 || end - at > 9000 ? at + 9000 : end);
        assert((special[name] ?? has(`"data-slot":\`${kebab(name)}\``))(body), `${file} 的 ${exp} 不是 ${name}`);
      }
    }
    assert(runtime().includes("ui:{Button:t3xUiButton,"), "组件表没有交给宿主");
    // bind.panelThread：side chat 的面板放在哪个会话里，T3 自己打开面板前也这样换算
    const store = official("apps/server/dist/client/assets/PierreEntryIcon-DWjsIoyw.js");
    assert(store.includes("function dh(e){return uh.get(Y(e))??e}") && /[{,]dh as Ww[,}]/.test(store));
    assert(/[{,]Ww as \$1[,}]/.test(official("apps/server/dist/client/assets/ChatView-C7QGXF8Z.js")) && runtime().includes("panelThread:$1,"));
  });
};
