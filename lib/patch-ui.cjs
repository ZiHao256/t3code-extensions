"use strict";
// apiVersion 10 的界面位置：T3 0.1.18 各模块里插的几行，都只转到宿主（host/slots.js），不放功能。
// 变量名来自 0.1.18 的压缩代码，tests/ui-tests.cjs 按 T3 自己的用法核对。
// React Compiler 会按依赖缓存 JSX：插进缓存里的元素要么不带会变的 props，要么带的 props 本来就在那段的依赖里。
const { replaceOnce, stripMap, asset, chatPatch, routePatch } = require("./patch.cjs");

const apply = (edits, tail = "") => (text) => {
  let out = text;
  for (const [label, anchor, replacement] of edits) out = replaceOnce(out, anchor, replacement, label);
  return `${stripMap(out)}\n${tail}`;
};
// 宿主在 ChatView 模块里，main 比它先运行：等宿主发 t3x-host 事件再画。
// 其余几个模块只由聊天视图画出来，那时宿主一定在；单独打开的只读会话页没有宿主，什么都不加。
const slot = (jsx, name, props = "") => `(0,${jsx}.jsx)(t3xSlot,{name:\`${name}\`${props}})`;

// ---------- main：侧栏、整页、命令面板、右键菜单 ----------

// 整页的路由：路由表在模块求值时就要用它，所以插在路由表前面（同一条 var 语句里）。组件等宿主加载好再画。
const PAGE_ROUTE =
  "t3xPageRoute=r6(`/_chat/ext/$extensionId/$pageId`)({component:function(){let e=t3xUseHost(),t=t3xPageRoute.useParams(),n=t3xPageRoute.useSearch();return e?(0,Q.jsx)(e.PageView,{extensionId:t.extensionId,pageId:t.pageId,search:n}):null}}),";

const mainUiPatch = {
  id: "ui-main",
  label: "侧栏、整页、命令面板",
  targetRegex: routePatch.targetRegex,
  originalHash: routePatch.originalHash,
  marker: "function t3xSlot(",
  apply: apply(
    [
      ["应用布局", "style:j,children:[P,n,F,I,L,R]})", "style:j,children:[P,n,F,I,L,R,(0,Q.jsx)(t3xApp,{})]})"],
      ["侧栏顶部", "fixedHeader:(0,Q.jsxs)(ES,{className:`z-[1]`,onBlur:Ts,", "fixedHeader:(0,Q.jsxs)(Q.Fragment,{children:[(0,Q.jsxs)(ES,{className:`z-[1]`,onBlur:Ts,"],
      ["侧栏顶部结尾", "onClearSearch:ra}),ks]}),children:Ls})", `onClearSearch:ra}),ks]}),${slot("Q", "sidebar.top")}]}),children:Ls})`],
      // js / Ms：正在搜索会话（最近搜索、搜索结果），列表被结果换掉时分区也收起来
      ["侧栏分区", "role:`presentation`,children:[js,Ms,Fs,Is]})", `role:\`presentation\`,children:[js,Ms,Ms||js?null:${slot("Q", "sidebar.section")},Fs,Is]})`],
      ["侧栏底部", "$_tree:`Wrapped 2026`}),onClick:T})]}),e[23]=r", `$_tree:\`Wrapped 2026\`}),onClick:T}),${slot("Q", "sidebar.footer")}]}),e[23]=r`],
      // S 是这一行的会话；标题一行的内容按 Hr 等缓存，所以把插槽并进 Hr
      ["会话行", "Hr=Kn(`top`,hr.slice(gr)),Ur;", "Hr=t3xRowEnd(Kn(`top`,hr.slice(gr)),S),Ur;"],
      ["整页路由", "gSe={ChatIssuesRoute:I9e,", `${PAGE_ROUTE}gSe={ChatT3xPageRoute:t3xPageRoute.update({id:\`/ext/$extensionId/$pageId\`,path:\`/ext/$extensionId/$pageId\`,getParentRoute:()=>U$}),ChatIssuesRoute:I9e,`],
      // 会话分好组以后去掉扩展用 host.sidebar.hideThreads 藏起来的。只动要画的几组：搜索和“还有几条没加载”要用原来的
      ["会话列表", "j=d1e({threads:s,scopedProjectKeys:r,delegatedUnderParent:c,serverConfigs:i,connectedEnvironmentIds:a,optimisticDrop:o,workingShelfEnabled:m,sortActiveBySend:d!==null,clockKey:`${g}:${h}`}),", "j=t3xListed(d1e({threads:s,scopedProjectKeys:r,delegatedUnderParent:c,serverConfigs:i,connectedEnvironmentIds:a,optimisticDrop:o,workingShelfEnabled:m,sortActiveBySend:d!==null,clockKey:`${g}:${h}`})),"],
      // 这类页面打开时侧栏底部显示“返回”
      ["侧栏工具页", "e.startsWith(`/projects/`)||", "e.startsWith(`/projects/`)||e.startsWith(`/ext/`)||"],
      ["命令面板", "let _r=window.desktopBridge;if(_r?.chooseCustomFrontend", "gr.push(...globalThis.t3xHost?.paletteItems(n1)??[]);let _r=window.desktopBridge;if(_r?.chooseCustomFrontend"],
      ["会话菜单", "return{items:mN({canOperate:", "return{items:t3xMenu(`thread`,e,mN({canOperate:"],
      ["会话菜单结尾", "...A?{shortcutLabel:A}:{}},n),run:async i=>{let o=Di();if(!o)return;", "...A?{shortcutLabel:A}:{}},n)),run:async i=>{if(globalThis.t3xHost?.runMenu(`thread`,e,i))return;let o=Di();if(!o)return;"],
      ["会话行菜单", "a.contextMenu.show(pN({canOperate:", "a.contextMenu.show(t3xMenu(`thread`,e,pN({canOperate:"],
      [
        "会话行菜单结尾",
        "snoozePresets:v,confirmsDelete:E},i),t,n,{minWidth:176}));if(b._tag!==`Failure`",
        "snoozePresets:v,confirmsDelete:E},i)),t,n,{minWidth:176}));if(b._tag!==`Failure`&&!globalThis.t3xHost?.runMenu(`thread`,e,b.value)",
      ],
      ["项目菜单", "l.contextMenu.show([{id:`new-thread`,label:i({$_hash:`27a6b1d0f7d6626c`", "l.contextMenu.show(t3xMenu(`project`,o,[{id:`new-thread`,label:i({$_hash:`27a6b1d0f7d6626c`"],
      ["项目菜单结尾", "$_tree:`Project settings`}),icon:`settings`}],s,c));if(u._tag!==`Failure`)switch", "$_tree:`Project settings`}),icon:`settings`}]),s,c));if(u._tag!==`Failure`&&!globalThis.t3xHost?.runMenu(`project`,o,u.value))switch"],
    ],
    [
      "const t3xSubscribe=e=>(globalThis.addEventListener(`t3x-host`,e),()=>globalThis.removeEventListener(`t3x-host`,e)),t3xNow=()=>globalThis.t3xHost??null;",
      "const t3xUseHost=()=>(0,Z.useSyncExternalStore)(t3xSubscribe,t3xNow);",
      "function t3xSlot(e){let t=t3xUseHost();return t?(0,Q.jsx)(t.Slot,e):null}",
      // lv=useNavigate
      "function t3xApp(){let e=t3xUseHost(),t=lv();(0,Z.useEffect)(()=>{e?.setNavigate(t)},[e,t]);return e?(0,Q.jsx)(e.Slot,{name:`app`}):null}",
      "const t3xNoHost=()=>()=>{};function t3xListed(e){let t=t3xUseHost();if((0,Z.useSyncExternalStore)(t?.subscribeHost??t3xNoHost,()=>t?.hidingVersion()??0)===0)return e;let n={...e};for(let e of[`pinnedThreads`,`activeThreads`,`workingThreads`,`snoozedThreads`,`settledThreads`])n[e]=t.listThreads(n[e]);return n}",
      "function t3xRowEnd(e,t){let n=t3xRows.get(t);return n||t3xRows.set(t,n=(0,Q.jsx)(t3xSlot,{name:`thread.row`,thread:{environmentId:t.environmentId,threadId:t.id}},`t3x`)),e==null||e===!1||Array.isArray(e)&&e.length===0?n:(0,Q.jsxs)(Q.Fragment,{children:[e,n]})}",
      "const t3xRows=new WeakMap;",
      "function t3xMenu(e,t,n){return globalThis.t3xHost?.withMenu(e,t,n)??n}",
      "",
    ].join("\n"),
  ),
};
// ---------- 聊天视图：标题栏、输入框、右侧面板 ----------

const chatUiPatch = {
  id: "ui-chat",
  label: "聊天视图里的位置",
  targetRegex: chatPatch.targetRegex,
  originalHash: chatPatch.originalHash,
  marker: "t3xHost.PanelSurface",
  apply: apply([
    // j 是标题栏这个会话的引用，本来就在这段的依赖里
    ["会话标题栏", "Re=o?(0,$.jsx)(mm,{threadRef:j}):null", "Re=(0,$.jsxs)($.Fragment,{children:[(0,$.jsx)(t3xHost.Slot,{name:`chat.header`,thread:j}),o?(0,$.jsx)(mm,{threadRef:j}):null]})"],
    // a=环境，v=会话：工具条这段的依赖里都有；上方横幅那段没有，所以横幅的元素自己按会话缓存，再并进依赖
    ["输入框工具条", "children:Td}),(0,$.jsxs)(SB,{compact:Fa,", "children:Td}),(0,$.jsx)(t3xHost.Slot,{name:`composer.toolbar`,thread:{environmentId:a,threadId:v}}),(0,$.jsxs)(SB,{compact:Fa,"],
    ["输入框上方", "let bm;t[1230]!==_m||t[1231]!==ym?(bm=(0,$.jsxs)(_6.Column,{children:[_m,vm,ym]}),t[1230]=_m,t[1231]=ym,t[1232]=bm):bm=t[1232];", "let t3xB=t[1232].props?.children[1],t3xT=t3xB?.props.thread;(t3xT?.environmentId!==a||t3xT.threadId!==v)&&(t3xB=(0,$.jsx)(t3xHost.Slot,{name:`composer.banner`,thread:{environmentId:a,threadId:v}}));let bm;t[1232].props?.children[1]!==t3xB||t[1230]!==_m||t[1231]!==ym?(bm=(0,$.jsxs)(_6.Column,{children:[_m,t3xB,vm,ym]}),t[1230]=_m,t[1231]=ym,t[1232]=bm):bm=t[1232];"],
    ["右侧面板内容", "if(n===null)return null;switch(n.kind){case`preview`:{let a=n.resourceId,o;", "if(n===null)return null;if(n.kind===`t3x`)return(0,$.jsx)(t3xHost.PanelSurface,{threadRef:r,surface:n,visible:i});switch(n.kind){case`preview`:{let a=n.resourceId,o;"],
  ]),
};

const HOST = "globalThis.t3xHost";
const panelTabsPatch = {
  id: "ui-panel-tabs",
  label: "右侧面板标签页",
  targetRegex: asset("RightPanelTabs"),
  originalHash: "2fc03619055327b73e1dd030dcc6f9b201c4f74ec31e21ae2c84214f24b0bddf",
  marker: "case`t3x`:return",
  apply: apply([
    ["面板标题", "switch(e.kind){case`diff`:return r(b(`Diff`));", `switch(e.kind){case\`t3x\`:return ${HOST}?.panelTitle(e)??\`\`;case\`diff\`:return r(b(\`Diff\`));`],
    ["面板图标", "case`subagents`:{let e;t[14]===", `case\`t3x\`:return ${HOST}?(0,Z.jsx)(${HOST}.PanelIcon,{surface:n}):null;case\`subagents\`:{let e;t[14]===`],
    ["空面板的列表", "onClick:e.onAddSideChat}]:[]],s=o.filter(on)", `onClick:e.onAddSideChat}]:[],...${HOST}?.panelActions(e.t3xEnv,e.t3xKey)??[]],s=o.filter(on)`],
    ["空面板的会话", "s.activeSurfaceId===null?(0,Z.jsx)(nn,{open:s.open??!0,", "s.activeSurfaceId===null?(0,Z.jsx)(nn,{t3xEnv:s.environmentId,t3xKey:s.selectionScope,open:s.open??!0,"],
    ["空面板的依赖", "let Mt;r[137]!==v||", "let Mt;s.activeSurfaceId===null&&r[161].props?.t3xKey!==s.selectionScope||r[137]!==v||"],
    ["添加标签页菜单", "onClick:s.onAddSideChat}]:[]],ce=se.some(gr)", `onClick:s.onAddSideChat}]:[],...${HOST}?.panelActions(s.environmentId,s.selectionScope)??[]],ce=se.some(gr)`],
  ]),
};

// 面板状态：open() 直接收一个标签页对象；写盘时去掉扩展的标签页，也不记进“最近关闭”，卸掉宿主换回官方版不会读到不认识的。
const panelStorePatch = {
  id: "ui-panel-store",
  label: "右侧面板状态",
  targetRegex: asset("PierreEntryIcon"),
  originalHash: "7280dd558f3f53bfb7db113e6c8d9a465fa72607ea9eb56f34453215206a4032",
  marker: "function t3xKeep(",
  apply: apply(
    [
      ["打开面板", "Ym=e=>{switch(e){case`diff`:", "Ym=e=>{if(typeof e==`object`)return e;switch(e){case`diff`:"],
      ["最近关闭", "for(let e of c.map(ih))e.kind===`terminal`||", "for(let e of c.map(ih))e.kind===`t3x`||e.kind===`terminal`||"],
      ["面板写盘", "[[e,{...t,surfaces:t.surfaces.map(ih)}]]", "[[e,t3xKeep({...t,surfaces:t.surfaces.map(ih)})]]"],
    ],
    "function t3xKeep(e){let t=e.surfaces.filter(e=>e.kind!==`t3x`);return t.length===e.surfaces.length?e:{...e,surfaces:t,isOpen:e.isOpen&&t.length>0,activeSurfaceId:t.some(t=>t.id===e.activeSurfaceId)?e.activeSurfaceId:t.at(-1)?.id??null}}\n",
  ),
};

// 时间线：每一行下面、每条消息的按钮行。Nf 是时间线的 context，里面有会话引用。
const timelinePatch = {
  id: "ui-timeline",
  label: "时间线",
  targetRegex: asset("ReadOnlyThreadTimeline"),
  originalHash: "b051ff6d66c49688db5c585b04fa919e60e89da2860341d22c173b2bc5ccf8b0",
  marker: "function t3xRow(",
  apply: apply(
    [
      ["时间线的行", '"data-message-role":d,children:[f,p,m,h,g,_,v,y,b,x,S,C,w,T,E,D]})', '"data-message-role":d,children:[f,p,m,h,g,_,v,y,b,x,S,C,w,T,E,D,(0,Z.jsx)(t3xRow,{row:n})]})'],
      ["agent 消息按钮", "y=(0,Z.jsxs)(`div`,{className:f,children:[p,m,h,g,_,v]})", "y=(0,Z.jsxs)(`div`,{className:f,children:[p,m,h,g,_,(0,Z.jsx)(t3xMessage,{message:i}),v]})"],
      ["agent 消息按钮的依赖", "let y;return t[24]!==f||t[25]!==p||", "let y;return t[31].props?.children[5].props.message!==i||t[24]!==f||t[25]!==p||"],
      ["用户消息按钮", "$_tree:`Copy prompt link`}),icon:kl,variant:`ghost`})]})]}),ze=!j||M?", "$_tree:`Copy prompt link`}),icon:kl,variant:`ghost`}),(0,Z.jsx)(t3xMessage,{message:n.message})]})]}),ze=!j||M?"],
      // 行的缓存只看 id 和各部分有没有变：行对象换了（流式输出）也要更新。和上次画的比，不多占缓存的格子
      ["时间线行的依赖", "let O;return t[38]!==n.id||", "let O;return t[59].props?.children[16].props.row!==n||t[38]!==n.id||"],
    ],
    [
      `function t3xRow(e){let t=(0,$.use)(Nf);return ${HOST}?(0,Z.jsx)(${HOST}.Slot,{name:\`timeline.row\`,thread:t.threadRef??null,row:e.row}):null}`,
      `function t3xMessage(e){let t=(0,$.use)(Nf);return ${HOST}?(0,Z.jsx)(${HOST}.Slot,{name:\`message.actions\`,thread:t.threadRef??null,message:e.message}):null}`,
      "",
    ].join("\n"),
  ),
};

// 围栏代码块：f=语言，d.code=内容，s 且围栏没闭合=还在输出，W4 是这段 Markdown 的 context，里面有会话引用。
const markdownPatch = {
  id: "ui-markdown",
  label: "Markdown",
  targetRegex: asset("ChatMarkdown"),
  originalHash: "b8db81359a4d423979db605cd63ed20a75df789987c67925bfa54a351f4d7eff",
  marker: "t3xNative",
  apply: apply([
    ["代码块", "return f===`mermaid`?(0,Y.jsx)(jy,", "let t3xNative=f===`mermaid`?(0,Y.jsx)(jy,"],
    [
      "代码块结尾",
      "onRunShellCommand:c&&!s&&fv(e,u,d.code)?c:void 0,isStreaming:s,children:m})}};function $4(e)",
      `onRunShellCommand:c&&!s&&fv(e,u,d.code)?c:void 0,isStreaming:s,children:m});return ${HOST}?(0,Y.jsx)(${HOST}.CodeBlock,{language:f,code:d.code,streaming:s&&!fv(e,u,d.code),native:t3xNative,thread:(0,X.use)(W4).threadRef}):t3xNative}};function $4(e)`,
    ],
  ]),
};

const uiPatches = [mainUiPatch, chatUiPatch, panelTabsPatch, panelStorePatch, timelinePatch, markdownPatch];

module.exports = { uiPatches };
