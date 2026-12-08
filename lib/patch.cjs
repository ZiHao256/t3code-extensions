"use strict";
// T3 Code 0.1.15 的补丁：只开几个口子，功能全部在扩展里。
//   1. ThreadRouteView 模块（聊天视图所在，_chat 静态导入它）：聊天视图把会话状态交给 chat.overlay；推理档位列表交给 composer.effort；末尾追加宿主。
//   2. 设置里新增“扩展”页：路由表、导航分组和名字、导航图标各改一处，页面组件放在外观设置页模块里（顶部沿用 T3 的项目/环境作用域选择）。
//   3. （仅独立数据模式）Electron userData 目录改名，和官方版各用各的单实例锁。
//   4. 后台扩展：preload、主进程、T3 后台（含 runtimeLayer）各加一段，见 patch-server.cjs。
//   5. T3 的更新按钮：宿主的更新借用了 T3 的“本机 app 更新”（见 host/update-main.cjs）。远程服务器照旧按 T3 自己的版本比，发布页链接指向本仓库。
// 支持 0.1.14 的是 v0.11.1，支持 0.1.13 的是 v0.10.0，支持 0.1.12 的是 v0.5.0，支持 0.1.11 的是 v0.1.0 这个 Release。
const assert = require("node:assert/strict");
const { MARKER, runtime } = require("./build.cjs");

const { t3Version: T3_VERSION } = require("../package.json"); // 补丁针对的官方版本；自动更新也按它下载官方安装包

function replaceOnce(text, anchor, replacement, label) {
  const parts = text.split(anchor);
  assert.equal(parts.length, 2, `找不到唯一的${label}位置（需要 T3 Code ${T3_VERSION}）`);
  return parts[0] + replacement + parts[1];
}

// 改过的模块和原 source map 对不上了，去掉引用。
const stripMap = (text) => text.replace(/\n?\/\/# sourceMappingURL=.*$/m, "");
const asset = (name) => new RegExp(`^apps/server/dist/client/assets/${name}-[\\w-]+\\.js$`);

// 聊天视图（pP）的返回值。会话状态的变量名来自 0.1.15 的压缩代码：
//   awaiting 照抄 T3 传给时间线的 awaitingUser；bl=正在运行；Ui=当前会话错误；pa=会话 key；K.runs 末项=最后一次运行；
//   provider：线程开始后 pc 锁定为正在运行的实例，可 handoff（ci）时跟随选择器里的显式选择 Rs；Is=provider 列表；_=side chat 里的嵌入视图。
const CHAT_VIEW_RETURN = "return(0,$.jsx)(E3,{threadRef:la,cwd:Ld,checkpoints:K?.checkpoints,checkpointScopes:K?.checkpointScopes,children:Ov})";
const CHAT_STATE = [
  "threadKey:pa",
  "awaiting:Ec===null?jc!==null||_a?.hasPendingUserInput===!0?`input`:null:`approval`",
  "working:bl",
  // 上下文用量（T3 输入框里 Context 一栏用的同一个对象，可能为 null）和正在压缩历史。
  "context:xl",
  "compacting:gl",
  "error:Ui",
  "runStatus:K?.runs?.at(-1)?.status??null",
  "providerInstanceId:ci&&Rs||pc",
  "providers:Is",
  "model:Zr?.modelSelection?.model??null",
  "subagents:K?.subagents",
  "embedded:_",
  // 会话所在的环境和项目：扩展可以按项目、按环境启用。la=会话引用，Zr=会话（草稿时为草稿），Mo=当前项目。
  "environmentId:la?.environmentId??null",
  "projectId:Zr?.projectId??Mo?.id??null",
].join(",");

const EFFORT_FN = "function YE(e){"; // T3 的推理档位列表组件
const chatPatch = {
  id: "chat",
  label: "聊天视图模块",
  targetRegex: asset("ThreadRouteView"),
  originalHash: "e361c39fced426d3d864608f0db56d8848244ce71eaa7bf61353b36940e186b7",
  marker: MARKER,
  apply(text) {
    let out = replaceOnce(
      text,
      EFFORT_FN,
      `${EFFORT_FN}return(0,$.jsx)(t3xHost.EffortSlot,{props:e,Default:t3xNativeEffort})}function t3xNativeEffort(e){`,
      "推理档位列表",
    );
    out = replaceOnce(
      out,
      CHAT_VIEW_RETURN,
      `return(0,$.jsxs)($.Fragment,{children:[(0,$.jsx)(t3xHost.ChatOverlay,{state:{${CHAT_STATE}}}),${CHAT_VIEW_RETURN.slice("return".length)}]})`,
      "聊天视图",
    );
    return `${stripMap(out)}\n${runtime()}\n`;
  },
};

// 扩展页组件放在外观设置页模块里：要用的原生组件它都在模块顶层导入了
// （Kt=设置页容器，Yt=Section，Wt=Row，ct=Switch，Ie=Button，z=Input，
//   Zt=Select，Xt=SelectTrigger，tn=SelectValue，en=SelectPopup，Qt=SelectItem，
//   st/dt/Ht=InputGroup/Addon/Input，Rn/zn=Alert/AlertDescription，A=toast 管理器；
//   页面组件里有同名局部变量，所以只能在模块顶层取）。
// 再从设置布局模块导入作用域 hook（导出名 x，即 Ht：读 SettingsScopeProvider，可能为 null），把顶部“Applying settings for …”选中的项目和环境交给扩展页。
const appearancePatch = {
  id: "appearance",
  label: "外观设置页模块",
  targetRegex: asset("_chat\\.settings\\.appearance"),
  originalHash: "b9b4864a05dd1db7c5fdb2c00fe01fef5fe17871d06901b3f7bf1438e232bfbd",
  marker: "export{t3xExtensionsPage as t3xExtensions}",
  // 宿主没加载时页面不能是空白：给一句提示。
  apply: (text) =>
    // 外观页已经导入的 T3 组件直接用（Skeleton 也导入了：Hn）；Badge、Empty、AlertAction 它没导入，补几行 import（测试会核对这些导出名还在）。
    `${stripMap(text)}\nconst t3xUi={Section:Yt,Row:Wt,Switch:ct,Button:Ie,Input:z,Select:Zt,SelectTrigger:Xt,SelectValue:tn,SelectPopup:en,SelectItem:Qt,` +
    "InputGroup:st,InputGroupAddon:dt,InputGroupInput:Ht,Alert:Rn,AlertDescription:zn,AlertAction:t3xAlertAction,toast:A,Badge:t3xBadge,Skeleton:Hn," +
    "Empty:t3xEmpty,EmptyHeader:t3xEmptyHeader,EmptyTitle:t3xEmptyTitle,EmptyDescription:t3xEmptyDescription,EmptyContent:t3xEmptyContent};" +
    'import{vl as t3xBadge}from"./diffRendering-DymrpUg7.js";import{N as t3xAlertAction}from"./kbd-C44pgAnO.js";' +
    'import{A as t3xEmpty,N as t3xEmptyHeader,F as t3xEmptyTitle,M as t3xEmptyDescription,j as t3xEmptyContent}from"./sourceControlAppAccessToast-CC73MZnZ.js";' +
    "function t3xNoExtensions(){return(0,$.jsx)(`p`,{className:`text-sm text-muted-foreground`,children:/^zh\\b/i.test(document.documentElement.lang)?`扩展宿主没有加载，看不到扩展设置。`:`The extension host did not load, so extension settings are unavailable.`})}" +
    "function t3xExtensionsPage(){let s=t3xUseScope();return(0,$.jsx)(Kt,{children:(0,$.jsx)(globalThis.t3xHost?.SettingsPage??t3xNoExtensions,{ui:t3xUi,scope:s})})}" +
    'import{x as t3xUseScope}from"./settingsLayout-zEKbbzr3.js";' +
    "export{t3xExtensionsPage as t3xExtensions};\n",
};

// 0.1.15 把设置搜索、更新按钮、更新链接几个模块并进了 main：路由表、多机更新、发布页链接、设置导航四个补丁打在同一个文件上。
const MAIN_HASH = "8e69a8dc03adf60ca49a7ba97b23799be819c2fb050dd3b2d4aecfe52cad07a9";

// 路由表：照抄外观页路由的懒加载写法（同一个模块、同一组预加载依赖），只换路径和导出名。z$=设置布局路由。
const routePatch = {
  id: "route",
  label: "路由表",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: "ChatSettingsT3xExtensionsRoute:",
  apply(text) {
    const lazy = text.match(
      /epe=W4\(`\/_chat\/settings\/appearance`\)\(\{component:(K4\(\(\)=>y0\(\(\)=>import\(`\.\/_chat\.settings\.appearance-[\w-]+\.js`\),__vite__mapDeps\(\[[\d,]+\]\)\),)`component`\)\}\)/,
    );
    assert(lazy, `找不到外观页路由（需要 T3 Code ${T3_VERSION}）`);
    const route = `W4(\`/_chat/settings/extensions\`)({component:${lazy[1]}\`t3xExtensions\`)}).update({id:\`/extensions\`,path:\`/extensions\`,getParentRoute:()=>z$})`;
    return stripMap(
      replaceOnce(text, "Qpe={ChatSettingsAboutRoute:Jpe,", `Qpe={ChatSettingsT3xExtensionsRoute:${route},ChatSettingsAboutRoute:Jpe,`, "设置路由表"),
    );
  },
};

// 多机更新（QC(本机新版本号)）：T3 拿本机的新版本号（npm 上同一渠道有更新的服务器版本时用那个）当远程服务器的目标版本，把旧的服务器一起升上去。
// 这里本机的更新是宿主的版本（和 T3 的版本无关）：本机那一行照常显示和安装宿主的新版，远程服务器的目标版本按 T3 自己的版本算。
const updateServersPatch = {
  id: "update-servers",
  label: "多机更新",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: `let m=QC(\`${T3_VERSION}\`,p)`,
  apply: (text) => stripMap(replaceOnce(text, `let m=QC(e??\`${T3_VERSION}\`,p)`, `let m=QC(\`${T3_VERSION}\`,p)`, "多机更新的服务器版本")),
};

// 本机更新的发布页链接（“已下载”提示和更新说明里的“在 GitHub 上查看”）：默认仓库从 T3 官方换成本仓库，指向宿主的 Release。
const updateLinkPatch = {
  id: "update-link",
  label: "更新的发布页链接",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: "function Mw(e,t=`ZiHao256/t3code-extensions`)",
  apply: (text) => stripMap(replaceOnce(text, "function Mw(e,t=`pingdotgg/t3code`)", "function Mw(e,t=`ZiHao256/t3code-extensions`)", "本机更新的发布页链接")),
};


// 导航分组（放在“外观”后面）、导航名字、设置搜索和命令面板的条目（跳到页面里两个区块），作用域登记为本机（null）。
// 名字写英文原文，中文由 i18nPatch 补进 T3 的翻译函数。
const navPatch = {
  id: "nav",
  label: "设置导航",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: '"/settings/extensions":X(`Extensions`)',
  apply(text) {
    const group = "paths:[`/settings/general`,`/settings/appearance`,";
    let out = replaceOnce(text, group, `${group}\`/settings/extensions\`,`, "设置导航分组");
    const names = '"/settings/archived":X(`Archive`)}';
    out = replaceOnce(out, `${names},sX={...oX,`, `${names.slice(0, -1)},"/settings/extensions":X(\`Extensions\`)},sX={...oX,`, "设置导航名字");
    const items =
      "{id:`t3x-installed`,title:`Extensions`,to:`/settings/extensions`,searchTerms:[`extensions plugins pets edge glow effort slider 扩展 插件 桌宠 边缘光 推理强度滑条`]}," +
      "{id:`t3x-market`,title:`Extension marketplace`,to:`/settings/extensions`,searchTerms:[`extension marketplace registry install 扩展市场 安装扩展 添加扩展`]},";
    out = replaceOnce(out, "{id:`color-scheme`", `${items}{id:\`color-scheme\``, "设置搜索条目");
    const scopes = 'eae={"/settings/diagnostics":`environment`,';
    out = replaceOnce(out, scopes, scopes.replace("eae={", 'eae={"/settings/extensions":null,'), "设置搜索作用域");
    return stripMap(out);
  },
};

const DIFF_RENDERING_HASH = "b045a4db19730a598db68d4bc225fc2b0b7b3db79ebe3e4ed05ce648c98f26d9";

// T3 的界面原文是英文，渲染时用 gt 的翻译函数按当前语言查表；中文表是冻结的模块，加不进条目。
// 在翻译函数入口认出补丁加的几条英文原文：中文界面返回中文，其他语言返回原文。导航、设置搜索、命令面板都走这里。
// 0.1.15 的 gt 把普通字符串的翻译放在 sa 里（0.1.14 在 themeResolver 模块，0.1.15 并进了 diffRendering）；t3xT 是造它时传进来的 { getLocale, getEnableI18n }。
const T3X_MESSAGES = { Extensions: "扩展", "Extension marketplace": "扩展市场" };
const i18nPatch = {
  id: "i18n",
  label: "翻译函数",
  targetRegex: asset("diffRendering"),
  originalHash: DIFF_RENDERING_HASH,
  marker: "t3xMessages",
  apply(text) {
    const anchor = "function sa(e){let t=Gi(e);return((e,n)=>{if(e==null)return e;";
    // getEnableI18n 关掉时（T3 关掉翻译）走原路径，和其他文案保持一致。
    const hook = "if(typeof e==`string`&&Object.hasOwn(t3xMessages,e))return(t3xT.getEnableI18n?.()??!0)&&/^zh\\b/i.test(n?.$locale??t3xT.getLocale())?t3xMessages[e]:e;";
    const out = replaceOnce(text, anchor, `function sa(e){let t=Gi(e),t3xT=e;return((e,n)=>{if(e==null)return e;${hook}`, "翻译函数");
    return `${stripMap(out)}\nconst t3xMessages=${JSON.stringify(T3X_MESSAGES)};\n`;
  },
};

// T3 自己画的右键菜单（网页版那套，host.contextMenu 用它）：0.1.14 是单独的 contextMenuFallback 模块，0.1.15 并进 diffRendering 后不再导出，
// 这里给它补一个导出名。g0t(items, position[, options]) 返回选中项 id 或 null。
const contextMenuPatch = {
  id: "context-menu",
  label: "右键菜单模块",
  targetRegex: asset("diffRendering"),
  originalHash: DIFF_RENDERING_HASH,
  marker: "export{g0t as t3xShowContextMenu};",
  apply: (text) => `${stripMap(text)}\nexport{g0t as t3xShowContextMenu};\n`,
};

// 导航图标：每个导航项都必须有图标组件，否则整个设置导航渲染失败。W=jsx 运行时。
const navIconPatch = {
  id: "nav-icon",
  label: "设置布局模块",
  targetRegex: asset("_chat\\.settings"),
  originalHash: "d606c36c2019408a78e354670ca6a69e4d2414a92aaac78ac74a6b74d3bd717c",
  marker: "function t3xExtensionsIcon(",
  apply: (text) =>
    `${stripMap(replaceOnce(text, 'Je={"/settings/general":Fe,', 'Je={"/settings/extensions":t3xExtensionsIcon,"/settings/general":Fe,', "设置导航图标"))}\n` +
    'function t3xExtensionsIcon(e){return(0,W.jsxs)(`svg`,{xmlns:`http://www.w3.org/2000/svg`,width:24,height:24,viewBox:`0 0 24 24`,fill:`none`,stroke:`currentColor`,strokeWidth:2,strokeLinecap:`round`,strokeLinejoin:`round`,"aria-hidden":!0,...e,' +
    "children:[(0,W.jsx)(`rect`,{x:3,y:3,width:8,height:8,rx:1.5}),(0,W.jsx)(`rect`,{x:3,y:13,width:8,height:8,rx:1.5}),(0,W.jsx)(`rect`,{x:13,y:13,width:8,height:8,rx:1.5}),(0,W.jsx)(`path`,{d:`M17 3v8M13 7h8`})]})}\n",
};

const PROFILE_NAME = "t3-extensions-profile";

// 官方 T3_VERSION 的 Linux 包（GitHub Release 给的 sha256）：Linux 手动安装、自动更新在解开、运行之前按本机架构核对（lib/linux.cjs）。
// 官方 Linux 包没有能在本机核对的签名，靠这个认官方包；T3 换版本时和补丁的原始哈希一起换
const LINUX_PACKAGES = {
  x64: [
    "d6c5b12b98dc79f6a57edf49f414c7d15167102da287bc256a0bf083e016bd85", // T3-Code-0.1.15-amd64.deb
    "ae074f49116a0312f14274bbed140e36e91fd1fb4d3ff68795970fe9c27333a9", // T3-Code-x86_64.AppImage
  ],
  arm64: [
    "13f618c30cb722161c55f60bd6f9ca8ed337320969214707fcd1e2b3cf7a697c", // T3-Code-0.1.15-arm64.deb
    "398d741f3c6aaa5b6eb3a09fcd5ef12a1fc0a29e0d7990c1a3d2f9f54e5c4fbf", // T3-Code-arm64.AppImage
  ],
};
const userDataPatch = {
  id: "user-data",
  label: "Electron 用户数据目录",
  targetRegex: /^apps\/desktop\/dist-electron\/main\.cjs$/,
  originalHash: "a9e4571df2efad9c99856699038b9814b9daa1dd38bc54e75c69f0abd1a6ac4c",
  marker: `"${PROFILE_NAME}/electron"`,
  module: "commonjs",
  apply: (text) => replaceOnce(text, 'current: "t3code-v2",', `current: "${PROFILE_NAME}/electron",`, "userData 目录名"),
};

module.exports = { T3_VERSION, EFFORT_FN, PROFILE_NAME, LINUX_PACKAGES, chatPatch, appearancePatch, routePatch, updateServersPatch, updateLinkPatch, navPatch, navIconPatch, i18nPatch, contextMenuPatch, userDataPatch, replaceOnce, stripMap };
