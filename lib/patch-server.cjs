"use strict";
// 后台扩展（apiVersion 4）的三处补丁，针对 T3 Code 0.1.14：
//   preload：给主窗口一个只能领一次的入口 t3xServerBridge，窗口里的宿主先领走（background.js）；apiVersion 5 起也用它读扩展的输出目录，6 起转发 host.server.call，7 起转发 host.tray 和 host.agent.replies，8 起转发 host.system.copy。
//   主进程：收下启用的后台脚本写到 <T3 数据目录>/t3x-server，并用 T3X_SERVER_DIR 告诉后台（server-main.cjs）。
//         另有宿主自己的更新（update-main.cjs，官方包的差量下载在 update-diff.cjs）：接管 T3 的更新通道，走 T3 自己的更新按钮；preload 的 update.result 读上次更新的结果。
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
  originalHash: "c69145fae620c4cc74b15081ce7c0bc7e1c4bcfdb70b316e330c826c824d37b4",
  marker: PRELOAD_MARKER,
  module: "commonjs",
  apply: (text) => `${stripMap(text)}\n${PRELOAD_CODE}`,
};

const mainServerPatch = {
  id: "server-main",
  label: "Electron 主进程",
  targetRegex: /^apps\/desktop\/dist-electron\/main\.cjs$/,
  originalHash: "f38432c46b1a08f36d3f9a1002f5a777dadc88c89c018585181679ea0229b1a7",
  marker: "/* T3X_SERVER_MAIN_V1 */",
  module: "commonjs",
  // t3xHostVersion：update-main.cjs 报给 T3 更新按钮的“当前版本”
  apply: (text) =>
    [stripMap(text), `const t3xHostVersion = ${JSON.stringify(HOST_VERSION)};`, ...["server-main.cjs", "update-diff.cjs", "update-main.cjs", "tray-platform.cjs", "tray-main.cjs", "github-main.cjs"].map((f) => nodeOnly(fs.readFileSync(path.join(HOST, f), "utf8")))].join("\n"),
};

// Antigravity 的额度：0.1.14 的 T3 又自己读了（官方 CLI 的 `agy usage --json`，driver 把 usage.probe / usage.clear 交给 provider 的 probeUsage / clearUsage）。
// 这里不改 T3 的读取、发布流程，只在 driver 里包一层 probeUsage：有后台扩展登记了 Antigravity 的额度来源（t3x.usage.registerSource）时交给扩展读，
// 没有就照 T3 自己读。扩展（比如 agy-usage 的“由谁读取”开关）不登记来源，就是交回 T3。
// 后台扩展启用、停用、升级、换读取方式时（server.mjs 的 whenSourcesChange），provider 作废正在读的、马上按现在的来源重读。
// 额度用完挡哪些模型由 T3 自己按窗口 id 的额度池和模型家族判断（0.1.14 把 0.1.13 删掉的这条规则加回来了），这里不再写 modelIds。
// 下面用到的 gen / promise / option / suspend / orElseSucceed / ignoreCause / forkIn 都是这个模块从 Effect 导入的名字（测试会核对），
// installation、settings、processEnvironment、instanceId、profileDirectory、auth、fileSystem、path、usage 是 Antigravity driver 里的局部变量，
// resetUsage、refreshUsage、scope$10 是 provider 里的；改了行为要跑 tests/agy-provider.mjs（verify.cjs 里“Antigravity 额度来源”那一项，用官方 app 里真的 provider 跑）。
const AGY_MARKER = "/* T3X_AGY_USAGE_V2 */";

// driver：没有扩展接手、不是 Google 登录、还没登录（T3 自己的读取按这个 token 文件认）时照 T3 的读法，后两种 T3 直接给出原因、不跑 CLI。
// 读的时候来源换了（readUsage 返回 null）：按现在的来源再读一次。
const AGY_DRIVER_PROBE = `const t3xUsageProbe = gen(function* () {
\t\t\tconst t3x = globalThis.__t3xServer;
\t\t\tif (!t3x || !(yield* promise(() => t3x.hasSource("antigravity")))) return yield* usage.probe;
\t\t\tconst t3xSignedIn = String(auth.authMethod).startsWith("oauth-") && (yield* fileSystem.exists(path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token")).pipe(orElseSucceed(() => false)));
\t\t\tif (!t3xSignedIn) return yield* usage.probe;
\t\t\tconst t3xInstallation = yield* installation.resolve(settings.binaryPath, processEnvironment).pipe(option);
\t\t\tconst t3xResult = yield* promise(() => t3x.readUsage("antigravity", {
\t\t\t\tinstanceId,
\t\t\t\tprofileDirectory,
\t\t\t\tauthMethod: auth.authMethod,
\t\t\t\texecutablePath: t3xInstallation._tag === "Some" ? t3xInstallation.value.executablePath : void 0,
\t\t\t\tenvironment: { ...processEnvironment }
\t\t\t}));
\t\t\treturn t3xResult ?? (yield* suspend(() => t3xUsageProbe));
\t\t});`;

// resetUsage 之后：后台扩展有变化时作废正在读的（resetUsage 会打断它），马上重读，不等 T3 的读取间隔。停用的实例不读。
const AGY_PROVIDER_SOURCES = `${AGY_MARKER}
\tconst t3xSources = globalThis.__t3xServer;
\tif (options.probeUsage && t3xSources?.whenSourcesChange) yield* gen(function* () {
\t\tlet version = t3xSources.sourcesVersion();
\t\tfor (;;) {
\t\t\tyield* promise((signal) => t3xSources.whenSourcesChange(version, signal));
\t\t\tversion = t3xSources.sourcesVersion();
\t\t\tif (!settings.enabled) continue;
\t\t\tyield* resetUsage;
\t\t\tyield* refreshUsage();
\t\t}
\t}).pipe(ignoreCause({ log: true }), forkIn(scope$10));
`;

const SERVER_MARKER = "/* T3X_SERVER_HOST_V1 */";
function serverHostSource() {
  const src = fs.readFileSync(path.join(HOST, "server.mjs"), "utf8");
  return replaceOnce(src, "export function t3xCreateServerHost", "function t3xCreateServerHost", "后台宿主入口");
}

const RESET_USAGE = "\tconst resetUsage = gen(function* () {\n\t\tlastUsageReadAt = void 0;\n\t\tyield* clear(usageRead);\n\t\tif (options.clearUsage) yield* options.clearUsage;\n\t});\n";
const serverPatch = {
  id: "server-host",
  label: "T3 后台主模块",
  targetRegex: /^apps\/server\/dist\/server-[\w-]{8}\.mjs$/,
  originalHash: "02902cdcb971dcafc01bba4e6a5586cd612a33fe164a5c7cc8bc674be26f3e77",
  marker: SERVER_MARKER,
  apply(text) {
    // provider（makeAntigravityProvider）
    let out = replaceOnce(text, RESET_USAGE, `${RESET_USAGE}${AGY_PROVIDER_SOURCES}`, "Antigravity 额度重读");
    // driver（AntigravityDriver.create）
    const create = "\t\tconst provider = yield* makeAntigravityProvider(settings, {";
    out = replaceOnce(out, create, `\t\t${AGY_DRIVER_PROBE}\n${create}`, "Antigravity driver");
    out = replaceOnce(out, "\t\t\tprobeUsage: usage.probe,\n", "\t\t\tprobeUsage: t3xUsageProbe,\n", "Antigravity 额度读取");
    out = replaceOnce(
      out,
      "export { runServer };",
      `${serverHostSource()}\nglobalThis.__t3xServer ??= process.env.T3X_SERVER_DIR ? t3xCreateServerHost({ dir: process.env.T3X_SERVER_DIR }) : void 0;\nglobalThis.__t3xServer?.start();\nexport { runServer };`,
      "后台模块导出",
    );
    return stripMap(out);
  },
};

module.exports = { preloadPatch, mainServerPatch, serverPatch, PRELOAD_CODE, AGY_MARKER, AGY_DRIVER_PROBE };
