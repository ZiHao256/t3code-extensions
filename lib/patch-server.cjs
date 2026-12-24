"use strict";
// 后台扩展（apiVersion 4）的三处补丁，针对 T3 Code 0.1.17：
//   preload：给主窗口一个只能领一次的入口 t3xServerBridge，窗口里的宿主先领走（background.js）；apiVersion 5 起也用它读扩展的输出目录，6 起转发 host.server.call，7 起转发 host.tray 和 host.agent.replies，8 起转发 host.system.copy。
//   主进程：收下启用的后台脚本写到 <T3 数据目录>/t3x-server，并用 T3X_SERVER_DIR 告诉后台（server-main.cjs）。
//         另有宿主自己的更新（update-main.cjs，官方包的差量下载在 update-diff.cjs）：接管 T3 的更新通道，走 T3 自己的更新按钮；preload 的 update.result 读上次更新的结果；
//         别的机器发起的更新（T3 的“更新 N 台机器”）也接到这个更新器上（见下面 REMOTE_UPDATES，主进程里唯一改原文的两处）。
//         apiVersion 7 起还有菜单栏图标和会话最新回复（tray-main.cjs），preload 的 tray.*、replies 转发过去；9 起菜单栏也支持 Windows（tray-platform.cjs）。
//         从 GitHub 装扩展时找仓库和提交（github-main.cjs，不占 GitHub API 的访问次数），preload 的 github.resolve 转发过去。
//   T3 后台：加载后台扩展（server.mjs）；有扩展接手 Antigravity 的额度时交给它读，没有就照 T3 自己读（见下面 serverPatch）。
const fs = require("node:fs");
const path = require("node:path");
const { replaceOnce, stripMap } = require("./patch.cjs");

const HOST = path.join(__dirname, "..", "host");
const { version: HOST_VERSION } = require("../package.json");
const nodeOnly = (text) => text.split("// @node-only")[0];

const PRELOAD_MARKER = "/* T3X_SERVER_BRIDGE_V1 */";
const PRELOAD_CODE = `${PRELOAD_MARKER}
;(() => {
  const { contextBridge, ipcRenderer } = require("electron");
  let claimed = false; // 窗口里的 t3x 宿主模块加载时先领走，之后再领（界面扩展）拿到 null
  // window.open 开的子窗（菜单栏小窗是 about:blank）也会跑 preload：那里的入口没人先领，界面扩展能拿到，所以不给
  if (window.opener !== null || location.protocol === "about:") return;
  contextBridge.exposeInMainWorld("t3xServerBridge", {
    claim() {
      if (claimed) return null;
      claimed = true;
      return {
        sync: (payload) => ipcRenderer.invoke("t3x:server:sync", payload),
        status: () => ipcRenderer.invoke("t3x:server:status"),
        outDir: (id) => ipcRenderer.invoke("t3x:out:dir", id),
        outRead: (id, rel) => ipcRenderer.invoke("t3x:out:read", id, rel),
        call: (id, name, data) => ipcRenderer.invoke("t3x:server:call", id, name, data),
        replies: (threads) => ipcRenderer.invoke("t3x:agent:replies", threads),
        clipboard: { write: (text) => ipcRenderer.invoke("t3x:clipboard:write", text) },
        tray: {
          platform: process.platform,
          env: () => ipcRenderer.invoke("t3x:tray:env"),
          onEnv: (fn) => void ipcRenderer.on("t3x:tray:env", (_event, env) => fn(env)),
          set: (id, spec) => ipcRenderer.invoke("t3x:tray:set", id, spec),
          clear: (id) => ipcRenderer.invoke("t3x:tray:clear", id),
          onSelect: (fn) => void ipcRenderer.on("t3x:tray:select", (_event, id, item) => fn(id, item)),
          resize: (id, size) => ipcRenderer.invoke("t3x:tray:resize", id, size),
          popover: (id, open, opts) => ipcRenderer.invoke("t3x:tray:popover", id, open, opts),
          onPopover: (fn) => void ipcRenderer.on("t3x:tray:popover", (_event, id, open) => fn(id, open)),
          onReopen: (fn) => void ipcRenderer.on("t3x:tray:reopen", (_event, id, token, size) => fn(id, token, size)),
        },
        update: { result: () => ipcRenderer.invoke("t3x:update:result") },
        github: { resolve: (owner, repo, ref) => ipcRenderer.invoke("t3x:github:resolve", owner, repo, ref) },
      };
    },
  });
})();
`;

const preloadPatch = {
  id: "server-preload",
  label: "Electron preload",
  targetRegex: /^apps\/desktop\/dist-electron\/preload\.cjs$/,
  originalHash: "fe42c50e02d48fe7f0da3658d738786965fd6174ea1e915b05fa05c1e9c50b32",
  marker: PRELOAD_MARKER,
  module: "commonjs",
  apply: (text) => `${stripMap(text)}\n${PRELOAD_CODE}`,
};

// 别的机器发起的桌面版更新（T3 的“更新 N 台机器”）：T3 关着自动更新时不报这台能远程更新（批量更新里被跳过），远程流程也只会回“已关闭”。
// 前两处改成问宿主的更新器（update-main.cjs 的 remoteReady / remote，见那里的 remoteUpdates）：只被宿主关掉自动更新时才放开，管理员关掉的、指定了更新源的照 T3 的；
// 第三处在每个请求开头把要的 T3 版本交给它（普通的批量更新不带 channel，T3 只在换通道时才调 setChannel 带上版本）。
// main.cjs 没压缩，按原文找：[原文, 换成, 说明]
const REMOTE_UPDATES = [
  [
    "yield* set$1(desktopState.canInstallUpdates, !manualInstall && isNone(disabledReason));",
    "yield* set$1(desktopState.canInstallUpdates, t3xUpdateMain.remoteReady(isNone(disabledReason) ? null : disabledReason.value, policy.feedUrl) || !manualInstall && isNone(disabledReason));",
    "能否远程更新",
  ],
  [
    "const listen = gen(function* () {\n\tconst updates = yield* DesktopUpdates;\n\tconst backends = yield* DesktopBackendPool;",
    "const listen = gen(function* () {\n\tconst updates = t3xUpdateMain.remote(yield* DesktopUpdates);\n\tconst backends = yield* DesktopBackendPool;",
    "远程更新流程",
  ],
  [
    "\t\tyield* set$1(activeRequestIdRef, some(request.requestId));\n",
    "\t\tyield* set$1(activeRequestIdRef, some(request.requestId));\n\t\tupdates.t3xTarget?.(request.targetVersion);\n",
    "这次要的版本",
  ],
];
// 远程更新的适配层用的 Effect 函数：{ 适配层里的名字: [effect 的模块, main.cjs 里的名字] }。同名的导出打包时会加 $数字，
// 测试按 main.cjs 里各模块的导出表逐个核对；名字不在时 t3xMainEffect 里是 undefined，宿主就不接远程更新（照 T3 的跳过），不会让 app 起不来。
const MAIN_EFFECT = { sync: ["Effect", "sync"], promise: ["Effect", "promise"], tryPromise: ["Effect", "tryPromise"], fromNullishOr: ["Option", "fromNullishOr"], callback: ["Stream", "callback"], offerUnsafe: ["Queue", "offerUnsafe"] };
const MAIN_EFFECT_CODE = `const t3xMainEffect = { ${Object.entries(MAIN_EFFECT)
  .map(([key, [, name]]) => `${key}: typeof ${name} === "function" ? ${name} : undefined`)
  .join(", ")} };`;

const mainServerPatch = {
  id: "server-main",
  label: "Electron 主进程",
  targetRegex: /^apps\/desktop\/dist-electron\/main\.cjs$/,
  originalHash: "55343340f90dc61590616bad844b07fa1a628fae6a747b49f6b169831fc23185",
  marker: "/* T3X_SERVER_MAIN_V1 */",
  module: "commonjs",
  // t3xHostVersion：update-main.cjs 报给 T3 更新按钮的“当前版本”；t3xMainEffect：远程更新的适配层用
  apply: (text) => {
    const out = REMOTE_UPDATES.reduce((t, [anchor, replacement, label]) => replaceOnce(t, anchor, replacement, label), stripMap(text));
    const files = ["server-main.cjs", "update-diff.cjs", "update-main.cjs", "tray-platform.cjs", "tray-main.cjs", "github-main.cjs"];
    return [out, `const t3xHostVersion = ${JSON.stringify(HOST_VERSION)};`, MAIN_EFFECT_CODE, ...files.map((f) => nodeOnly(fs.readFileSync(path.join(HOST, f), "utf8")))].join("\n");
  },
};

// Antigravity 的额度：T3 自己读（官方 CLI 的 `agy usage --json`，driver 把 usage.probe / usage.clear 交给 provider 的 probeUsage / clearUsage）。
// 这里不改 T3 的读取、发布流程，只在 driver 里包一层 probeUsage：有后台扩展登记了 Antigravity 的额度来源（t3x.usage.registerSource）时交给扩展读，
// 没有就照 T3 自己读。扩展（比如 agy-usage 的“由谁读取”开关）不登记来源，就是交回 T3。
// 后台扩展启用、停用、升级、换读取方式时（server.mjs 的 whenSourcesChange），provider 作废正在读的、马上按现在的来源重读。
// 0.1.15 起用户没允许 T3 读额度（usageAccess）时 T3 不调 probeUsage，扩展登记的读取也就不会被调用。
// 额度用完挡哪些模型由 T3 自己按窗口 id 的额度池和模型家族判断，这里不写 modelIds。
//
// 0.1.15 起后台模块是压缩过的，插进去的代码按下面三张表里的压缩名字写（0.1.17 的名字；测试按表逐个核对，driver 那段也按表喂假的值单独跑）：
//   EFFECT：模块从 Effect 导入的函数（测试拿 Effect 命名空间对象 { gen: () => …, … } 核对是不是那个公开函数）。
//   DRIVER_LOCALS / PROVIDER_LOCALS：driver（AntigravityDriver.create）、provider（makeAntigravityProvider）里的局部变量，和 0.1.14 可读版对照得出。
const EFFECT = { gen: "M", promise: "kl", option: "tu", orElseSucceed: "W", ignoreCause: "mu", forkIn: "vc" };
const DRIVER_LOCALS = { instanceId: "e", settings: "C", auth: "w", processEnvironment: "E", profileDirectory: "ee", fileSystem: "u", path: "f", installation: "_", usage: "Te" };
const PROVIDER_LOCALS = { settings: "e", options: "t", refreshUsage: "w", resetUsage: "T", scope: "y" };
// 改了行为要跑 tests/agy-provider.mjs（verify.cjs 里“Antigravity 额度来源”那一项，用官方 app 里真的 provider 跑）。
const AGY_MARKER = "/* T3X_AGY_USAGE_V3 */";

// driver：没有扩展接手、不是 Google 登录、没有登录文件（token 文件）时照 T3 的读法：不是 Google 登录、没有登录文件时 T3 直接给出原因、不跑 CLI；
// 0.1.17 的 T3 有登录文件时把它复制到临时目录、在那里跑 CLI（不读钥匙串），读完核对登录文件没换过（换了丢掉结果重读一次）。
// 交给扩展时照 T3 0.1.17 的规则选登录文件：AGY_UNIFIED_LOGIN 没设、为空或 1/true/on 且有 -unified-session 时 T3 用 -unified 那份，
// 扩展只认 antigravity-oauth-token，这种实例交给 T3 读；其余有 antigravity-oauth-token 的交给扩展。
// 也照 T3 每次读之前删掉 0.1.16 留在 usage-home 里的登录副本，读完核对登录文件：变了（换了账号，或者扩展跑的 CLI 刷新了 token）重读一次，
// 第二次又变了就用第二次的结果。读的时候来源换了（readUsage 返回 null）：按现在的来源再读。插在 driver 的 let 声明链里（压缩代码没有单独的语句可插）。
const AGY_DRIVER_PROBE = `t3xUsageRead=(t3xRetried)=>M(function*(){
const t3x=globalThis.__t3xServer;
if(!t3x||!(yield*kl(()=>t3x.hasSource("antigravity"))))return yield*Te.probe;
const t3xAcp=f.join(ee,"antigravity-acp"),t3xToken=f.join(t3xAcp,"antigravity-oauth-token");
const t3xUnified=["","1","true","on"].includes(String(E.AGY_UNIFIED_LOGIN??"").trim().toLowerCase())&&(yield*u.exists(f.join(t3xAcp,"antigravity-oauth-token-unified-session")).pipe(W(()=>!1)));
const t3xBefore=String(w.authMethod).startsWith("oauth-")&&!t3xUnified?(yield*u.readFileString(t3xToken).pipe(W(()=>void 0))):void 0;
if(t3xBefore===void 0)return yield*Te.probe;
yield*u.remove(f.join(ee,"usage-home",".gemini","antigravity-cli","antigravity-oauth-token"),{force:!0}).pipe(W(()=>void 0));
const t3xInstallation=yield*_.resolve(C.binaryPath,E).pipe(tu);
const t3xResult=yield*kl(()=>t3x.readUsage("antigravity",{instanceId:e,profileDirectory:ee,authMethod:w.authMethod,executablePath:t3xInstallation._tag==="Some"?t3xInstallation.value.executablePath:void 0,environment:{...E}}));
if(t3xResult==null)return yield*t3xUsageRead(t3xRetried);
if(!t3xRetried&&(yield*u.readFileString(t3xToken).pipe(W(()=>void 0)))!==t3xBefore)return yield*t3xUsageRead(!0);
return t3xResult}),t3xUsageProbe=t3xUsageRead(!1),`;

// resetUsage 之后：后台扩展有变化时作废正在读的（resetUsage 会打断它），马上重读，不等 T3 的读取间隔。停用的实例不读。
// 同样插在 provider 的 let 声明链里，值没人用。
const AGY_PROVIDER_SOURCES = `,t3xSourcesFiber=${AGY_MARKER}t.probeUsage&&globalThis.__t3xServer?.whenSourcesChange?yield*M(function*(){
const t3xSources=globalThis.__t3xServer;
let t3xVersion=t3xSources.sourcesVersion();
for(;;){
yield*kl((t3xSignal)=>t3xSources.whenSourcesChange(t3xVersion,t3xSignal));
t3xVersion=t3xSources.sourcesVersion();
if(!e.enabled)continue;
yield*T;
yield*w()}}).pipe(mu({log:!0}),vc(y)):void 0`;

const SERVER_MARKER = "/* T3X_SERVER_HOST_V1 */";
function serverHostSource() {
  const src = fs.readFileSync(path.join(HOST, "server.mjs"), "utf8");
  return replaceOnce(src, "export function t3xCreateServerHost", "function t3xCreateServerHost", "后台宿主入口");
}

const RESET_USAGE = "T=M(function*(){S=void 0,yield*clear(g),t.clearUsage&&(yield*t.clearUsage)})";
const PROVIDER_CALL = "Ee=yield*FN(C,{";
const SERVER_EXPORT = "export{I_e as runServer};";
const serverPatch = {
  id: "server-host",
  label: "T3 后台主模块",
  targetRegex: /^apps\/server\/dist\/server-[\w-]{8}\.mjs$/,
  originalHash: "2a9f26678f9ab7c8c04e2b02843022fb12c2546bdde3a86a186961a96012ce97",
  marker: SERVER_MARKER,
  apply(text) {
    // provider（makeAntigravityProvider）
    let out = replaceOnce(text, RESET_USAGE, `${RESET_USAGE}${AGY_PROVIDER_SOURCES}`, "Antigravity 额度重读");
    // driver（AntigravityDriver.create）
    out = replaceOnce(out, PROVIDER_CALL, `${AGY_DRIVER_PROBE}${PROVIDER_CALL}`, "Antigravity driver");
    out = replaceOnce(out, "probeUsage:Te.probe,", "probeUsage:t3xUsageProbe,", "Antigravity 额度读取");
    out = replaceOnce(
      out,
      SERVER_EXPORT,
      `${serverHostSource()}\nglobalThis.__t3xServer ??= process.env.T3X_SERVER_DIR ? t3xCreateServerHost({ dir: process.env.T3X_SERVER_DIR }) : void 0;\nglobalThis.__t3xServer?.start();\n${SERVER_EXPORT}`,
      "后台模块导出",
    );
    return stripMap(out);
  },
};

module.exports = { preloadPatch, mainServerPatch, serverPatch, PRELOAD_CODE, AGY_MARKER, AGY_DRIVER_PROBE, AGY_PROVIDER_SOURCES, RESET_USAGE, PROVIDER_CALL, EFFECT, DRIVER_LOCALS, PROVIDER_LOCALS, REMOTE_UPDATES, MAIN_EFFECT };
