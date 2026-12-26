"use strict";
// 把宿主拼成一段运行时代码；也负责生成扩展市场的 registry/index.json。
const fs = require("node:fs");
const path = require("node:path");
const { sha256 } = require("./asar.cjs");
const { uiImports, uiObject } = require("./ui-kit.cjs");
const { t3xCheckManifest, t3xEntryList } = require("../host/pure.js");

const ROOT = path.join(__dirname, "..");
const PKG = require("../package.json");
const HOST_FILES = ["pure.js", "core.js", "slots.js", "icons.js", "install.js", "background.js", "agent.js", "usage.js", "limits.js", "t3.js", "system.js", "tray-icon.js", "tray.js", "github.js", "community.js", "settings.js", "settings-installed.js", "settings-browse.js", "self-update.js"];
const MARKER = "/* T3X_HOST_V1 */";

const MIME = { ".webp": "image/webp", ".png": "image/png", ".gif": "image/gif" };
const dataUrl = (file) => `data:${MIME[path.extname(file)] ?? "application/octet-stream"};base64,${fs.readFileSync(file).toString("base64")}`;

function hostSource() {
  // @node-only 之后是给 Node 测试用的导出，浏览器里没有 module。
  return HOST_FILES.map((f) => fs.readFileSync(path.join(ROOT, "host", f), "utf8").split("// @node-only")[0]).join("\n");
}

function readExtension(dir) {
  const manifestText = fs.readFileSync(path.join(dir, "plugin.json"), "utf8");
  const manifest = JSON.parse(manifestText);
  const list = t3xEntryList(manifest);
  const files = { "plugin.json": manifestText };
  for (const p of [...list.web, ...list.styles, ...list.server]) files[p] = fs.readFileSync(path.join(dir, p), "utf8");
  for (const p of list.assets) files[p] = dataUrl(path.join(dir, p));
  t3xCheckManifest(manifest, files);
  return { manifest, files };
}

/**
 * 追加到 T3 ChatView 模块末尾的代码。bind 里的 Z / $ / hc 是 0.1.18 这个模块里 React、jsx 运行时和档位选项函数的名字；
 * agent 里的是这个模块顶层导入的：Kh=会话命令（startTurn 即输入框发送），wf=把命令变成可调用函数的 hook，eg=可见会话列表 hook，h0=项目列表 hook。
 * portal 是 react-dom 的 createPortal（这个模块里 react-dom 叫 oM）：菜单栏弹出小窗把扩展的组件画进另一个窗口（apiVersion 7）。
 * atoms：_l 是 T3 的 atom registry（get / subscribe），Xl 是各环境的后台数据 atom（usageSummary 即 T3 用量页的数据）。
 * atoms.t3（apiVersion 8，host.t3 原样交给扩展）：这个模块顶层导入的几组 T3 atom。q_=会话（threadShellAtom、hiddenThreadKeysAtom），
 *   N_=会话数据的同步状态（statusAtom、quietThreadAtom），fn=环境后台的 shell 状态（stateValueAtom），
 *   不给会话连接那组：preparedConnectionValueAtom 里有远程环境的访问令牌。
 *   threadState 是 PierreEntryIcon 模块导出的会话详情 atom（消息、运行等，T3 打开会话时读的那个），这个模块没导入它，所以补一行 import。
 *   qn=环境的展示信息（presentationsAtom：名字、连接状态、后台配置），me=环境目录（catalogValueAtom）。
 *   0.1.17 重新分了包：会话那几组 atom 和会话命令在 PierreEntryIcon（0.1.15、0.1.16 在 collapsible），registry、后台数据、环境那几组在 ownerWindow
 *   （0.1.15、0.1.16 在 diffRendering），useCommand 在 main（0.1.16 在 ServerUpdateAction）。
 * ui 是 T3 的原生组件（ui-kit.cjs）；banner：_6 是输入框上方横幅的一组部件，PO 画一条横幅；panels：r1=右侧面板的 store；threadShell：og(会话引用) 返回会话列表里的那一条，没有时是 null。
 * icons（host.ui.ProjectIcon / ProviderIcon）：PierreEntryIcon 的 Is=项目图标，ml=provider 图标。
 * limits（host.agent.useLimits）：T3「限制」页自己用的纯函数，都在 ownerWindow。CS=各环境的账号（同一个账号合成一个），TS=按 provider 分组、合成窗口，
 *   OS=一组里要显示的窗口（去掉 Cursor 重复的总额度、排序），SS=HTTP 额度来源，wS=读不到额度的说明，xS=要到别处看额度的 provider，
 *   DS=Cursor 窗口的名字，FS=窗口还剩百分之几的时间，AA=provider 定义（label 是名字），D=T3 客户端设置的 hook。
 * usageProviders：T3 用量页给每个 provider 的名字、颜色和 driver。
 * version 是这一版宿主的版本（package.json），检查宿主自己的更新时用。
 */
function runtime() {
  const css = fs.readFileSync(path.join(ROOT, "host", "host.css"), "utf8");
  return [
    MARKER,
    'import{Fx as t3xThreadState,Is as t3xProjectIcon,ml as t3xProviderIcon}from"./PierreEntryIcon-DWjsIoyw.js";',
    'import{CS as t3xAccounts,TS as t3xPools,OS as t3xWindows,SS as t3xSources,wS as t3xNotices,xS as t3xLinks,DS as t3xCursorLabel,FS as t3xTimeLeft,AA as t3xDrivers,D as t3xClientSettings}from"./ownerWindow-yERPV0Qm.js";',
    'import{n as t3xUsageProviders}from"./usageProviders-Ce6K42dM.js";',
    uiImports(),
    'const t3xHost=(function(bind,hostCss){"use strict";',
    hostSource(),
    'if(typeof document!=="undefined")addStyle(hostCss,"t3x-host");',
    "boot();",
    "return{ChatOverlay,EffortSlot,SettingsPage,Slot,PageView,PanelSurface,PanelIcon,CodeBlock,panelTitle,panelActions,paletteItems,withMenu,runMenu,setNavigate,subscribeHost,hidingVersion,listThreads};",
    `})({React:Z,jsx:$,choices:hc,agent:{commands:Kh,useCommand:wf,useThreads:eg,useProjects:h0},portal:oM.createPortal,ui:${uiObject()},banner:{Attachment:_6.Attachment,Item:PO},panels:r1,panelThread:$1,threadShell:og,icons:{Project:t3xProjectIcon,Provider:t3xProviderIcon},limits:{accounts:t3xAccounts,pools:t3xPools,windows:t3xWindows,sources:t3xSources,notices:t3xNotices,links:t3xLinks,cursorLabel:t3xCursorLabel,timeLeft:t3xTimeLeft,drivers:t3xDrivers,useClientSettings:t3xClientSettings},usageProviders:t3xUsageProviders,atoms:{registry:_l,server:Xl,t3:{server:Xl,threads:q_,threadState:t3xThreadState,threadStatus:N_,shells:fn,environments:qn,catalog:me}},version:${JSON.stringify(PKG.version)}},${JSON.stringify(css)});`,
    // main 模块比这里先运行，等着这个事件（patch-ui.cjs 的 t3xUseHost）
    "globalThis.t3xHost=t3xHost;globalThis.dispatchEvent?.(new Event(`t3x-host`));",
  ].join("\n");
}

// 市场里是给扩展作者参考的示例，从市场安装。
const EXAMPLES = ["hello-badge"];

/** 扩展市场索引：每个文件的 SHA-256，安装时逐个校验。 */
function registry() {
  const extensions = EXAMPLES.map((id) => {
    const dir = path.join(ROOT, "examples", id);
    const { manifest } = readExtension(dir);
    const list = t3xEntryList(manifest);
    const hashes = {};
    for (const p of ["plugin.json", ...list.web, ...list.styles, ...list.server, ...list.assets]) hashes[p] = sha256(fs.readFileSync(path.join(dir, p)));
    const { name, version, description, author, locales } = manifest;
    return { id, name, version, description, author, locales, manifest: `../examples/${id}/plugin.json`, sha256: hashes };
  });
  return { name: "T3 Code Extensions", apiVersion: 1, extensions };
}

if (require.main === module) {
  const out = path.join(ROOT, "registry", "index.json");
  fs.writeFileSync(out, `${JSON.stringify(registry(), null, 2)}\n`);
  console.log(`已写入 ${path.relative(ROOT, out)}`);
}

module.exports = { MARKER, EXAMPLES, runtime, registry, readExtension, hostSource };
