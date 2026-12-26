#!/usr/bin/env node
"use strict";
// 自检：纯函数、示例扩展能在宿主的包装里编译并激活、补丁能打到官方 T3 Code（版本见 lib/patch.cjs 的 T3_VERSION）上、asar 写出来能读回、注册表哈希一致。
// 用法：node tests/verify.cjs [官方 T3 Code.app]（没有官方 app 时跳过补丁相关检查）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
// Linux 上自动更新的缓存目录按 XDG_CACHE_HOME 算：测试里一律按传进去的 home 算，要用它的测试自己设
delete process.env.XDG_CACHE_HOME;
const pure = require("../host/pure.js");
const { registry, runtime, readExtension, EXAMPLES, MARKER } = require("../lib/build.cjs");
const { readAsar, findOne, sha256 } = require("../lib/asar.cjs");

// 测试按登记顺序在文件末尾依次执行，支持 async。
let passed = 0;
const queue = [];
function test(name, fn) {
  queue.push([name, fn]);
}

test("plugin.json 校验", () => {
  const ok = { id: "demo", apiVersion: 1, name: "Demo", version: "1.0.0", entries: { web: "web.js" } };
  assert.deepEqual(pure.t3xCheckManifest(ok, { "web.js": "" }).web, ["web.js"]);
  assert.throws(() => pure.t3xCheckManifest({ ...ok, id: "Bad Id" }), /id/);
  for (const apiVersion of [0, 12, 2.5, "2"]) assert.throws(() => pure.t3xCheckManifest({ ...ok, apiVersion }), /apiVersion/, String(apiVersion));
  for (const apiVersion of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) pure.t3xCheckManifest({ ...ok, apiVersion }, { "web.js": "" }); // 2 加了 Input / Select、openSettings、contextMenu；3 加了 dom、confirm；4 加了后台扩展；5 加了 agent、outputs；6 加了 server.call、t3x.handle / lang；7 加了 tray、agent.replies；8 加了 t3、system；9 加了 tray 的 status、按平台画图标；10 加了界面位置、整页等（ui-tests.cjs）
  // agent 权限只有 apiVersion 5 起的宿主认识：旧版本声明了也拒绝，免得旧宿主装上后没有 host.agent
  assert.throws(() => pure.t3xCheckManifest({ ...ok, apiVersion: 4, permissions: ["ui", "agent"] }, { "web.js": "" }), /apiVersion 5/);
  pure.t3xCheckManifest({ ...ok, apiVersion: 5, permissions: ["ui", "agent"] }, { "web.js": "" });
  for (const p of ["t3-internals", "system"]) {
    assert.throws(() => pure.t3xCheckManifest({ ...ok, apiVersion: 7, permissions: [p] }, { "web.js": "" }), /apiVersion 8/, p);
    pure.t3xCheckManifest({ ...ok, apiVersion: 8, permissions: [p] }, { "web.js": "" });
  }
  assert.throws(() => pure.t3xCheckManifest({ ...ok, entries: { web: "../x.js" } }), /路径/);
  assert.throws(() => pure.t3xCheckManifest({ ...ok, entries: { web: ["a.js", "a.js"] } }), /两次/);
  assert.deepEqual(pure.t3xCheckManifest({ ...ok, locales: { en: { name: "Demo", description: "d" } } }, { "web.js": "" }).web, ["web.js"]);
  for (const locales of [[], { en: [] }, { en: { name: "" } }, { en: { name: "x".repeat(61) } }, { en: { name: {} } }, { "../x": {} }]) {
    assert.throws(() => pure.t3xCheckManifest({ ...ok, locales }), /locales/, JSON.stringify(locales));
    assert(pure.t3xLocalesError(locales), JSON.stringify(locales)); // 注册表条目走同一套规则
  }
  assert.throws(() => pure.t3xCheckManifest({ ...ok, assets: Array.from({ length: 64 }, (_, i) => `${i}.png`) }), /超过 64/);
  assert.throws(() => pure.t3xCheckManifest({ ...ok, entries: { web: "/abs.js" } }), /路径/);
  assert.throws(() => pure.t3xCheckManifest(ok, {}), /缺少文件/);
  assert.throws(() => pure.t3xCheckManifest({ ...ok, entries: {} }), /至少/);
  // 显示在设置页的字段类型不对会让整个区块渲染失败
  assert.throws(() => pure.t3xCheckManifest({ ...ok, description: { a: 1 } }), /description/);
  assert.throws(() => pure.t3xCheckManifest({ ...ok, entries: { web: "web.js", styles: "a.css" } }), /styles/);
});

test("注册表校验", () => {
  assert.throws(() => pure.t3xCheckRegistry({ apiVersion: 1 }), /注册表/);
  assert.throws(() => pure.t3xCheckRegistry({ apiVersion: 1, extensions: [{ id: "x1", manifest: "a" }] }), /条目无效/);
  assert.throws(() => pure.t3xCheckRegistry({ apiVersion: 1, extensions: [{ id: "x1", manifest: "a", sha256: { "a": "x" } }] }), /条目无效/);
  assert.throws(() => pure.t3xCheckRegistry({ apiVersion: 1, extensions: [{ id: "x1", name: { a: 1 }, manifest: "a", sha256: {} }] }), /条目无效/);
  const reg = registry();
  pure.t3xCheckRegistry(reg);
  assert.deepEqual(reg.extensions.map((e) => e.id), ["hello-badge"]);
  for (const e of reg.extensions) {
    const dir = path.join(ROOT, "registry", path.dirname(e.manifest));
    for (const [p, hash] of Object.entries(e.sha256)) assert.equal(sha256(fs.readFileSync(path.join(dir, p))), hash, `${e.id}/${p}`);
  }
  const onDisk = path.join(ROOT, "registry", "index.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(onDisk, "utf8")), reg, "registry/index.json 过期，运行 node lib/build.cjs");
});

test("推理档位整理", () => {
  const calls = [];
  const traits = { selectValue: () => "high", changeSelect: (d, id) => calls.push(id), changeBoolean: (id, v) => calls.push(v) };
  const choices = () => [{ id: "low", label: "Low" }, { id: "high", label: "High", isDefault: true }, { id: "max", label: "Max" }];
  const m = pure.t3xEffortModel({ control: { kind: "select", descriptor: { id: "effort", label: "Effort" } }, traits }, choices);
  assert.deepEqual([m.activeIndex, m.defaultIndex, m.steps.length], [1, 1, 3]);
  m.select(1); // 当前档不重复提交
  m.select(2);
  const b = pure.t3xEffortModel({ control: { kind: "boolean", descriptor: { id: "thinking", currentValue: true } }, traits, locked: true }, choices);
  assert.deepEqual([b.activeIndex, b.disabled], [1, true]);
  b.select(0);
  assert.deepEqual(calls, ["max", false]);
  assert.equal(pure.t3xEffortModel({ control: { kind: "select", descriptor: {} }, traits }, () => []), null);
});

// 宿主用 function(host){"use strict"; …} 包住扩展代码；这里在 vm 里做同样的事，并给最少的 DOM 替身。
function fakeHost(ext, calls) {
  const storage = new Map();
  return {
    id: ext.manifest.id,
    React: { useState: (v) => [typeof v === "function" ? v() : v, () => {}], useRef: (v) => ({ current: v }), useEffect() {}, useReducer: () => [] },
    h: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    register: (slot, c) => calls.push(["register", slot, typeof c]),
    settings: (c) => calls.push(["settings", typeof c, c]),
    storage: { get: (k, f) => (storage.has(k) ? storage.get(k) : f), set: (k, v) => storage.set(k, v), subscribe: () => () => {}, use: (k, f) => f },
    files: { list: () => Object.keys(ext.files), text: (p) => ext.files[p], url: (p) => (ext.files[p]?.startsWith("data:") ? ext.files[p] : null) },
    style: (css) => (calls.push(["style", css.length]), () => {}),
    onDispose() {},
    chat: { last: () => null },
    lang: () => "zh",
    useLang: () => "zh",
    t: (zh) => zh,
  };
}

test("示例扩展在宿主包装里编译并激活", () => {
  for (const ext of EXAMPLES.map((id) => readExtension(path.join(ROOT, "examples", id)))) {
    const web = pure.t3xCheckManifest(ext.manifest, ext.files).web;
    const code = web.map((p) => ext.files[p]).join("\n;\n");
    const ctx = vm.createContext({
      window: { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} },
      document: { createElement: () => ({ dataset: {}, style: {}, setAttribute() {}, remove() {} }), body: { appendChild() {} }, addEventListener() {}, removeEventListener() {} },
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      setTimeout,
      clearTimeout,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      console,
    });
    const run = vm.runInContext(`(function(host){"use strict";\n${code}\n})`, ctx, { filename: `${ext.manifest.id}/web.js` });
    const calls = [];
    const cleanup = run(fakeHost(ext, calls));
    assert(calls.some((c) => c[0] === "register"), `${ext.manifest.id} 没有注册挂载点`);
    const settingsCall = calls.find((c) => c[0] === "settings");
    assert(settingsCall, `${ext.manifest.id} 没有设置面板`);
    if (cleanup) cleanup();
  }
});

test("宿主设置页：无嵌套弹窗、对接 openSettings、appearancePatch 暴露完整 t3xUi", () => {
  const SETTINGS_FILES = ["settings.js", "settings-installed.js", "settings-browse.js"];
  const settingsSrc = SETTINGS_FILES.map((f) => fs.readFileSync(path.join(ROOT, "host", f), "utf8")).join("\n");
  const cssSrc = fs.readFileSync(path.join(ROOT, "host/host.css"), "utf8");
  assert(!settingsSrc.includes("ExtensionSettingsDialog"), "不应保留嵌套设置弹窗组件");
  assert(!cssSrc.includes(".t3x-dialog-backdrop"), "不应保留嵌套设置弹窗样式");
  assert(settingsSrc.includes("takeSettingsRequest("), "设置页应调用 takeSettingsRequest()");
  assert(settingsSrc.includes("subscribeSettingsRequest("), "设置页应订阅 subscribeSettingsRequest()");
  assert(!/window\.(confirm|alert|prompt)\(/.test(settingsSrc), "设置页的确认框要用 T3 自己的（showConfirm），不用浏览器原生弹窗");

  const { appearancePatch } = require("../lib/patch.cjs");
  const patched = appearancePatch.apply("/* dummy */");
  // 各键借的是哪个组件，在下面“补丁打到官方”里按组件本身核对（别名每个 T3 版本都会变）
  for (const key of ["Section", "Row", "Switch", "Button", "Input", "Select", "SelectTrigger", "SelectValue", "SelectPopup", "SelectItem",
    "InputGroup", "InputGroupAddon", "InputGroupInput", "Alert", "AlertDescription", "AlertAction", "toast", "Badge", "Skeleton",
    "Empty", "EmptyHeader", "EmptyTitle", "EmptyDescription", "EmptyContent"]) {
    assert(new RegExp(`const t3xUi=\\{(?:[^}]*,)?${key}:`).test(patched), `appearancePatch 缺少 ${key}`);
  }
  const uiKeys = new Set(/const t3xUi=\{([^}]*)\}/.exec(patched)[1].split(",").map((s) => s.split(":")[0]));
  const hostSrc = ["community.js", ...SETTINGS_FILES].map((f) => fs.readFileSync(path.join(ROOT, "host", f), "utf8")).join("\n");
  for (const [, k] of hostSrc.matchAll(/\bui\.(\w+)/g)) assert(uiKeys.has(k), `宿主用了 ui.${k}，t3xUi 里没有`);
});

test("宿主运行时能在 ES 模块里编译", () => {
  const code = runtime();
  assert(code.startsWith(MARKER));
  // 宿主追加在 T3 的模块末尾，依赖模块里的 React、jsx 运行时等名字（0.1.18 是 Z / $ / hc）；这里只用 node --check 检查语法，名字由下面的补丁检查核对。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-rt-"));
  try {
    const file = path.join(dir, "rt.mjs");
    fs.writeFileSync(file, `const Z={Component:class{}},$={},hc=()=>[];\n${code}\nexport {};`);
    const r = require("node:child_process").spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("主程序换成自己的 Mach-O UUID：只改 LC_UUID 的 16 字节，值由 bundle id 推出，重装后不变", () => {
  const { setExecutableUuid } = require("../install.cjs");
  // 最小 64 位 Mach-O：32 字节头，一条 24 字节的占位命令，再是 LC_UUID，UUID 落在第 64 字节
  const macho = Buffer.alloc(256, 0xaa);
  macho.writeUInt32LE(0xfeedfacf, 0);
  macho.writeUInt32LE(2, 16);
  macho.writeUInt32LE(0x2, 32);
  macho.writeUInt32LE(24, 36);
  macho.writeUInt32LE(0x1b, 56);
  macho.writeUInt32LE(24, 60);
  const fat = Buffer.alloc(4096 + 2 * macho.length);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(2, 4);
  for (let i = 0; i < 2; i++) {
    fat.writeUInt32BE(4096 + i * macho.length, 16 + i * 20);
    fat.writeUInt32BE(macho.length, 20 + i * 20);
    macho.copy(fat, 4096 + i * macho.length);
  }
  // 写死推算方式：改了它，已经允许过的用户会被再问一次
  const uuid = (i) => require("node:crypto").createHash("sha256").update(`local.t3-extensions.app/${i}`).digest().subarray(0, 16);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-uuid-"));
  try {
    const exe = path.join(dir, "exe");
    for (const [input, at] of [[macho, [64]], [fat, [4096 + 64, 4096 + 256 + 64]]]) {
      const want = Buffer.from(input);
      at.forEach((off, i) => uuid(i).copy(want, off));
      fs.writeFileSync(exe, input);
      setExecutableUuid(exe);
      assert(fs.readFileSync(exe).equals(want), "只该改 LC_UUID 的 16 字节");
      setExecutableUuid(exe);
      assert(fs.readFileSync(exe).equals(want), "再做一次应该不变");
    }
    macho.writeUInt32LE(16, 60);
    fs.writeFileSync(exe, macho);
    assert.throws(() => setExecutableUuid(exe), /LC_UUID 格式不对/);
    assert(fs.readFileSync(exe).equals(macho), "格式不对时不能写");
    if (process.platform === "darwin") {
      fs.writeFileSync(exe, fs.readFileSync(process.execPath)); // 真的 Mach-O 也能认
      setExecutableUuid(exe);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// appearancePatch 补导入的组件各自的 data-slot（作用域 hook 没有，靠导出名核对）
const ADDED_SLOTS = {
  t3xBadge: "badge", t3xAlertAction: "alert-action", t3xEmpty: "empty",
  t3xEmptyHeader: "empty-header", t3xEmptyTitle: "empty-title", t3xEmptyDescription: "empty-description", t3xEmptyContent: "empty-content",
};
// 执行 T3 的 ES 模块（只为拿里面的纯函数）：import 都换成万能替身（取属性、调用、new 都返回自己），export 换成返回对象
function loadWithStubs(src) {
  const names = [];
  let ret = "";
  const body = src
    .replace(/\/\/# sourceMappingURL=.*$/m, "")
    .replace(/import\{([^}]*)\}from"[^"]+";/g, (_, list) => (names.push(...list.split(",").map((x) => x.split(" as ").pop().trim())), ""))
    .replace(/import\*as ([\w$]+) from"[^"]+";/g, (_, n) => (names.push(n), ""))
    .replace(/import"[^"]+";/g, "")
    .replace(/\bimport\.meta\b/g, "__stub")
    .replace(/export\{([^}]*)\};?/, (_, list) => ((ret = `return {${list.split(",").map((x) => { const [l, e = l] = x.split(" as "); return `${JSON.stringify(e)}:${l}`; }).join(",")}};`), ""));
  const stub = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : k === "then" ? undefined : stub), apply: () => stub, construct: () => stub });
  // BroadcastChannel：0.1.15 起合并函数所在的模块顶层会开一个，真的 BroadcastChannel 会让进程一直不退出
  const globals = ["URL", "window", "document", "navigator", "localStorage", "sessionStorage", "location", "self", "BroadcastChannel"];
  return new Function("__stub", ...globals, `${names.length ? `const ${names.map((n) => `${n}=__stub`).join(",")};` : ""}\n${body}\n${ret}`)(stub, ...globals.map(() => stub));
}

const official = process.argv[2] ?? (process.platform === "linux" ? "/opt/T3 Code (Beta)" : "/Applications/T3 Code (Beta).app");
// Linux（官方 deb 装的目录、解开的 AppImage）：resources/app.asar，版本读里面的 package.json
const bundle = official.endsWith(".app");
const asarFile = bundle ? path.join(official, "Contents", "Resources", "app.asar") : path.join(official, "resources", "app.asar");
const { T3_VERSION } = require("../lib/patch.cjs");
const officialVersion = !fs.existsSync(asarFile)
  ? null
  : bundle
    ? require("node:child_process").execFileSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", path.join(official, "Contents", "Info.plist")], { encoding: "utf8" }).trim()
    : JSON.parse(readAsar(asarFile).read("package.json")).version;
if (officialVersion === T3_VERSION) {
  test(`补丁打到官方 ${T3_VERSION}，asar 写出后能读回`, () => {
    const { patchArchive, patchesFor } = require("../install.cjs");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-asar-"));
    try {
      const out = path.join(dir, "app.asar");
      const headerHash = patchArchive(asarFile, patchesFor(true), out);
      const before = readAsar(asarFile);
      const after = readAsar(out);
      assert.equal(sha256(after.headerJson), headerHash);
      assert.deepEqual([...after.files.keys()], [...before.files.keys()]);
      for (const p of patchesFor(true)) {
        const key = findOne(after, p.targetRegex, p.label);
        const bytes = after.read(key);
        assert(bytes.toString("utf8").includes(p.marker), `${key} 缺少标记`);
        assert.equal(after.files.get(key).integrity.hash, sha256(bytes), `${key} integrity`);
      }
      let same = 0;
      for (const key of [...before.files.keys()].filter((_, i) => i % 50 === 0)) {
        if (patchesFor(true).some((p) => p.targetRegex.test(key))) continue;
        assert(before.read(key).equals(after.read(key)), key);
        same += 1;
      }
      assert(same > 10);
      // 模块的导出名 -> 模块里的局部名
      const exportsOf = (src) => new Map([...src.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((x) => { const [l, e = l] = x.split(" as "); return [e, l]; })));
      const escRe = (s) => s.replace(/\$/g, "\\$");
      const coreSrc = fs.readFileSync(path.join(__dirname, "..", "host", "core.js"), "utf8");
      // host.contextMenu 动态引入 T3 自己的右键菜单：文件要在宿主所在模块同目录，0.1.15 起它不再导出，导出名是 contextMenuPatch 补的，
      // 补出去的要是 show(items, position[, options, 翻译函数（有默认值）, 最小宽度])，而且是 T3 的 contextMenu.show 在不用原生菜单时调的那个
      const { contextMenuPatch } = require("../lib/patch.cjs");
      const menuName = /CONTEXT_MENU_MODULE = "\.\/([\w.-]+)"/.exec(coreSrc)[1];
      assert(contextMenuPatch.targetRegex.test(`apps/server/dist/client/assets/${menuName}`), "CONTEXT_MENU_MODULE 要是 contextMenuPatch 补导出的那个模块");
      const menu = before.read(`apps/server/dist/client/assets/${menuName}`).toString("utf8");
      const [, menuShow, menuExport] = /export\{([\w$]+) as ([\w$]+)\};/.exec(contextMenuPatch.apply(""));
      assert(coreSrc.includes(`m.${menuExport}(items, position)`), "host.contextMenu 要调用补出去的导出名");
      assert(new RegExp(`function ${escRe(menuShow)}\\(e,t,n,r=[\\w$]+,i\\)\\{return [\\w$]+\\(\\),new Promise`).test(menu) && menu.includes(`.showContextMenu(e,t,n):${menuShow}(e,t,n,i,r?.minWidth)`), "右键菜单函数变了（要是不用原生菜单时用的那个）");
      // showConfirm 动态引入 T3 的确认框：导出名（0.1.18 是 Kj）是 confirm(message, { variant })，没有确认框挂载时返回 undefined
      const confirmName = /CONFIRM_MODULE = "\.\/([\w.-]+)"/.exec(coreSrc)[1];
      const confirmSrc = before.read(`apps/server/dist/client/assets/${confirmName}`).toString("utf8");
      const confirmExp = /\(await m\.([\w$]+)\(message, options\)\)/.exec(coreSrc)[1];
      const confirmFn = exportsOf(confirmSrc).get(confirmExp);
      // 0.1.16 起按当前工作窗口（弹出的会话窗口也算）取确认框的 store：窗口关了、没有确认框挂载时返回 undefined
      const confirmStore = confirmFn && new RegExp(`function ${escRe(confirmFn)}\\(e,t,n=[\\w$]+\\(\\)\\)\\{if\\(!n\\?\\.closed\\)return ([\\w$]+)\\(n\\)\\.request\\(e,t\\)\\}`).exec(confirmSrc)?.[1];
      // store 要是按窗口取“已有的那个”（主窗口用模块里建好的那份，弹窗各自一份），而且它的 request 在没有确认框挂载时返回 undefined
      const storeOf = confirmStore && new RegExp(`function ${escRe(confirmStore)}\\(e\\)\\{if\\(e===globalThis\\.window\\)return ([\\w$]+);let t=([\\w$]+)\\.get\\(e\\);return t\\|\\|\\(t=([\\w$]+)\\(\\),\\2\\.set\\(e,t\\)\\),t\\}`).exec(confirmSrc);
      const storeFactory = storeOf && confirmSrc.slice(confirmSrc.indexOf(`function ${storeOf[3]}(){`), confirmSrc.indexOf(`function ${storeOf[3]}(){`) + 1500);
      assert(
        storeOf && confirmSrc.includes(`${storeOf[1]}=${storeOf[3]}()`) && storeFactory.includes("request(r,a){if(n.size!==0)return new Promise(n=>{t.push({message:r,variant:a?.variant??`default`"),
        "确认框模块的导出变了",
      );
      const toastName = /TOAST_MODULE = "\.\/([\w.-]+)"/.exec(coreSrc)[1];
      const { appearancePatch } = require("../lib/patch.cjs");
      const appearance = before.read(findOne(before, appearancePatch.targetRegex, appearancePatch.label)).toString("utf8");
      // 聊天补丁：working / awaiting 和 T3 传给原生时间线的是同一个东西（变量名写错时语法照样通过，扩展会拿到别的值）
      const { chatPatch } = require("../lib/patch.cjs");
      const chatSrc = before.read(findOne(before, chatPatch.targetRegex, chatPatch.label)).toString("utf8");
      const state = /t3xHost\.ChatOverlay,\{state:\{(.*?)\},composer:/.exec(chatPatch.apply(chatSrc))[1];
      const field = (k) => new RegExp(`(?:^|,)${k}:(.*?)(?=,[a-zA-Z]+:|$)`).exec(state)?.[1];
      assert.equal(field("working"), /isWorking:([\w$]+),runlessWorkActive:/.exec(chatSrc)?.[1], "working 要和原生时间线的 isWorking 是同一个变量");
      assert.equal(field("awaiting"), /awaitingUser:(.*?),awaitingRequestId:/.exec(chatSrc)?.[1], "awaiting 要照抄原生时间线的 awaitingUser");
      assert.equal(field("compacting"), /isCompacting:([\w$]+),awaitingUser:/.exec(chatSrc)?.[1], "compacting 要是原生时间线的 isCompacting");
      assert.equal(field("context"), /sources:[^,]+,contextWindow:([\w$]+)\}/.exec(chatSrc)?.[1], "context 要是输入框 Context 一栏用的 contextWindow");
      const contextView = /\{usage:([\w$]+)\}=e,[\s\S]{0,4000}/.exec(chatSrc);
      for (const f of ["usedTokens", "maxTokens", "usedPercentage", "autoCompactThreshold"]) assert(contextView?.[0].includes(`${contextView[1]}.${f}`), `Context 一栏不再用 ${f}：宿主要换回文档写的名字`);
      // 其余字段沿 T3 自己的用法认：会话引用是交给文件元数据容器的 threadRef，会话 key 由它算；provider 选择照 T3 锁定 provider 的那段
      const embeddedProp = /embedded:([\w$]+)\}=e,/.exec(chatSrc)?.[1];
      const embedded = embeddedProp && new RegExp(`,([\\w$]+)=${escRe(embeddedProp)}!==void 0,`).exec(chatSrc)?.[1];
      assert(embedded && field("embedded") === embedded, "embedded 要是 side chat 嵌入视图的那个标记");
      const { CHAT_POPOUT, CHAT_VIEW_RETURN } = require("../lib/patch.cjs");
      assert(new RegExp(`,${escRe(CHAT_POPOUT)}=!${escRe(embedded)}&&[\\w$]+!==window,`).test(chatSrc), "CHAT_POPOUT 要是“这是弹窗里的那份聊天视图”的标记");
      assert(chatPatch.apply(chatSrc).includes(`${CHAT_POPOUT}?null:(0,$.jsx)(t3xHost.ChatOverlay,`), "弹窗里不挂 ChatOverlay");
      const ref = /threadRef:([\w$]+),cwd:/.exec(CHAT_VIEW_RETURN)?.[1];
      assert.equal(field("threadId"), `${ref}?.threadId??null`, "threadId 要取聊天视图的会话引用");
      // host.composer：四个名字要是 T3 自己撤回一轮后把文字放回输入框时用的那几个
      const composer = /composer:\{handle:([\w$]+),prompt:([\w$]+),target:([\w$]+),setPrompt:([\w$]+)\}/.exec(chatPatch.apply(chatSrc));
      assert(composer && chatSrc.includes(`promptRef:${composer[2]},composerRef:${composer[1]},composerDraftTarget:${composer[3]},setThreadError:`), "输入框的 ref、文字和草稿归属变了");
      assert(chatSrc.includes(`composerDraftTarget:${composer[3]},setComposerDraftPrompt:${composer[4]},promptRef:${composer[2]},`), "草稿的 setPrompt 变了");
      assert.equal(field("environmentId"), `${ref}?.environmentId??null`, "environmentId 要取聊天视图的会话引用");
      const key = new RegExp(`([\\w$]+)=${escRe(ref)}\\?[\\w$]+\\(${escRe(ref)}\\):null,[\\w$]+\\[\\d+\\]=${escRe(ref)},[\\w$]+\\[\\d+\\]=\\1\\);let ([\\w$]+)=\\1,`).exec(chatSrc)?.[2];
      assert.equal(field("threadKey"), key, "threadKey 要是由会话引用算出的 key");
      const sel = /,([\w$]+)=[\w$]+\(\{thread:([\w$]+),selectedProvider:([\w$]+),threadProvider:[\w$]+,providers:([\w$]+)\}\),[\w$]+=([\w$]+)\?null:\1,/.exec(chatSrc);
      assert(sel, "找不到 T3 锁定 provider 的那段");
      const [, locked, thread, selected, providers, handoff] = sel;
      const running = new RegExp(`lockedProvider:${escRe(locked)},lockedInstanceId:[^}]*\\}\\),[\\w$]+=([\\w$]+)\\?\\.driverKind\\?\\?[\\w$]+,([\\w$]+)=\\1\\?\\.instanceId\\?\\?null`).exec(chatSrc)?.[2];
      assert.equal(field("providerInstanceId"), `${handoff}&&${selected}||${running}`, "providerInstanceId：可 handoff 时跟随选择器，否则是正在运行的实例");
      assert.equal(field("providers"), providers, "providers 要是 T3 选 provider 用的列表");
      assert.equal(field("model"), `${thread}?.modelSelection?.model??null`, "model 要取当前会话（或草稿）的模型");
      const project = new RegExp(`=${escRe(thread)}\\?\\.worktreePath\\?\\?([\\w$]+)\\?\\.workspaceRoot`).exec(chatSrc)?.[1];
      assert.equal(field("projectId"), `${thread}?.projectId??${project}?.id??null`, "projectId 要取会话的项目，没有时取当前项目");
      assert.equal(field("error"), /=[\w$]+===null&&([\w$]+)===[\w$]+\?\.lastError,/.exec(chatSrc)?.[1], "error 要是当前会话错误");
      // 后台补丁接回 Antigravity 额度。0.1.15 的后台模块是压缩过的，插进去的代码按 patch-server.cjs 里三张表的名字写：
      // Effect 函数要是这个模块从 Effect 导入的那个公开函数，局部变量要是 driver / provider 里真的那个
      // （名字错了语法照样通过，到 T3 后台启动或读额度时才报 ReferenceError，或者拿到别的值）
      const { serverPatch, AGY_MARKER, RESET_USAGE, PROVIDER_CALL, EFFECT, DRIVER_LOCALS, PROVIDER_LOCALS } = require("../lib/patch-server.cjs");
      const serverSrc = before.read(findOne(before, serverPatch.targetRegex, serverPatch.label)).toString("utf8");
      const serverImports = new Map([...serverSrc.matchAll(/import\{([^}]*)\}from"\.\/([\w.-]+)"/g)].flatMap(([, names, file]) => names.split(",").map((x) => { const [exp, alias = exp] = x.split(" as "); return [alias, { exp, file }]; })));
      const distSrc = (file) => before.read(`apps/server/dist/${file}`).toString("utf8");
      const exportLocals = (src) => new Map([...src.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((x) => { const [l, e = l] = x.split(" as "); return [e, l]; })));
      const PROVIDER_SCOPE_TAG = "Mc"; // provider 里 _=yield*Mc：Effect.scope
      for (const [name, alias] of Object.entries({ ...EFFECT, scope: PROVIDER_SCOPE_TAG })) {
        const imp = serverImports.get(alias);
        assert.match(imp?.file ?? "", /^Schema-[\w-]+\.mjs$/, `T3 后台模块的 ${alias} 不是从 Effect 导入的`);
        const src = distSrc(imp.file);
        // rolldown 给 Effect 模块造的命名空间对象：{ gen: () => 本地名, … }，键就是 Effect 的公开 API 名
        const ns = /var [\w$]+=\/\* @__PURE__ \*\/ [\w$]+\(\{([^}]*runPromise:\(\)=>[^}]*)\}\)/.exec(src);
        assert(ns, `${imp.file} 里找不到 Effect 的命名空间对象`);
        const member = new RegExp(`(?:^|,)${name}:\\(\\)=>([\\w$]+)(?:,|$)`).exec(ns[1])?.[1];
        assert.equal(exportLocals(src).get(imp.exp), member, `T3 后台模块的 ${alias} 不是 Effect.${name}`);
      }
      // provider：插在 resetUsage 后面的重读用 provider 自己的 settings / options / refreshUsage / resetUsage / scope；refreshUsage 读的是 driver 给的 probeUsage
      const providerAt = serverSrc.indexOf("(`makeAntigravityProvider`)(function*(e,t){");
      const provider = serverSrc.slice(providerAt, serverSrc.indexOf("`checkAntigravityProvider`", providerAt) + 120); // 到健康检查开头（停用时直接返回快照那句）
      assert(providerAt > 0 && provider.length > 0 && provider.length < 20000, "Antigravity provider 的范围变了");
      const P = PROVIDER_LOCALS;
      assert(provider.startsWith(`(\`makeAntigravityProvider\`)(function*(${P.settings},${P.options}){`), "provider 的参数变了");
      for (const decl of [`,${P.scope}=yield*${PROVIDER_SCOPE_TAG},`, `,${P.refreshUsage}=R(\`AntigravityProvider.refreshUsage\`)(function*(e=!1){`, `yield*run(m,yx(v,${P.options}.probeUsage)`, `${EFFECT.ignoreCause}({log:!0}),${EFFECT.forkIn}(${P.scope})`, RESET_USAGE, `,${P.resetUsage}=${EFFECT.gen}(function*(){`, `if(!${P.settings}.enabled)return yield*p`]) {
        assert(provider.includes(decl), `Antigravity provider 里没有 ${decl}`);
      }
      // driver：插进去的读取用到的局部变量按 0.1.14 可读版对照
      const driverAt = serverSrc.indexOf("(`AntigravityDriver.create`)(function*({instanceId:e,");
      const driver = serverSrc.slice(driverAt, serverSrc.indexOf(PROVIDER_CALL, driverAt));
      assert(driverAt > 0 && driver.length > 0 && driver.length < 30000, "Antigravity driver 的范围变了");
      const D = DRIVER_LOCALS;
      for (const decl of [
        `({instanceId:${D.instanceId},`,
        `${D.settings}={...o,enabled:i}`,
        `${D.auth}={authMethod:${D.settings}.authMethod,`,
        `,${D.processEnvironment}=yield*Tx(yield*Ex(r)),`, // 环境变量由 driver 收到的 environment 算
        `${D.profileDirectory}=E.profile,`,
        `=${D.path}.join(${D.profileDirectory},\`t3-runtime-modes.json\`)`,
        `yield*${D.fileSystem}.readFileString(ee)`,
        `${D.installation}.resolve(${D.settings}.binaryPath,${D.processEnvironment}).pipe(${EFFECT.option})`,
        `${D.usage}=yield*fN({profileDirectory:${D.profileDirectory},authMethod:${D.auth}.authMethod,environment:${D.processEnvironment},`,
        `.pipe(k(e=>e.enableProviderUpdateChecks),${EFFECT.orElseSucceed}(()=>!0))`,
      ]) {
        assert(driver.includes(decl), `Antigravity driver 里没有 ${decl}`);
      }
      assert(serverSrc.includes("fN=R(`makeAntigravityUsageProbe`)"), "usage 要是 makeAntigravityUsageProbe 的结果");
      assert(serverSrc.includes(`${PROVIDER_CALL.slice(0, -2)}`) && serverSrc.includes(`probeUsage:${D.usage}.probe,usageAccess:a,clearUsage:${D.usage}.clear,readAccountEmail:${D.usage}.accountEmail,`), "driver 交给 provider 的读取变了");
      // “还没登录”和 T3 自己的读取认的是同一个 token 文件，选文件的规则（unified 登录）、要删的 0.1.16 登录副本也和 AGY_DRIVER_PROBE 照抄的一样
      assert(serverSrc.includes("s=r.join(e.profileDirectory,`antigravity-acp`),c=`antigravity-oauth-token`,"), "T3 认 Antigravity 登录的 token 文件换了");
      assert(serverSrc.includes("l=`${c}-unified`,u=`${l}-session`,d=[``,`1`,`true`,`on`].includes((e.environment.AGY_UNIFIED_LOGIN??``).trim().toLowerCase()),f=F(function*(){return d&&(yield*t.exists(r.join(s,u)))?l:(yield*t.exists(r.join(s,c)))?c:void 0})"), "T3 选 Antigravity 登录文件的规则变了");
      assert(serverSrc.includes("h=t.remove(r.join(e.profileDirectory,`usage-home`,`.gemini`,`antigravity-cli`,c),{force:!0})"), "T3 清理的旧登录副本换了位置");
      assert(serverSrc.includes("return m=void 0,yield*G(`credentialChanged`)"), "T3 读完不再核对登录文件");
      // 没有扩展接手时照 T3 自己读：T3 的读取要留着
      const patchedServer = serverPatch.apply(serverSrc);
      assert(patchedServer.includes(AGY_MARKER) && patchedServer.includes("probeUsage:t3xUsageProbe,") && patchedServer.includes(`return yield*${D.usage}.probe;`), "额度补丁没有打上");
      assert(patchedServer.includes("fN=R(`makeAntigravityUsageProbe`)") && patchedServer.includes(`clearUsage:${D.usage}.clear,`), "T3 自己的读取不该被去掉");
      // 宿主运行时绑定的 React / jsx / 档位选项函数，要是这个模块顶层真有的名字（未声明的名字到启动时才报 ReferenceError）
      const bind = /\}\)\(\{React:([\w$]+),jsx:([\w$]+),choices:([\w$]+),agent:\{commands:([\w$]+),useCommand:([\w$]+),useThreads:([\w$]+),useProjects:([\w$]+)\},portal:([\w$]+)\.createPortal,ui:\{[^}]*\},banner:\{Attachment:_6\.Attachment,Item:PO\},panels:r1,panelThread:\$1,threadShell:og,icons:\{[^}]*\},limits:\{[^}]*\},usageProviders:t3xUsageProviders,atoms:\{registry:([\w$]+),server:([\w$]+),t3:\{([^}]*)\}\},version:"[\d.]+"\}/.exec(runtime());
      assert(bind, "找不到宿主运行时的 bind");
      const t3Atoms = Object.fromEntries(bind[11].split(",").map((kv) => kv.split(":")));
      for (const name of [...bind.slice(1, 11), ...Object.values(t3Atoms)]) {
        const n = name.replace(/\$/g, "\\$");
        const declared = new RegExp(`import\\{[^}]*(?:\\bas |[{,])${n}[,}]`).test(chatSrc + runtime()) || new RegExp(`(?:^|[;}\\n])var (?:[^;]*?,)?${n}=`).test(chatSrc);
        assert(declared, `宿主绑定的 ${name} 不是 ${chatPatch.label}顶层的名字`);
      }
      // React、jsx 也按用法认（名字都是模块顶层的，写反了上面照样通过）
      assert(chatSrc.includes(`(0,${bind[1]}.useState)(`) && chatSrc.includes(`(0,${bind[2]}.jsx)(`) && chatSrc.includes(`(0,${bind[2]}.jsxs)(`), "React / jsx 要是聊天模块自己用的那两个");
      // 名字存在还不够：档位选项函数要是 T3 档位列表组件自己调用的那个（0.1.18 是 let e=hc(i.descriptor)）
      const { EFFORT_FN } = require("../lib/patch.cjs");
      const effortAt = chatSrc.indexOf(EFFORT_FN);
      assert(effortAt >= 0, "找不到档位列表组件");
      const effortFn = chatSrc.slice(effortAt, chatSrc.indexOf("function ", effortAt + EFFORT_FN.length)); // 只看补丁包住的那个函数
      assert.equal(bind[3], /=([\w$]+)\(i\.descriptor\)/.exec(effortFn)?.[1], "choices 要是档位列表组件里取选项的那个函数");
      // agent.js 用的四个名字：要从预期的模块按预期的导出名导入，而且导出的东西是我们以为的那个
      const importsOf = new Map([...(chatSrc + runtime()).matchAll(/import\{([^}]*)\}from"\.\/([^"]+)"/g)].flatMap(([, names, file]) => names.split(",").map((s) => { const [exp, alias = exp] = s.split(" as "); return [alias, { exp, file }]; })));
      const exportBody = (file, exp, max = 2000) => {
        const mod = before.read(`apps/server/dist/client/assets/${file}`).toString("utf8");
        const local = new Map([...mod.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((s) => { const [l, e = l] = s.split(" as "); return [e, l]; }))).get(exp);
        const at = local ? mod.search(new RegExp(`function ${local.replace(/\$/g, "\\$")}\\(`)) : -1;
        // 只取这个函数本身：压缩后相邻函数紧挨着（比如 projectsAtom 的后面就是 visibleThreadShellsAtom 的），截固定长度会把邻居算进来
        const end = at < 0 ? -1 : mod.indexOf("}function ", at);
        return at < 0 ? "" : mod.slice(at, end < 0 ? at + 400 : Math.min(end + 1, at + max));
      };
      const [, , , , commands, useCommand, useThreads, useProjects] = bind;
      // 按完整的名字找：压缩后的短名字（比如 a）会是别的名字（oa）的后缀，includes 会认错
      const uses = (name, member) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\.${member.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(chatSrc);
      assert(uses(commands, "startTurn"), "commands 要是带 startTurn 的会话命令（输入框发送用的那个）");
      assert.match(importsOf.get(commands)?.file ?? "", /^PierreEntryIcon-/, "commands 要从 PierreEntryIcon 模块导入");
      assert.match(importsOf.get(useCommand)?.file ?? "", /^main-/, "useCommand 要从 main 模块导入");
      assert.match(exportBody(importsOf.get(useCommand).file, importsOf.get(useCommand).exp), /requiredScope/, "useCommand 要是带权限检查的命令 hook");
      assert.match(exportBody(importsOf.get(useThreads).file, importsOf.get(useThreads).exp), /visibleThreadShellsAtom/, "useThreads 要读 visibleThreadShellsAtom");
      assert.match(exportBody(importsOf.get(useProjects).file, importsOf.get(useProjects).exp), /projectsAtom/, "useProjects 要读 projectsAtom");
      // apiVersion 7：portal 要是 react-dom（T3 自己也拿它 createPortal），registry 要是 T3 交给 React 的那个全局 atom registry，
      // server 要是带 usageSummary（T3 用量页的数据）的各环境后台数据 atom
      const [, , , , , , , , portalNs, registry, serverAtoms] = bind;
      assert(chatSrc.includes(`(0,${portalNs}.createPortal)(`), "portal 要是 T3 自己用来 createPortal 的 react-dom");
      const regImport = importsOf.get(registry);
      assert.match(regImport?.file ?? "", /^ownerWindow-/, "registry 要从 ownerWindow 模块导入");
      const utilsSrc = before.read(`apps/server/dist/client/assets/${regImport.file}`).toString("utf8");
      const regLocal = new Map([...utilsSrc.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((x) => { const [l, e = l] = x.split(" as "); return [e, l]; }))).get(regImport.exp);
      assert(regLocal && utilsSrc.includes(`.Provider,{value:${regLocal}}`), "registry 要是交给 React 的那个 atom registry");
      // 0.1.15 的聊天模块只经 hook 用它；在它所在的模块里看（registry 是单字母名字，在聊天模块里搜会撞上局部变量）
      assert(utilsSrc.includes(`${regLocal}.subscribe(`) && utilsSrc.includes(`${regLocal}.get(`), "registry 要有 get / subscribe");
      assert.match(importsOf.get(serverAtoms)?.file ?? "", /^ownerWindow-/, "server 要从 ownerWindow 模块导入");
      assert(uses(serverAtoms, "configValueAtom("), "server 要是各环境的后台数据 atom（T3 自己用它读 configValueAtom）");
      // apiVersion 8：host.t3.atoms 的每一组，要从预期的模块导入，而且 T3 自己在这个模块里按文档写的用途用它
      assert.equal(t3Atoms.server, serverAtoms, "host.t3.atoms.server 要和 bind.atoms.server 是同一组");
      const T3_ATOM_ORIGINS = {
        threads: [/^PierreEntryIcon-/, "threadShellAtom("],
        threadStatus: [/^PierreEntryIcon-/, "statusAtom("],
        shells: [/^ownerWindow-/, "stateValueAtom("],
        environments: [/^ownerWindow-/, "presentationsAtom)"],
        catalog: [/^ownerWindow-/, "sessionGenerationAtom,"],
      };
      // threadState 是宿主自己补 import 的（这个模块没用它）：沿导出往回找到 T3 的会话详情 atom 工厂
      const stateImport = importsOf.get(t3Atoms.threadState);
      assert.match(stateImport?.file ?? "", /^PierreEntryIcon-/, "threadState 要从 PierreEntryIcon 模块导入");
      const entSrc = before.read(`apps/server/dist/client/assets/${stateImport.file}`).toString("utf8");
      const localOfExport = (src, exp) => new Map([...src.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((s) => { const [l, e = l] = s.split(" as "); return [e, l]; }))).get(exp);
      const esc = (s) => s.replace(/\$/g, "\\$");
      const stateLocal = localOfExport(entSrc, stateImport.exp);
      const coll = new RegExp(`[,;]${esc(stateLocal)}=([\\w$]+)\\.stateAtom[,;]`).exec(entSrc)?.[1];
      const factory = coll && new RegExp(`[,;]${esc(coll)}=([\\w$]+)\\(`).exec(entSrc)?.[1];
      const factoryImport = factory && [...entSrc.matchAll(/import\{([^}]*)\}from"\.\/([^"]+)"/g)].flatMap(([, names, file]) => names.split(",").map((s) => { const [exp, alias = exp] = s.split(" as "); return [alias, { exp, file }]; })).find(([alias]) => alias === factory)?.[1];
      assert(factoryImport, "找不到 threadState 的 atom 工厂");
      const rtSrc = before.read(`apps/server/dist/client/assets/${factoryImport.file}`).toString("utf8");
      const factoryAt = rtSrc.search(new RegExp(`function ${esc(localOfExport(rtSrc, factoryImport.exp))}\\(`));
      assert(factoryAt >= 0 && rtSrc.slice(factoryAt, factoryAt + 800).includes("environment-thread-state:"), "threadState 要是 T3 的会话详情 atom（environment-thread-state）");
      // 文档写的值形状：Result 里是 { status, data: Option<会话详情>, error }，详情的 messages 是 { role, text, … }
      assert(entSrc.includes("let{status:t,data:n,error:r}=e.value") && entSrc.includes(`${coll}.stateAtom(e,t)`), "会话详情 atom 的值形状变了");
      assert([...before.files.keys()].some((k) => /\/assets\/[\w.-]+\.js$/.test(k) && before.read(k).toString("utf8").includes("e.messages.findLast(e=>e.runId===t.id&&e.role===`assistant`)")), "会话详情里的 messages 形状变了");
      assert.deepEqual(Object.keys(t3Atoms).sort(), ["server", "threadState", ...Object.keys(T3_ATOM_ORIGINS)].sort(), "host.t3.atoms 的组和文档不一致");
      for (const [key, [file, use]] of Object.entries(T3_ATOM_ORIGINS)) {
        assert.match(importsOf.get(t3Atoms[key])?.file ?? "", file, `host.t3.atoms.${key} 要从 ${file} 模块导入`);
        assert(uses(t3Atoms[key], use), `host.t3.atoms.${key} 里没有 ${use.slice(0, -1)}`);
      }
      // 文档里写的环境信息形状（菜单栏会话按它标环境）：presentationsAtom 是 Map<环境 id, { entry: { target: { _tag, label } }, connection: { phase } }>
      const envSrc = before.read(`apps/server/dist/client/assets/${importsOf.get(t3Atoms.environments).file}`).toString("utf8");
      for (const want of [/presentationsAtom:[\w$]+\(/, /providersByEnvironmentAtom:[\w$]+\(/, /s=\{entry:r,connection:/, /e\.target\._tag===`PrimaryConnectionTarget`/]) assert(want.test(envSrc), `环境展示模块里没有 ${want}`);
      assert([...before.files.keys()].some((k) => /\/_chat\.usage-[\w-]+\.js$/.test(k) && /label:[\w$]+\.entry\.target\.label,(?:pinned:[^,]+,)?isConnected:[\w$]+/.test(before.read(k).toString("utf8"))), "T3 用量页不再按 entry.target.label 取环境名");
      // 0.1.17 起后台数据 atom 在 ownerWindow 里（0.1.15、0.1.16 在 diffRendering，0.1.14 在 runtime-*）
      const serverAtomsSrc = before.read(`apps/server/dist/client/assets/${importsOf.get(serverAtoms).file}`).toString("utf8");
      assert(/usageSummary:[\w$]+\([\w$]+,\{label:`environment-data:server:usage-summary`/.test(serverAtomsSrc), "后台数据 atom 里没有 usageSummary");
      assert(/usageModelFilterAtom:[\w$]+,/.test(serverAtomsSrc) && serverAtomsSrc.includes("environment-data:server:usage-model-filter:"), "后台数据 atom 里没有 usageModelFilterAtom（useUsage 要把 T3 设置里的模型过滤合进查询）");
      // 多环境用量合并（host/usage.js mergeUsageSummaries）是照 T3 用量页的规则写的：和安装包里 T3 自己的合并函数对一遍
      {
        const usageKey = [...before.files.keys()].find((k) => /\/_chat\.usage-[\w-]+\.js$/.test(k));
        const usagePage = before.read(usageKey).toString("utf8");
        // 用量页里 return X(n,6) 的 X（协议版本 6）；它在一个大模块里（0.1.14 是 issuePresentation），导入一律换成万能替身再执行，只拿这个纯函数
        const mergeAlias = /return ([\w$]+)\(n,6\)/.exec(usagePage)?.[1];
        const mergeImport = mergeAlias && new RegExp(`import\\{[^}]*\\b([\\w$]+) as ${mergeAlias.replace(/\$/g, "\\$")}\\b[^}]*\\}from"\\./([\\w.-]+\\.js)"`).exec(usagePage);
        assert(mergeImport, "T3 用量页不再用协议版本 6 的合并函数");
        const t3Merge = loadWithStubs(before.read(`apps/server/dist/client/assets/${mergeImport[2]}`).toString("utf8"))[mergeImport[1]];
        assert.equal(typeof t3Merge, "function", "T3 的用量合并函数没取到");
        const usageSrc = fs.readFileSync(path.join(__dirname, "..", "host", "usage.js"), "utf8");
        const { mergeUsageSummaries } = new Function("bind", "React", "L", "subscribeChat", "currentEnvironment", `${usageSrc}\nreturn { mergeUsageSummaries };`)({}, {}, (zh) => zh, null, null);
        const src = (host, path, sessions, status = "ok", physicalSourceId) => ({ fingerprint: { hostId: host, provider: "claude", resolvedHomePath: path, volumeId: "v", ...(physicalSourceId ? { physicalSourceId } : {}) }, status, distinctSessions: sessions });
        const bucket = (path, day, model, cost, out) => ({ day, provider: "claude", model, sourcePath: path, totals: { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: out, reasoningTokens: 0 }, costUsd: cost, cacheSavingsUsd: 0, records: 1, unpricedRecords: 0, sessions: 1 });
        const env = (id, readAt, sources, buckets, modelFilter) => ({ environmentId: id, label: id, summary: { contractVersion: 6, readAt, sinceDay: "a", untilDay: "b", modelFilter, sources, buckets } });
        const cases = {
          "同一份来源": [env("e1", "2026-11-27T10:00:00Z", [src("mac", "/u", 2)], [bucket("/u", "d1", "m1", 3, 10)]), env("e2", "2026-11-27T09:00:00Z", [src("mac", "/u", 2)], [bucket("/u", "d1", "m1", 3, 10)])],
          "两台机器": [env("e1", "2026-11-27T10:00:00Z", [src("mac", "/u", 2)], [bucket("/u", "d1", "m1", 3, 10)]), env("e2", "2026-11-27T09:00:00Z", [src("vps", "/r", 5)], [bucket("/r", "d1", "m2", 4, 7)])],
          "physicalSourceId 相同": [env("e1", "2026-11-27T10:00:00Z", [src("mac", "/u", 2, "ok", "p1")], [bucket("/u", "d1", "m1", 3, 10)]), env("e2", "2026-11-27T09:00:00Z", [src("wsl", "/mnt/u", 2, "ok", "p1")], [bucket("/mnt/u", "d1", "m1", 3, 10)])],
          "新的 partial 补桶": [env("e1", "2026-11-27T09:00:00Z", [src("mac", "/u", 2)], [bucket("/u", "d1", "m1", 3, 10)]), env("e2", "2026-11-27T10:00:00Z", [src("mac", "/u", 4, "partial")], [bucket("/u", "d1", "m1", 3, 10), bucket("/u", "d2", "m1", 5, 20)])],
          "ok 优先于 failed": [env("e1", "2026-11-27T10:00:00Z", [src("mac", "/u", 1, "failed")], [bucket("/u", "d1", "m1", 1, 1)]), env("e2", "2026-11-27T09:00:00Z", [src("mac", "/u", 3)], [bucket("/u", "d1", "m1", 6, 30)])],
          "协议版本对不上": [env("e1", "2026-11-27T10:00:00Z", [src("mac", "/u", 2)], [bucket("/u", "d1", "m1", 3, 10)]), { ...env("e2", "2026-11-27T09:00:00Z", [src("vps", "/r", 5)], [bucket("/r", "d1", "m2", 4, 7)]), summary: { ...env("e2", "x", [], []).summary, contractVersion: 3, sources: [src("vps", "/r", 5)], buckets: [bucket("/r", "d1", "m2", 4, 7)] } }],
        };
        for (const [name, envs] of Object.entries(cases)) {
          const t3 = t3Merge(envs, 6);
          const ours = mergeUsageSummaries(envs);
          const mine = { cost: ours.buckets.reduce((n, b) => n + b.costUsd, 0), tokens: ours.buckets.reduce((n, b) => n + b.totals.outputTokens, 0), sessions: ours.sources.reduce((n, x) => n + x.distinctSessions, 0) };
          assert.deepEqual(mine, { cost: t3.costUsd, tokens: t3.totalTokens, sessions: t3.sessions }, `多环境用量合并和 T3 用量页不一致：${name}`);
        }
      }
      const added = [...appearancePatch.apply("").matchAll(/import\{([^}]*)\}from"\.\/([^"]+)"/g)];
      for (const want of ["ownerWindow-", "command-", "sourceControlAppAccessToast-", "settingsLayout-"]) assert(added.some((m) => m[2].startsWith(want)), `appearancePatch 没有从 ${want}* 导入`);
      for (const [, names, file] of added) {
        const mod = before.read(`apps/server/dist/client/assets/${file}`).toString("utf8");
        const exported = new Set([...mod.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((s) => s.split(" as ").pop())));
        for (const n of names.split(",")) assert(exported.has(n.split(" as ")[0]), `${file} 没有导出 ${n}`);
        // 按组件自己的 data-slot 认：导出名在别的模块里也可能存在（比如 alert-dialog 也导出 n）
        const localOf = new Map([...mod.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((s) => { const [l, e = l] = s.split(" as "); return [e, l]; })));
        for (const n of names.split(",")) {
          const [exp, alias] = n.split(" as ");
          const want = ADDED_SLOTS[alias];
          if (!want) continue;
          const at = mod.indexOf(`"data-slot":\`${want}\``);
          const fn = at < 0 ? null : [...mod.slice(0, at).matchAll(/function ([\w$]+)\(/g)].at(-1)?.[1];
          assert.equal(fn, localOf.get(exp), `${file} 的 ${exp} 不是 data-slot=${want} 的组件`);
        }
      }
      // 作用域 hook 没有 data-slot：要是“Settings scope must be read inside SettingsScopeProvider”那个函数读的同一个（0.1.13 里导出名从 b 换成了 x，b 还在但成了别的组件）
      const [, scopeExp, scopeFile] = /import\{([\w$]+) as t3xUseScope\}from"\.\/([^"]+)"/.exec(appearancePatch.apply(""));
      const layoutSrc = before.read(`apps/server/dist/client/assets/${scopeFile}`).toString("utf8");
      const scopeReader = /let e=([\w$]+)\(\);if\(e===null\)throw Error\(`Settings scope must be read inside SettingsScopeProvider\.`\)/.exec(layoutSrc)?.[1];
      assert(scopeReader && exportBody(scopeFile, scopeExp).startsWith(`function ${scopeReader}(){return(0,`) && exportBody(scopeFile, scopeExp).includes(".useContext)("), `${scopeFile} 的 ${scopeExp} 不是设置作用域 hook`);
      // t3xUi 借来的别名也按组件本身认（同上：导出名可能还在、意思变了）。外观页从哪个文件导入的，就核对那个文件的导出。
      const appended = appearancePatch.apply("");
      const ui = Object.fromEntries(/const t3xUi=\{([^}]*)\}/.exec(appended)[1].split(",").map((s) => s.split(":")));
      ui.Page = /return\(0,\$\.jsx\)\(([\w$]+),\{children:\(0,\$\.jsx\)\(globalThis\.t3xHost/.exec(appended)[1];
      const appearanceImports = new Map([...appearance.matchAll(/import\{([^}]*)\}from"\.\/([^"]+)"/g)].flatMap(([, names, file]) => names.split(",").map((s) => { const [exp, alias = exp] = s.split(" as "); return [alias, { exp, file }]; })));
      const slot = (s) => (body) => body.includes(`"data-slot":\`${s}\``);
      for (const [key, is] of Object.entries({
        Page: (b) => b.includes("searchTargetFallbacks"),
        Section: (b) => b.includes("hideTitle:"),
        Row: (b) => b.includes("resetAction:"),
        Switch: slot("switch"),
        Button: slot("button"),
        Input: slot("input"),
        SelectTrigger: slot("select-trigger"),
        SelectValue: slot("select-value"),
        SelectPopup: slot("select-popup"),
        SelectItem: slot("select-item"),
        InputGroup: slot("input-group"),
        InputGroupAddon: slot("input-group-addon"),
        Alert: slot("alert"),
        AlertDescription: slot("alert-description"),
        Skeleton: slot("skeleton"),
        InputGroupInput: (b) => b.includes("unstyled:!0,"),
      })) {
        const imp = appearanceImports.get(ui[key]);
        assert(imp && is(exportBody(imp.file, imp.exp, 8000)), `外观页的 ${ui[key]}（${imp?.file} 的 ${imp?.exp}）不是 ${key}`);
      }
      // Select 没有自己的 data-slot：要和 SelectTrigger 从同一个模块导入，而且是包着 actionsRef 的那个根组件；
      // toast 管理器要是 showToast 用的那个（TOAST_MODULE 的导出），外观页报错也用它
      const selectImp = appearanceImports.get(ui.Select);
      assert(selectImp?.file === appearanceImports.get(ui.SelectTrigger)?.file && exportBody(selectImp.file, selectImp.exp).includes("actionsRef:"), "Select 不是 select 的根组件");
      const toastExp = /toastModule\.then\(\(m\) => m\.([\w$]+)\.add\(toast\)\)/.exec(coreSrc)[1];
      assert.deepEqual(appearanceImports.get(ui.toast), { exp: toastExp, file: toastName }, `toast 管理器不是 TOAST_MODULE 的导出 ${toastExp}`);
      assert(appearance.includes(`${ui.toast}.add(`), "外观页不再用 toast 管理器的 add");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // 锚点和名字对了还不够：额度来源的接法（扩展 / T3 自己读、来源变了马上重读）要用 T3 真的 provider 跑一遍。
  // 把官方 app 的后台模块解到临时目录，打上补丁、末尾导出测试要用的名字，在子进程里跑 tests/agy-provider.mjs。
  test("Antigravity 额度来源：扩展接手或照 T3 自己读、来源变了马上重读（用官方 app 里真的 provider 跑）", () => {
    const { serverPatch } = require("../lib/patch-server.cjs");
    const asar = readAsar(asarFile);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-agy-"));
    try {
      for (const key of asar.files.keys()) if (/^apps\/server\/dist\/[^/]+\.mjs$/.test(key)) fs.writeFileSync(path.join(dir, path.basename(key)), asar.read(key));
      const serverFile = path.join(dir, path.basename(findOne(asar, serverPatch.targetRegex, serverPatch.label)));
      const src = fs.readFileSync(serverFile, "utf8");
      // 0.1.15 压缩过：provider 按名字标签找；ProviderHost 是导出的类（类名保留着；0.1.16 在 runtimeLayer，0.1.17 单独成了 ProviderHost 模块），找这个模块导入它用的名字；
      // provider 自己用的空 Stream（streamSettings）当假宿主的 settings.subscribe。Effect 函数由 agy-provider.mjs 从 Effect 命名空间对象取
      const provider = /const ([\w$]+)=[\w$]+\(`makeAntigravityProvider`\)/.exec(src)[1];
      const host = [...src.matchAll(/import\{([^}]*)\}from"\.\/((?:runtimeLayer|ProviderHost)-[\w-]+\.mjs)"/g)].flatMap(([, names, file]) => {
        const exp = new Map([...fs.readFileSync(path.join(dir, file), "utf8").matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((x) => { const [l, e = l] = x.split(" as "); return [e, l]; })));
        return names.split(",").map((x) => x.split(" as ")).filter(([e]) => exp.get(e) === "ProviderHost").map(([e, l = e]) => l);
      })[0];
      const empty = /streamSettings:([\w$]+),/.exec(src.slice(src.indexOf("(`makeAntigravityProvider`)")))[1];
      assert(provider && host && empty, "找不到测试要用的 provider / ProviderHost / 空 Stream");
      fs.writeFileSync(serverFile, `${serverPatch.apply(src)}\nexport const t3xTest = { makeAntigravityProvider: ${provider}, ProviderHost: ${host}, empty: ${empty} };\n`);
      const schemaFile = path.join(dir, fs.readdirSync(dir).find((f) => /^Schema-[\w-]+\.mjs$/.test(f)));
      // Stream.runForEach（订阅 provider 发布的快照用）：Stream 模块没有命名空间对象，按实现认，
      // 0.1.14 可读版是 dual(2, (self, f) => runForEach$1(self.channel, (arr) => { let i = 0; return whileLoop$1({ while: () => i < arr.length, body: () => f(arr[i++]), … }) }))
      const streamFile = path.join(dir, fs.readdirSync(dir).find((f) => /^Stream-[\w-]+\.mjs$/.test(f)));
      const streamSrc = fs.readFileSync(streamFile, "utf8");
      const forEachLocals = [...streamSrc.matchAll(/([\w$]+)=\/\*#__PURE__\*\/ [\w$]+\(2,\(e,t\)=>[\w$]+\(e\.channel,e=>\{let n=0;return [\w$]+\(\{while:\(\)=>n<e\.length,body:\(\)=>t\(e\[n\+\+\]\),/g)].map((m) => m[1]);
      assert.equal(forEachLocals.length, 1, "Stream 模块里认不出唯一的 runForEach");
      const runForEach = [...streamSrc.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((x) => x.split(" as "))).find(([l]) => l === forEachLocals[0])?.[1];
      assert(runForEach, "runForEach 没有导出");
      const env = { ...process.env };
      delete env.T3X_SERVER_DIR;
      const r = require("node:child_process").spawnSync(process.execPath, ["--no-warnings", path.join(__dirname, "agy-provider.mjs"), serverFile, schemaFile, streamFile, runForEach], { encoding: "utf8", env, timeout: 120_000 });
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /^ok$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
} else {
  console.log(officialVersion ? `- 跳过补丁检查：${official} 是 ${officialVersion}，补丁针对 ${T3_VERSION}（可以把 ${T3_VERSION} 的 app 路径作为参数传进来）` : `- 跳过补丁检查：没有 ${asarFile}`);
}

test("作用域键、按作用域启用", () => {
  assert.equal(pure.t3xScopeKeys({ search: {} }), null);
  assert.deepEqual(pure.t3xScopeKeys({ search: { machine: "m1" } }), ["env:m1"]);
  const members = [{ environmentId: "m1", projectId: "p1" }, { environmentId: "m2", id: "p2" }, { environmentId: "m1", projectId: "p1" }];
  assert.deepEqual(pure.t3xScopeKeys({ search: { project: "k" }, scope: { members } }), ["proj:m1:p1", "proj:m2:p2"]);
  const scoped = { "env:m1": false, "proj:m1:p1": true };
  assert.equal(pure.t3xEnabledAt(true, scoped, { environmentId: "m1", projectId: "p1" }), true); // 项目优先
  assert.equal(pure.t3xEnabledAt(true, scoped, { environmentId: "m1", projectId: "p9" }), false); // 其次环境
  assert.equal(pure.t3xEnabledAt(true, scoped, { environmentId: "m2", projectId: "p2" }), true); // 最后全局
  assert.equal(pure.t3xEnabledAt(false, {}, null), false);
});

test("GitHub 仓库地址解析", () => {
  assert.deepEqual(pure.t3xParseGithub("https://github.com/a-b/c.d.git"), { owner: "a-b", repo: "c.d", ref: null, path: "" });
  assert.deepEqual(pure.t3xParseGithub("https://github.com/a/b/tree/v1.0/pkg/ext"), { owner: "a", repo: "b", ref: "v1.0", path: "pkg/ext" });
  for (const bad of ["http://github.com/a/b", "https://gitlab.com/a/b", "https://github.com/a/b/blob/main/x", "https://github.com/-a/b", "https://github.com/a", "not a url", "https://github.com/a/b/tree/%E0%A4%A"]) {
    assert.equal(pure.t3xParseGithub(bad), null, bad);
  }
  assert.equal(pure.t3xRawUrl({ owner: "a", repo: "b", path: "pkg" }, "f".repeat(40), "plugin.json"), `https://raw.githubusercontent.com/a/b/${"f".repeat(40)}/pkg/plugin.json`);
});

test("社区卡片：从仓库的 plugin.json 取各语言简介（模拟网络）", async () => {
  const src = ["pure.js", "install.js", "github.js"].map((f) => fs.readFileSync(path.join(__dirname, "..", "host", f), "utf8").split("// @node-only")[0]).join("\n");
  const urls = [];
  const resp = (status, body) => ({
    ok: status < 400, status, url: "", headers: new Headers(),
    body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body))); c.close(); } }),
  });
  const fetch = async (u) => {
    const url = String(u);
    urls.push(url);
    if (url.toLowerCase().includes("/ow/pets/")) return resp(200, { description: "桌宠", locales: { en: { description: "Desk pets", name: "x" }, zh: { description: "  " } }, entries: {} });
    if (url.includes("/ow/broken/")) return resp(200, "not json");
    return resp(404, {});
  };
  const ctx = vm.createContext({ fetch, Headers, ReadableStream, TextDecoder, TextEncoder, URL, Date, crypto, console });
  vm.runInContext(`${src}\nthis.repoMeta = repoMeta;`, ctx);
  const meta = await ctx.repoMeta({ owner: "Ow", repo: "pets" });
  assert.equal(urls[0], "https://raw.githubusercontent.com/Ow/pets/HEAD/plugin.json");
  assert.deepEqual(JSON.parse(JSON.stringify(meta)), { description: "桌宠", locales: { zh: {}, en: { description: "Desk pets" } } }, "只留简介，空白的不要");
  await ctx.repoMeta({ owner: "ow", repo: "PETS" });
  assert.equal(urls.length, 1, "同一个仓库只读一次");
  assert.equal(await ctx.repoMeta({ owner: "ow", repo: "broken" }), null);
  assert.equal(await ctx.repoMeta({ owner: "ow", repo: "missing" }), null);
});

test("GitHub 来源：ref 限制、仓库 ID、限流提示（模拟网络）", async () => {
  const src = ["pure.js", "install.js", "github.js"].map((f) => fs.readFileSync(path.join(__dirname, "..", "host", f), "utf8").split("// @node-only")[0]).join("\n");
  let repoId = 7;
  let fail = null;
  const resp = (status, body, headers = {}) => ({
    ok: status < 400, status, url: "", headers: new Headers(headers),
    body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body))); c.close(); } }),
  });
  const seen = [];
  const fetch = async (u, opt) => {
    const url = String(u);
    seen.push(url);
    if (fail) return resp(fail.status, {}, fail.headers);
    if (/\/repos\/ow\/re$/i.test(url)) return resp(200, { id: repoId, full_name: "Ow/Re" });
    if (url.endsWith("/releases/latest")) return resp(404, {});
    if (url.includes("/commits/")) return resp(200, opt.headers.Accept === "application/vnd.github.sha" ? `${"a".repeat(40)}\n` : "{}");
    if (url.endsWith("plugin.json")) return resp(200, { id: "demo", apiVersion: 1, name: "D", version: "1.0.0", entries: { web: "web.js" } });
    if (url.endsWith("web.js")) return resp(200, "1");
    throw new TypeError("offline");
  };
  const load = (serverBridge) => {
    const ctx = vm.createContext({ fetch, Headers, ReadableStream, TextDecoder, TextEncoder, URL, Date, crypto, console, serverBridge });
    vm.runInContext(`${src}\nthis.api = { resolveGithub, fetchGithubExtension, checkGithubUpdate, sourceKey };`, ctx);
    return ctx.api;
  };
  const api = load(null); // 浏览器里打开的 T3：没有主进程，走 API
  const t = { owner: "ow", repo: "re", ref: null, path: "" };
  const item = await api.fetchGithubExtension(t);
  assert.equal(item.source.repoId, 7);
  assert.equal(item.source.url, "https://github.com/Ow/Re"); // 用 GitHub 返回的规范名字
  for (const ref of ["deadbeef1", "refs/pull/5/head", "main~1"]) await assert.rejects(api.resolveGithub({ ...t, ref }), /不带 \//, ref);
  await assert.rejects(api.resolveGithub({ ...t, repoId: 8 }), /不是原来那个仓库/);
  assert.equal(await api.checkGithubUpdate(item.source), null);
  await assert.rejects(api.checkGithubUpdate({ ...item.source, repoId: undefined }), /没有记录仓库身份/);
  repoId = 8;
  const before = seen.length;
  await assert.rejects(api.checkGithubUpdate(item.source), /不是原来那个仓库/);
  assert.equal(seen.length - before, 1, "仓库 ID 不符：查完仓库信息就停");
  assert.equal(api.sourceKey({ kind: "zip", file: "a.zip" }), null);
  fail = { status: 403, headers: { "x-ratelimit-remaining": "15", "retry-after": "90" } };
  await assert.rejects(api.resolveGithub(t), /约 2 分钟后恢复/);
  fail = { status: 403, headers: { "x-ratelimit-remaining": "15" } };
  await assert.rejects(api.resolveGithub(t), /拒绝/);

  // 桌面版：仓库和提交交给主进程（github-main.cjs），API 一次都不调；仓库 ID、规范名字、提交号照样核对
  const calls = [];
  let reply = { repoId: 7, owner: "Ow", repo: "Re", ref: null, sha: "b".repeat(40) };
  const desk = load({ github: { resolve: async (...args) => (calls.push(args), typeof reply === "function" ? reply() : reply) } });
  fail = { status: 403, headers: { "x-ratelimit-remaining": "0" } }; // API 的次数用光了也不影响
  assert.deepEqual({ ...(await desk.resolveGithub({ ...t, repoId: 7 })) }, { sha: "b".repeat(40), ref: "默认分支", repoId: 7, owner: "Ow", repo: "Re" });
  await desk.resolveGithub({ ...t, ref: "v1.0.0" });
  assert.deepEqual(calls.map((c) => [...c]), [["ow", "re", null], ["ow", "re", "v1.0.0"]]);
  await assert.rejects(desk.resolveGithub({ ...t, repoId: 8 }), /不是原来那个仓库/);
  await assert.rejects(desk.resolveGithub({ ...t, ref: "main~1" }), /不带 \//);
  for (const bad of [{ ...reply, sha: "x" }, { ...reply, repoId: "7" }, { ...reply, owner: "a/b" }]) {
    reply = bad;
    await assert.rejects(desk.resolveGithub(t), /没有返回有效/, JSON.stringify(bad));
  }
  reply = () => Promise.reject(new Error("Error invoking remote method 't3x:github:resolve': Error: t3x: GitHub 上找不到这个仓库"));
  await assert.rejects(desk.resolveGithub(t), /^Error: GitHub 上找不到这个仓库$/, "去掉 IPC 前缀");
});

test("确认框是异步的：标题不被换行拆坏，确认期间扩展被换掉就作废", async () => {
  const { hostSource } = require("../lib/build.cjs");
  const ctx = vm.createContext({ bind: { React: { Component: class {} }, jsx: {}, choices: () => [] }, console, URL, TextDecoder, TextEncoder });
  vm.runInContext(`${hostSource()}\nthis.api = { records, updates, consent, remove, applyUpdate };`, ctx);
  const { records, updates, consent, remove, applyUpdate } = ctx.api;
  const seen = [];
  let during = () => {};
  ctx.showConfirm = async (message, options) => (seen.push([message, options]), during(), true);
  const rec = (version) => ({ manifest: { id: "demo", name: "D", version }, source: { kind: "zip", file: "a.zip" } });

  await consent({ ...rec("1.0.0"), manifest: { id: "x", name: "A\nB", version: "1.0.0" } });
  assert.equal(seen[0][0].split("\n")[0], "安装“A B” 1.0.0？"); // T3 取第一行带问号的当标题

  const old = rec("1.0.0");
  records.set("demo", old);
  during = () => records.set("demo", rec("1.1.0"));
  await assert.rejects(consent(rec("2.0.0")), /确认期间/);

  records.set("demo", old);
  await assert.rejects(remove(old.manifest), /确认期间/);
  assert.equal(seen.at(-1)[1].variant, "destructive");
  assert(records.has("demo"), "确认期间被换掉的扩展不能被删");

  const confirmed = { state: "available", item: rec("2.0.0"), rec: records.get("demo") };
  updates.set("demo", { ...confirmed }); // 确认期间又刷新过一次
  await assert.rejects(applyUpdate("demo", confirmed), /重新检查/);
});

test("host.dom：只认主输入框和它的模型选择器，不认 side chat", () => {
  const { hostSource } = require("../lib/build.cjs");
  class El {
    constructor(attrs, parent = null) {
      Object.assign(this, { attrs, parent });
    }
    closest(sel) {
      for (let e = this; e; e = e.parent) if (e.attrs.includes(sel)) return e;
      return null;
    }
  }
  const HOST = '[data-slot="composer-host"]';
  const PICKER = "[data-chat-provider-model-picker]";
  const sideHost = new El([HOST], new El(["[data-side-chat-pane]"]));
  const mainHost = new El([HOST]);
  const mainPicker = new El([PICKER], mainHost);
  const document = { querySelectorAll: (sel) => (sel === HOST ? [sideHost, mainHost] : []) };
  const ctx = vm.createContext({ bind: { React: { Component: class {} }, jsx: {}, choices: () => [] }, Element: El, document, console, URL, TextDecoder, TextEncoder });
  vm.runInContext(`${hostSource()}\nthis.api = { dom };`, ctx);
  const { dom } = ctx.api;
  assert.equal(dom.composer(), mainHost);
  assert.equal(dom.modelPicker(new El(["span"], mainPicker)), mainPicker);
  assert.equal(dom.modelPicker(new El([PICKER], sideHost)), null, "side chat 里的模型选择器不算");
  assert.equal(dom.modelPicker(new El([PICKER])), null, "不在输入框里的不算");
  assert.equal(dom.modelPicker(null), null);
  document.querySelectorAll = () => [sideHost];
  assert.equal(dom.composer(), null);
});

// 用系统的 zip 命令做测试包：Windows 上没有，有的 Linux 也没装
const hasZip = process.platform !== "win32" && require("node:child_process").spawnSync("zip", ["-v"], { stdio: "ignore" }).status === 0;
if (!hasZip) console.log("- 跳过 zip 解包测试：没有 zip 命令");
if (hasZip) test("zip 解包：存储和 deflate、外壳目录、大小上限", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-zip-"));
  try {
    const ext = path.join(dir, "my-ext");
    fs.mkdirSync(ext);
    fs.writeFileSync(path.join(ext, "plugin.json"), '{"id":"demo"}');
    fs.writeFileSync(path.join(ext, "web.js"), "x".repeat(5000)); // 能压缩，走 deflate
    const zip = (name, args) => {
      const r = require("node:child_process").spawnSync("zip", ["-q", "-r", ...args, path.join(dir, name), "my-ext"], { cwd: dir });
      assert.equal(r.status, 0, String(r.stderr));
      return new Uint8Array(fs.readFileSync(path.join(dir, name)));
    };
    for (const [name, args] of [["deflate.zip", []], ["store.zip", ["-0"]]]) {
      const files = await pure.t3xUnzip(zip(name, args));
      assert.deepEqual([...files.keys()].sort(), ["plugin.json", "web.js"], name); // 去掉了外壳目录 my-ext/
      assert.equal(new TextDecoder().decode(files.get("plugin.json")), '{"id":"demo"}');
      assert.equal(files.get("web.js").length, 5000);
    }
    await assert.rejects(pure.t3xUnzip(zip("big.zip", []), { maxFile: 1000 }), /上限/);
    await assert.rejects(pure.t3xUnzip(new Uint8Array(100)), /目录区/);
    const broken = zip("broken.zip", ["-0"]);
    const at = Buffer.from(broken).indexOf("xxxxxxxx");
    broken[at] = 0x79; // 存储模式里改一个字节：仍能解出，但校验和不符
    await assert.rejects(pure.t3xUnzip(broken), /校验和/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

require("./server-tests.cjs")(test);
require("./agent-tests.cjs")(test);
require("./update-tests.cjs")(test);
require("./update-diff-tests.cjs")(test);
require("./tray-tests.cjs")(test);
require("./popover-tests.cjs")(test);
require("./tray-platform-tests.cjs")(test);
require("./internals-tests.cjs")(test);
require("./win-tests.cjs")(test);
require("./linux-tests.cjs")(test);
require("./github-tests.cjs")(test);
require("./ui-tests.cjs")(test, officialVersion === T3_VERSION ? (file) => readAsar(asarFile).read(file).toString("utf8") : null);
require("./limits-tests.cjs")(test, officialVersion === T3_VERSION ? (file) => readAsar(asarFile).read(file).toString("utf8") : null, loadWithStubs);
require("./remote-update-tests.cjs")(test, officialVersion === T3_VERSION ? readAsar(asarFile).read("apps/desktop/dist-electron/main.cjs").toString("utf8") : null);

// 某个测试的 Promise 永远不结束时事件循环会排空，进程照样以 0 退出：没跑完就算失败
process.on("exit", (code) => {
  if (code === 0 && passed < queue.length) {
    console.error(`\n没跑完，卡在：${queue[passed][0]}（${passed}/${queue.length}）`);
    process.exitCode = 1;
  }
});

(async () => {
  for (const [name, fn] of queue) {
    await fn();
    passed += 1;
    console.log(`✓ ${name}`);
  }
  console.log(`\n全部通过（${passed} 项）`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
