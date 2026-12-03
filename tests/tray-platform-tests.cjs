"use strict";
// apiVersion 9：菜单栏的平台差异由宿主处理。主进程（tray-platform.cjs）摆小窗、给图标环境；窗口里（tray-icon.js）按平台画图标。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../host/tray-platform.cjs");
const trayMain = require("../host/tray-main.cjs");
const { png, PNG, fakeElectron } = require("./fake-electron.cjs");

const ROOT = path.join(__dirname, "..");
const TOKEN = "T".repeat(24);
const SIZE = { width: 320, height: 420 };
const screen = (bounds, workArea) => ({ bounds, workArea });
const FHD = { x: 0, y: 0, width: 1920, height: 1080 };
const MAC = { platform: "macos", dark: true, scale: 2 };
const WIN = { platform: "windows", dark: false, scale: 1.5 };

/** 假 canvas：记下设过的属性和调过的方法，measureText 按字数算宽；toDataURL 带上画布大小。 */
function fakeDoc(log) {
  return {
    createElement(tag) {
      assert.equal(tag, "canvas");
      const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === "measureText" ? (s) => ({ width: [...s].length * 13 }) : (...args) => log.push([k, ...args])), set: (o, k, v) => (log.push([k, v]), true) });
      const c = { width: 300, height: 150, getContext: () => ctx, toDataURL: () => `data:image/png;base64,${Buffer.from(`${c.width}x${c.height}`).toString("base64")}` };
      return c;
    },
  };
}
const sizeOf = (url) => Buffer.from(url.split(",")[1], "base64").toString();
// 假 createImageBitmap：读 PNG 头里的宽高，不是 PNG 就报错（和浏览器一样）
async function createImageBitmap(blob) {
  const b = Buffer.from(await blob.arrayBuffer());
  if (b.toString("latin1", 1, 4) !== "PNG") throw new Error("InvalidStateError");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), close() {} };
}

/** 单独求值 tray-icon.js + tray.js：canvas 换成假的。 */
function loadHost(bridge, log = []) {
  const src = ["tray-icon.js", "tray.js"].map((f) => fs.readFileSync(path.join(ROOT, "host", f), "utf8")).join("\n");
  const api = new Function("serverBridge", "L", "TAG", "document", "createImageBitmap", `${src}\nreturn { trayApi, trayLook, trayStatus };`)(bridge, (zh) => zh, "[t3x]", fakeDoc(log), createImageBitmap);
  return { ...api, log };
}

module.exports = (test) => {
  test("菜单栏小窗摆放：菜单栏、任务栏在哪条边就从哪边往里开，夹在工作区里；自动隐藏、溢出区按最近的边", () => {
    const place = (a, display) => {
      const { x, y } = P.placePopover(a, SIZE, display);
      return [x, y];
    };
    const mac = screen({ x: 0, y: 0, width: 1440, height: 900 }, { x: 0, y: 25, width: 1440, height: 875 });
    assert.deepEqual(place({ x: 700, y: 0, width: 30, height: 24 }, mac), [555, 31], "macOS：图标正下方，离菜单栏留 6");
    assert.deepEqual(place({ x: 1400, y: 0, width: 30, height: 24 }, mac), [1114, 31], "右边不出屏幕");
    const bottom = screen(FHD, { x: 0, y: 0, width: 1920, height: 1032 });
    assert.deepEqual(place({ x: 1700, y: 1036, width: 24, height: 40 }, bottom), [1552, 606], "任务栏在下：开在图标上面");
    assert.deepEqual(place({ x: 1700, y: 4, width: 24, height: 40 }, screen(FHD, { x: 0, y: 48, width: 1920, height: 1032 })), [1552, 54], "任务栏在上");
    assert.deepEqual(place({ x: 19, y: 900, width: 24, height: 24 }, screen(FHD, { x: 62, y: 0, width: 1858, height: 1080 })), [68, 654], "任务栏在左：开在右边，上下不出屏幕");
    assert.deepEqual(place({ x: 1877, y: 900, width: 24, height: 24 }, screen(FHD, { x: 0, y: 0, width: 1858, height: 1080 })), [1532, 654], "任务栏在右");
    assert.deepEqual(place({ x: 1700, y: 1046, width: 24, height: 30 }, screen(FHD, FHD)), [1552, 620], "自动隐藏：图标离下边最近");
    assert.deepEqual(place({ x: 1500, y: 900, width: 24, height: 24 }, bottom), [1352, 474], "溢出区的面板里：按最近的边（下）开在图标上面");
    const second = screen({ x: 1920, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1032 });
    assert.deepEqual(place({ x: 3800, y: 1036, width: 24, height: 40 }, second), [3514, 606], "第二块屏幕：按它自己的工作区夹");
    assert.deepEqual(place({ x: 1880, y: 1000, width: 24, height: 24 }, bottom), [1594, 574], "溢出区里靠右的图标：任务栏只占下边，还是往上开");
    const small = P.placePopover({ x: 1200, y: 730, width: 24, height: 30 }, { width: 320, height: 760 }, screen({ x: 0, y: 0, width: 1280, height: 768 }, { x: 0, y: 0, width: 1280, height: 720 }));
    assert.deepEqual([small.y, small.height], [6, 708], "工作区放不下：缩到放得下，不出屏幕");
  });

  test("菜单栏（Windows 主进程）：图标当 1x 用，小窗不是面板、不设多桌面，拿不到图标位置时摆在鼠标旁边", () => {
    const { electron, log, trays, sender, popover } = fakeElectron();
    electron.screen.display = screen(FHD, { x: 0, y: 0, width: 1920, height: 1032 });
    const m = trayMain.createTrays(electron, () => {}, "win32");
    const w1 = sender(1);
    m.intercept(w1);
    const { openToken } = m.set(w1, "bar", { icon: PNG, popover: SIZE });
    assert.deepEqual(trays[0].img.reps, [{ scaleFactor: 1, dataURL: PNG }], "窗口里已经按缩放画好了");
    const opts = w1.handler({ url: "about:blank", frameName: `t3x-tray:bar:${openToken}` }).overrideBrowserWindowOptions;
    assert.deepEqual(["type" in opts, opts.skipTaskbar, opts.alwaysOnTop, opts.frame, opts.transparent], [false, true, true, false, true]);
    const win = popover();
    w1.emit("did-create-window", win, { url: "about:blank", frameName: `t3x-tray:bar:${openToken}` });
    assert.equal(win.allSpaces, undefined, "Windows 没有 macOS 那种多桌面");
    trays[0].bounds = { x: 0, y: 0, width: 0, height: 0 }; // 图标收在溢出区里
    electron.screen.cursor = { x: 1600, y: 1050 };
    trays[0].emit("click");
    assert.deepEqual(log.findLast((x) => x[0] === "nearest"), ["nearest", { x: 1600, y: 1050 }]);
    assert.deepEqual(win.bounds, { x: 1440, y: 606, width: 320, height: 420 }, "按鼠标的位置开在任务栏上面");
    electron.screen.cursor = { x: 1500, y: 700 }; // 鼠标移进小窗
    m.resize(w1, "bar", { width: 320, height: 421 });
    assert.deepEqual(win.bounds, { x: 1440, y: 605, width: 320, height: 421 }, "开着时改大小：还按打开时的位置，不跟着鼠标跑");
    assert.equal(P.popoverOptions(SIZE, "darwin").type, "panel");

    m.set(w1, "menu", { icon: PNG, items: [{ id: "a", label: "A" }] });
    trays[1].emit("click");
    assert.deepEqual(log.at(-1), ["popUp", 1], "Windows 上只有菜单的图标左键也弹菜单");
    const mac = fakeElectron();
    trayMain.createTrays(mac.electron, () => {}, "darwin").set(w1, "menu", { icon: PNG, items: [{ id: "a", label: "A" }] });
    mac.trays[0].emit("click");
    assert(!mac.log.some((x) => x[0] === "popUp"), "macOS 左键由系统弹 setContextMenu 的菜单");
  });

  test("图标环境：macOS 读系统外观、Windows 读任务栏深浅和主屏缩放；有人要过才监听，变了才推，窗口没了不推", () => {
    const { electron, log, sender } = fakeElectron();
    assert.deepEqual(P.trayEnv(electron, "darwin"), { platform: "macos", dark: true, scale: 2 });
    assert.deepEqual(log.at(-1), ["default", "AppleInterfaceStyle", "string"], "不看 nativeTheme：T3 会把它设成自己的主题");
    electron.systemPreferences.style = "";
    assert.equal(P.trayEnv(electron, "darwin").dark, false);
    electron.screen.display.scaleFactor = 1.25;
    assert.deepEqual(P.trayEnv(electron, "win32"), { platform: "windows", dark: true, scale: 1.25 });
    assert.deepEqual(P.trayEnv(electron, "linux"), { platform: "linux", dark: true, scale: 2 }, "Linux 读不到面板深浅：按深色、32 像素画");

    const get = P.envChannel(electron, "darwin");
    assert(!log.some((x) => x[0] === "subscribe"), "没人要时不监听");
    const [w1, w2] = [sender(1), sender(2)];
    assert.deepEqual(get(w1), { platform: "macos", dark: false, scale: 2 });
    get(w1);
    get(w2);
    assert.equal(log.filter((x) => x[0] === "subscribe").length, 1);
    electron.systemPreferences.notify();
    assert.deepEqual([w1.sent, w2.sent], [[], []], "没变不推");
    electron.systemPreferences.style = "Dark";
    w2.emit("destroyed");
    electron.systemPreferences.notify();
    assert.deepEqual(w1.sent, [["t3x:tray:env", { platform: "macos", dark: true, scale: 2 }]], "同一个窗口要几次也只推一份");
    assert.deepEqual(w2.sent, [], "窗口没了不推");

    const win = P.envChannel(electron, "win32");
    const w3 = sender(3);
    assert.equal(win(w3).dark, true);
    electron.nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = false;
    electron.nativeTheme.emit("updated");
    assert.deepEqual(w3.sent, [["t3x:tray:env", { platform: "windows", dark: false, scale: 1.25 }]]);
    electron.screen.display.scaleFactor = 2;
    electron.screen.emit("display-metrics-changed");
    assert.deepEqual(w3.sent.at(-1)[1].scale, 2, "只改了缩放也推");
    electron.screen.display.scaleFactor = 1.5; // 没有事件的变化：新窗口来要时现读，顺便推给别的窗口
    assert.equal(win(sender(4)).scale, 1.5);
    assert.equal(w3.sent.at(-1)[1].scale, 1.5);
  });

  test("画图标：status 的格式；macOS 没有状态时原样交，有状态时画状态点和胶囊；Windows 画成缩放后的方块，字放到悬停说明", async () => {
    const { trayLook, trayStatus, log } = loadHost(null);
    assert.equal(trayStatus(null), null);
    assert.deepEqual(trayStatus({ color: "#FBBF24", text: " 待批准\n2 " }), { color: "#FBBF24", text: "待批准 2" });
    for (const bad of [{ color: "red" }, { color: "#fff" }, { color: 1 }, { color: "#ffffff", text: 1 }, { color: "#ffffff", text: "x".repeat(41) }, "x"]) assert.throws(() => trayStatus(bad), /status/, JSON.stringify(bad));

    const pair = { onDark: png(36, 36), onLight: png(40, 36) };
    assert.deepEqual(await trayLook({ title: "2", tooltip: "t", icon: PNG }, MAC), { title: "2", tooltip: "t", icon: PNG, template: undefined }, "macOS 没有状态：原样交，模板图由系统着色");
    assert.equal((await trayLook({ icon: pair, template: false }, MAC)).icon, pair.onDark, "深色区域用 onDark");
    assert.equal((await trayLook({ icon: pair, template: false }, { ...MAC, dark: false })).icon, pair.onLight);
    assert.equal(log.length, 0, "原样交时不画");

    const st = { color: "#fbbf24", text: "待批准 2" };
    const badge = await trayLook({ title: "", icon: png(36, 36), status: st }, MAC);
    assert.equal(sizeOf(badge.icon), `${36 + 6 + 5 * 13 + 24}x36`, "图标 + 间距 + 胶囊（字宽 + 左右各 12）");
    assert.equal(badge.template, false, "带了颜色就不能当模板图");
    assert(log.some(([k, v]) => k === "globalCompositeOperation" && v === "source-in") && log.some(([k, v]) => k === "fillStyle" && v === "#ffffff"), "单色图按深色菜单栏涂白");
    assert.deepEqual(log.filter((x) => x[0] === "fillText").map((x) => x[1]), ["待批准 2"]);
    assert(log.some(([k, v]) => k === "fillStyle" && v === "#fbbf24"));
    log.length = 0;
    assert.equal(sizeOf((await trayLook({ icon: png(72, 36), template: false, status: { color: "#34d399", text: "" } }, MAC)).icon), "72x36", "没字时只有状态点；宽图标按高 36 缩放");
    assert(!log.some(([k, v]) => k === "globalCompositeOperation" && v === "source-in"), "彩色图不着色");

    log.length = 0;
    const win = await trayLook({ title: "3", tooltip: "说明", icon: png(100, 36), status: { color: "#fbbf24", text: "待批准" } }, WIN);
    assert.deepEqual([sizeOf(win.icon), win.tooltip, win.template, win.title], ["24x24", "待批准\n说明", false, "3"], "16 × 1.5；状态文字放到悬停说明第一行");
    assert.deepEqual(log.find((x) => x[0] === "drawImage").slice(2), [0, 0, 36, 36, 0, 0, 24, 24], "宽图（旧的“图标 + 标签”）取左边一块");
    assert(log.some(([k, v]) => k === "fillStyle" && v === "#000000"), "浅色任务栏涂黑");
    assert.equal((await trayLook({ title: "3", icon: PNG }, { ...WIN, scale: 1 })).tooltip, "3", "没有状态时 title 放到悬停说明");
    assert.equal(sizeOf((await trayLook({ icon: PNG }, { ...WIN, scale: 1.25 })).icon), "20x20");
    assert.equal(sizeOf((await trayLook({ icon: PNG }, { ...WIN, scale: 5 })).icon), "64x64", "主进程收图上限 64 像素：再大由 Windows 缩");
    log.length = 0;
    const text = await trayLook({ title: "12" }, { ...WIN, dark: true });
    assert.deepEqual([sizeOf(text.icon), log.find((x) => x[0] === "fillText")[1], log.findLast((x) => x[0] === "fillStyle")[1]], ["24x24", "12", "#ffffff"], "只有 title：把字画成图标");
    assert.equal((await trayLook({}, WIN)).icon, null, "什么都没有：交给主进程报错");
    assert.equal((await trayLook({ icon: PNG, tooltip: 5 }, WIN)).tooltip, 5, "类型不对的原样交给主进程报错");
    const linux = await trayLook({ title: "3", icon: PNG, status: { color: "#fbbf24", text: "待批准" } }, { platform: "linux", dark: true, scale: 2 });
    assert.equal(sizeOf(linux.icon), "32x32", "Linux 和 Windows 一样画成方块");
    assert.equal(linux.tooltip, "待批准", "字放到悬停说明");
    await assert.rejects(trayLook({ icon: `data:image/png;base64,${Buffer.from("not png").toString("base64")}` }, WIN), /解不出/);
  });

  test("host.tray（apiVersion 9）：icon 可以给两张、status 要有图标、features 按平台；图标环境变了按上次的内容重画，被后来的 set 盖过的不发", async () => {
    const calls = [];
    let push = null;
    let env = MAC;
    const bridge = {
      tray: {
        platform: "darwin",
        env: async () => (calls.push(["env"]), env),
        onEnv: (fn) => (push = fn),
        set: async (id, spec) => void calls.push(["set", id, spec.icon, spec.title]),
        clear: async (id) => void calls.push(["clear", id]),
        onSelect: () => {},
      },
    };
    const { trayApi } = loadHost(bridge);
    const [dark, light] = [png(36, 36), png(40, 36)];
    const life = { alive: true, disposers: [] };
    const api = trayApi({ manifest: { id: "bar", permissions: ["tray"], assets: ["d.png", "l.png"] }, files: { "d.png": dark, "l.png": light } }, life);
    assert.deepEqual(api.features, { platform: "macos", inlineText: true });
    assert(Object.isFrozen(api.features));
    await assert.rejects(api.set({ title: "1", status: { color: "#ffffff" } }), /要和 icon 一起用/);
    await assert.rejects(api.set({ icon: { onDark: "d.png", onLight: "nope.png" } }), /PNG/);
    await assert.rejects(api.set({ icon: "d.png", status: { color: "blue" } }), /status/);
    await assert.rejects(api.set({ icon: { onDark: "d.png" } }), /onDark、onLight 都要给/, "缺一张：现在就报，不等换了深浅");
    assert.deepEqual(calls, [], "参数不对时什么都不发");

    const first = api.set({ icon: { onDark: "d.png", onLight: "l.png" }, title: "a" });
    const second = api.set({ icon: { onDark: "d.png", onLight: "l.png" }, title: "b" });
    await Promise.all([first, second]);
    assert.deepEqual(calls.filter((x) => x[0] === "set"), [["set", "bar", dark, "b"]], "前一个还在等环境时被盖过：不再发");
    calls.length = 0;
    push({ ...MAC, dark: false });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls, [["set", "bar", light, "b"]], "环境变了按上次的内容重画，不再问环境");
    await api.clear();
    calls.length = 0;
    push(MAC);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls, [], "去掉之后不重画");
    await api.set({ icon: "d.png" });
    for (const fn of life.disposers.splice(0).reverse()) fn();
    life.alive = false;
    calls.length = 0;
    push({ ...MAC, dark: false });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls, [], "停用后不重画");

    // 第一次问环境时推送先到：推送的更新，回包不能盖掉它
    let release = null;
    const racing = loadHost({ tray: { ...bridge.tray, env: () => new Promise((r) => (release = r)) } });
    const r = racing.trayApi({ manifest: { id: "bar", permissions: ["tray"], assets: ["d.png", "l.png"] }, files: { "d.png": dark, "l.png": light } }, { alive: true, disposers: [] });
    calls.length = 0;
    const pending = r.set({ icon: { onDark: "d.png", onLight: "l.png" }, title: "r" });
    push({ ...MAC, dark: false });
    release(MAC);
    await pending;
    await new Promise((res) => setTimeout(res, 0));
    assert.deepEqual(calls.filter((x) => x[0] === "set"), [["set", "bar", light, "r"]], "只发一次，用推送的浅色");
    await r.set({ icon: { onDark: "d.png", onLight: "l.png" }, title: "r2" });
    assert.deepEqual(calls.at(-1), ["set", "bar", light, "r2"], "缓存里也是推送的那份");

    env = WIN;
    const win = loadHost({ tray: { ...bridge.tray, platform: "win32" } }).trayApi({ manifest: { id: "bar", permissions: ["tray"] }, files: {} }, { alive: true, disposers: [] });
    assert.deepEqual(win.features, { platform: "windows", inlineText: false });
    const lx = loadHost({ tray: { ...bridge.tray, platform: "linux" } }).trayApi({ manifest: { id: "bar", permissions: ["tray"] }, files: {} }, { alive: true, disposers: [] });
    assert.deepEqual(lx.features, { platform: "linux", inlineText: false });
    assert.equal(loadHost(null).trayApi({ manifest: { id: "bar", permissions: ["tray"] }, files: {} }, { alive: true, disposers: [] }).features, null, "不是桌面版");
  });
};
