"use strict";
// T3 Code 0.1.16 的补丁：只开几个口子，功能全部在扩展里。
//   1. ChatView 模块（聊天视图所在，0.1.15 叫 ThreadRouteView）：聊天视图把会话状态交给 chat.overlay；推理档位列表交给 composer.effort；末尾追加宿主。
//   2. 设置里新增“扩展”页：路由表、导航分组和名字、导航图标各改一处，页面组件放在外观设置页模块里（顶部沿用 T3 的项目/环境作用域选择）。
//   3. （仅独立数据模式）Electron userData 目录改名，和官方版各用各的单实例锁。
//   4. 后台扩展：preload、主进程、T3 后台（含 runtimeLayer）各加一段，见 patch-server.cjs。
//   5. T3 的更新按钮：宿主的更新借用了 T3 的“本机 app 更新”（见 host/update-main.cjs）。远程服务器照旧按 T3 自己的版本比，发布页链接指向本仓库。
// 支持 0.1.15 的是 v0.12.1，支持 0.1.14 的是 v0.11.1，支持 0.1.13 的是 v0.10.0，支持 0.1.12 的是 v0.5.0，支持 0.1.11 的是 v0.1.0 这个 Release。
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

// 聊天视图（sI）的返回值。会话状态的变量名来自 0.1.16 的压缩代码：
//   awaiting 照抄 T3 传给时间线的 awaitingUser；wl=正在运行；Qi=当前会话错误；ya=会话 key；K.runs 末项=最后一次运行；
//   provider：线程开始后 gc 锁定为正在运行的实例，可 handoff（ui）时跟随选择器里的显式选择 Us；Vs=provider 列表；g=side chat 里的嵌入视图。
const CHAT_VIEW_RETURN = "return(0,$.jsx)(q6,{threadRef:_a,cwd:Rd,checkpoints:K?.checkpoints,checkpointScopes:K?.checkpointScopes,children:ey})";
const CHAT_STATE = [
  "threadKey:ya",
  "awaiting:jc===null?Mc!==null||Ea?.hasPendingUserInput===!0?`input`:null:`approval`",
  "working:wl",
  // 上下文用量（T3 输入框里 Context 一栏用的同一个对象，可能为 null）和正在压缩历史。
  "context:El",
  "compacting:Sl",
  "error:Qi",
  "runStatus:K?.runs?.at(-1)?.status??null",
  "providerInstanceId:ui&&Us||gc",
  "providers:Vs",
  "model:Xr?.modelSelection?.model??null",
  "subagents:K?.subagents",
  "embedded:g",
  // 会话所在的环境和项目：扩展可以按项目、按环境启用。_a=会话引用，Xr=会话（草稿时为草稿），Io=当前项目。
  "environmentId:_a?.environmentId??null",
  "projectId:Xr?.projectId??Io?.id??null",
].join(",");

// 0.1.16 起会话可以弹出成单独的窗口：T3 在主窗口里用 Portal 把同一个聊天视图画进弹窗，v 是“这是弹窗里的那份”（v=!g&&当前窗口!==window）。
// 扩展的会话状态、菜单栏等只跟主窗口的聊天视图走：弹窗里不挂 ChatOverlay，否则两份视图轮流覆盖当前会话，还会重复挂载。
const CHAT_POPOUT = "v";

const EFFORT_FN = "function mk(e){"; // T3 的推理档位列表组件
const chatPatch = {
  id: "chat",
  label: "聊天视图模块",
  targetRegex: asset("ChatView"),
  originalHash: "b1c8a85b0adf424f0bd97b51c267435889fa8730a349e4e29760538581856e77",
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
      `return(0,$.jsxs)($.Fragment,{children:[${CHAT_POPOUT}?null:(0,$.jsx)(t3xHost.ChatOverlay,{state:{${CHAT_STATE}}}),${CHAT_VIEW_RETURN.slice("return".length)}]})`,
      "聊天视图",
    );
    return `${stripMap(out)}\n${runtime()}\n`;
  },
};

// 扩展页组件放在外观设置页模块里：要用的原生组件它都在模块顶层导入了
// （kt=设置页容器，At=Section，Mt=Row，st=Switch，Be=Button，oe=Input，
//   Vt=Select，Lt=SelectTrigger，Rt=SelectValue，Bt=SelectPopup，It=SelectItem，
//   or/ir/nr=InputGroup/Addon/Input，Mn/Rn=Alert/AlertDescription，R=toast 管理器；
//   页面组件里有同名局部变量，所以只能在模块顶层取）。
// 再从设置布局模块导入作用域 hook（导出名 C：读 SettingsScopeProvider，可能为 null），把顶部“Applying settings for …”选中的项目和环境交给扩展页。
const appearancePatch = {
  id: "appearance",
  label: "外观设置页模块",
  targetRegex: asset("_chat\\.settings\\.appearance"),
  originalHash: "7ae09eaf4306905caceabd4097159e509b81f49d24042846c9ce389f4c228210",
  marker: "export{t3xExtensionsPage as t3xExtensions}",
  // 宿主没加载时页面不能是空白：给一句提示。
  apply: (text) =>
    // 外观页已经导入的 T3 组件直接用（Skeleton 也导入了：Ln）；Badge、Empty、AlertAction 它没导入，补几行 import（测试会核对这些导出名还在）。
    `${stripMap(text)}\nconst t3xUi={Section:At,Row:Mt,Switch:st,Button:Be,Input:oe,Select:Vt,SelectTrigger:Lt,SelectValue:Rt,SelectPopup:Bt,SelectItem:It,` +
    "InputGroup:or,InputGroupAddon:ir,InputGroupInput:nr,Alert:Mn,AlertDescription:Rn,AlertAction:t3xAlertAction,toast:R,Badge:t3xBadge,Skeleton:Ln," +
    "Empty:t3xEmpty,EmptyHeader:t3xEmptyHeader,EmptyTitle:t3xEmptyTitle,EmptyDescription:t3xEmptyDescription,EmptyContent:t3xEmptyContent};" +
    'import{Cl as t3xBadge}from"./diffRendering-C4CKImKg.js";import{U as t3xAlertAction}from"./command-D74ZcX9E.js";' +
    'import{i as t3xEmpty,s as t3xEmptyHeader,l as t3xEmptyTitle,o as t3xEmptyDescription,a as t3xEmptyContent}from"./refresh-icon-C4-ofF6O.js";' +
    "function t3xNoExtensions(){return(0,$.jsx)(`p`,{className:`text-sm text-muted-foreground`,children:/^zh\\b/i.test(document.documentElement.lang)?`扩展宿主没有加载，看不到扩展设置。`:`The extension host did not load, so extension settings are unavailable.`})}" +
    "function t3xExtensionsPage(){let s=t3xUseScope();return(0,$.jsx)(kt,{children:(0,$.jsx)(globalThis.t3xHost?.SettingsPage??t3xNoExtensions,{ui:t3xUi,scope:s})})}" +
    'import{C as t3xUseScope}from"./settingsLayout-BfaJaDth.js";' +
    "export{t3xExtensionsPage as t3xExtensions};\n",
};

// 0.1.15 起设置搜索、更新按钮、更新链接几个模块在 main 里：路由表、多机更新、发布页链接、设置导航四个补丁打在同一个文件上。
const MAIN_HASH = "698f518c3b5e77d2b5ed8c286182eeb3758298e88fb5e8ec88dc7c72616b04b2";

// 路由表：照抄外观页路由的懒加载写法（同一个模块、同一组预加载依赖），只换路径和导出名。CW=设置布局路由。
const routePatch = {
  id: "route",
  label: "路由表",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: "ChatSettingsT3xExtensionsRoute:",
  apply(text) {
    const lazy = text.match(
      /rW=qy\(`\/_chat\/settings\/appearance`\)\(\{component:(Yy\(\(\)=>Ny\(\(\)=>import\(`\.\/_chat\.settings\.appearance-[\w-]+\.js`\),__vite__mapDeps\(\[[\d,]+\]\)\),)`component`\)\}\)/,
    );
    assert(lazy, `找不到外观页路由（需要 T3 Code ${T3_VERSION}）`);
    const route = `qy(\`/_chat/settings/extensions\`)({component:${lazy[1]}\`t3xExtensions\`)}).update({id:\`/extensions\`,path:\`/extensions\`,getParentRoute:()=>CW})`;
    return stripMap(
      replaceOnce(text, "aG={ChatSettingsAboutRoute:tG,", `aG={ChatSettingsT3xExtensionsRoute:${route},ChatSettingsAboutRoute:tG,`, "设置路由表"),
    );
  },
};

// 多机更新（K7(本机新版本号)）：T3 拿本机的新版本号（npm 上同一渠道有更新的服务器版本时用那个）当远程服务器的目标版本，把旧的服务器一起升上去。
// 这里本机的更新是宿主的版本（和 T3 的版本无关）：本机那一行照常显示和安装宿主的新版，远程服务器的目标版本按 T3 自己的版本算。
const updateServersPatch = {
  id: "update-servers",
  label: "多机更新",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: `let h=K7(\`${T3_VERSION}\`,m)`,
  apply: (text) => stripMap(replaceOnce(text, `let h=K7(e??\`${T3_VERSION}\`,m)`, `let h=K7(\`${T3_VERSION}\`,m)`, "多机更新的服务器版本")),
};

// 本机更新的发布页链接（“已下载”提示和更新说明里的“在 GitHub 上查看”）：默认仓库从 T3 官方换成本仓库，指向宿主的 Release。
const updateLinkPatch = {
  id: "update-link",
  label: "更新的发布页链接",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: "function E9(e,t=`ZiHao256/t3code-extensions`)",
  apply: (text) => stripMap(replaceOnce(text, "function E9(e,t=`pingdotgg/t3code`)", "function E9(e,t=`ZiHao256/t3code-extensions`)", "本机更新的发布页链接")),
};


// 导航分组（放在“外观”后面）、导航名字、设置搜索和命令面板的条目（跳到页面里两个区块），作用域登记为本机（null）。
// 名字写英文原文，中文由 i18nPatch 补进 T3 的翻译函数。
const navPatch = {
  id: "nav",
  label: "设置导航",
  targetRegex: asset("main"),
  originalHash: MAIN_HASH,
  marker: '"/settings/extensions":J(`Extensions`)',
  apply(text) {
    const group = "paths:[`/settings/general`,`/settings/appearance`,";
    let out = replaceOnce(text, group, `${group}\`/settings/extensions\`,`, "设置导航分组");
    const names = '"/settings/archived":J(`Archive`)}';
    out = replaceOnce(out, `${names},TF={...wF,`, `${names.slice(0, -1)},"/settings/extensions":J(\`Extensions\`)},TF={...wF,`, "设置导航名字");
    const items =
      "{id:`t3x-installed`,title:`Extensions`,to:`/settings/extensions`,searchTerms:[`extensions plugins pets edge glow effort slider 扩展 插件 桌宠 边缘光 推理强度滑条`]}," +
      "{id:`t3x-market`,title:`Extension marketplace`,to:`/settings/extensions`,searchTerms:[`extension marketplace registry install 扩展市场 安装扩展 添加扩展`]},";
    out = replaceOnce(out, "{id:`color-scheme`", `${items}{id:\`color-scheme\``, "设置搜索条目");
    const scopes = 'zF={"/settings/diagnostics":`environment`,';
    out = replaceOnce(out, scopes, scopes.replace("zF={", 'zF={"/settings/extensions":null,'), "设置搜索作用域");
    return stripMap(out);
  },
};

const DIFF_RENDERING_HASH = "d7adb6748fba0bd9d850421e6564b17470b4449939d1f49253cf6b164185bd0e";

// T3 的界面原文是英文，渲染时用 gt 的翻译函数按当前语言查表；中文表是冻结的模块，加不进条目。
// 在翻译函数入口认出补丁加的几条英文原文：中文界面返回中文，其他语言返回原文。导航、设置搜索、命令面板都走这里。
// gt 把普通字符串的翻译放在 pa 里（0.1.14 在 themeResolver 模块，0.1.15 起在 diffRendering）；t3xT 是造它时传进来的 { getLocale, getEnableI18n }。
const T3X_MESSAGES = { Extensions: "扩展", "Extension marketplace": "扩展市场" };
const i18nPatch = {
  id: "i18n",
  label: "翻译函数",
  targetRegex: asset("diffRendering"),
  originalHash: DIFF_RENDERING_HASH,
  marker: "t3xMessages",
  apply(text) {
    const anchor = "function pa(e){let t=$i(e);return((e,n)=>{if(e==null)return e;";
    // getEnableI18n 关掉时（T3 关掉翻译）走原路径，和其他文案保持一致。
    const hook = "if(typeof e==`string`&&Object.hasOwn(t3xMessages,e))return(t3xT.getEnableI18n?.()??!0)&&/^zh\\b/i.test(n?.$locale??t3xT.getLocale())?t3xMessages[e]:e;";
    const out = replaceOnce(text, anchor, `function pa(e){let t=$i(e),t3xT=e;return((e,n)=>{if(e==null)return e;${hook}`, "翻译函数");
    return `${stripMap(out)}\nconst t3xMessages=${JSON.stringify(T3X_MESSAGES)};\n`;
  },
};

// T3 自己画的右键菜单（网页版那套，host.contextMenu 用它）：0.1.14 是单独的 contextMenuFallback 模块，0.1.15 并进 diffRendering 后不再导出，
// 这里给它补一个导出名。k2t(items, position[, options]) 返回选中项 id 或 null。
const contextMenuPatch = {
  id: "context-menu",
  label: "右键菜单模块",
  targetRegex: asset("diffRendering"),
  originalHash: DIFF_RENDERING_HASH,
  marker: "export{k2t as t3xShowContextMenu};",
  apply: (text) => `${stripMap(text)}\nexport{k2t as t3xShowContextMenu};\n`,
};

// 导航图标：每个导航项都必须有图标组件，否则整个设置导航渲染失败。W=jsx 运行时。
const navIconPatch = {
  id: "nav-icon",
  label: "设置布局模块",
  targetRegex: asset("_chat\\.settings"),
  originalHash: "4e3d38dec843e30f2efe9a4c9b9409187a9be572e3a78c52b11d1f4836c7fdc9",
  marker: "function t3xExtensionsIcon(",
  apply: (text) =>
    `${stripMap(replaceOnce(text, '$e={"/settings/general":F,', '$e={"/settings/extensions":t3xExtensionsIcon,"/settings/general":F,', "设置导航图标"))}\n` +
    'function t3xExtensionsIcon(e){return(0,W.jsxs)(`svg`,{xmlns:`http://www.w3.org/2000/svg`,width:24,height:24,viewBox:`0 0 24 24`,fill:`none`,stroke:`currentColor`,strokeWidth:2,strokeLinecap:`round`,strokeLinejoin:`round`,"aria-hidden":!0,...e,' +
    "children:[(0,W.jsx)(`rect`,{x:3,y:3,width:8,height:8,rx:1.5}),(0,W.jsx)(`rect`,{x:3,y:13,width:8,height:8,rx:1.5}),(0,W.jsx)(`rect`,{x:13,y:13,width:8,height:8,rx:1.5}),(0,W.jsx)(`path`,{d:`M17 3v8M13 7h8`})]})}\n",
};

const PROFILE_NAME = "t3-extensions-profile";

// 官方 T3_VERSION 的 Linux 包（GitHub Release 给的 sha256）：Linux 手动安装、自动更新在解开、运行之前按本机架构核对（lib/linux.cjs）。
// 官方 Linux 包没有能在本机核对的签名，靠这个认官方包；T3 换版本时和补丁的原始哈希一起换
const LINUX_PACKAGES = {
  x64: [
    "fc49ad36be5d7d101bf8ef78ef0bb34ac64593d3222f21379a828e0f43a278ba", // T3-Code-0.1.16-amd64.deb
    "a2ac3008b3335247ec097d3e09d08caf43ce7187fd40f46f930f0d4e4313c8de", // T3-Code-x86_64.AppImage
  ],
  arm64: [
    "8d07e211d4c777689455994c23e0ec146b27d56ab443ed2c314d9d7436922492", // T3-Code-0.1.16-arm64.deb
    "359f990bff8c9560baaadcc883c2c5524d2c5014b376744044b4dce0b3c3c7f9", // T3-Code-arm64.AppImage
  ],
};
const userDataPatch = {
  id: "user-data",
  label: "Electron 用户数据目录",
  targetRegex: /^apps\/desktop\/dist-electron\/main\.cjs$/,
  originalHash: "91ee15f50460b197662ad3dc85e466fb45d98e95ed284604de7d52fcd72d60e8",
  marker: `"${PROFILE_NAME}/electron"`,
  module: "commonjs",
  apply: (text) => replaceOnce(text, 'current: "t3code-v2",', `current: "${PROFILE_NAME}/electron",`, "userData 目录名"),
};

module.exports = { T3_VERSION, EFFORT_FN, CHAT_POPOUT, CHAT_VIEW_RETURN, PROFILE_NAME, LINUX_PACKAGES, chatPatch, appearancePatch, routePatch, updateServersPatch, updateLinkPatch, navPatch, navIconPatch, i18nPatch, contextMenuPatch, userDataPatch, replaceOnce, stripMap };
