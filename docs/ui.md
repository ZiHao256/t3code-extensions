[← 返回 README](../README.md) · **简体中文** | [English](ui.en.md)

# 界面接口（apiVersion 10）

宿主 0.15.0 起，扩展可以在 T3 的侧栏、标题栏、输入框、消息、时间线、右侧面板里加东西，也可以有自己的整页、命令、快捷键和右键菜单，用的都是 T3 自己的组件。清单里写 `"apiVersion": 10`。

- 完整示例：[examples/ui-tour](../examples/ui-tour)，每个位置和每类接口各用一遍，可以在 设置 → 扩展 → 添加本地扩展 里装上对照。
- 类型定义：[types/t3x.d.ts](../types/t3x.d.ts)，复制到自己的仓库就有补全。

## 界面位置

`host.register(slot, Component, { order? })`，`order` 小的在前，默认 0。同一个位置所有扩展都显示；组件返回 `null` 时不占地方。

| slot | 在哪里 | props |
|---|---|---|
| `app` | 不显示。常驻，换页面也不卸载，适合放监听 | 无 |
| `sidebar.top` | 侧栏顶部，搜索下面，不跟着滚动 | 无 |
| `sidebar.section` | 会话列表上方，跟着滚动；搜索会话时收起 | 无 |
| `sidebar.footer` | 侧栏底部的图标行 | 无 |
| `thread.row` | 侧栏每个会话第一行的右侧 | 会话 |
| `chat.header` | 会话标题栏右侧 | 会话 |
| `composer.banner` | 输入框上方；只显示 `ui.ComposerBanner` | 会话 |
| `composer.toolbar` | 输入框工具条，发送按钮左边 | 会话 |
| `message.actions` | 每条消息下面的按钮行 | 会话 + `message` |
| `timeline.row` | 时间线每一行的下面 | 会话 + `row` |

“会话”是 `environmentId`、`threadId`、`projectId`、`title`。`message` 是 `{ id, role, text, streaming, createdAt, updatedAt, runId }`；`row` 是 `{ id, kind, message }`，声明了 `t3-internals` 的扩展另有 `row.raw`（T3 自己的行对象）。

和会话有关的位置按那个会话的项目判断扩展开没开；侧栏、整页这些和会话无关的，只要扩展在任何一处开着就显示。

- side chat 里也有这些位置。组件里要用输入框或面板时，把收到的会话传过去，比如 `host.composer.insert(text, { thread: props })`，否则作用到主会话。
- `message.actions` 在一条消息上可能画不止一份（连续几条用户消息时），自动生成的消息没有这一行，所以不要在组件里做“每条消息执行一次”的事。

## 整页

```js
host.pages.register({ id: "home", title: () => host.t("首页", "Home"), icon: Bot, Component: Home, Actions: HomeActions, width: "readable" });
host.pages.open("home", { item: "3" }); // 组件收到 params.item
```

地址是 `/ext/<扩展 id>/<页面 id>`。标题栏、内容区宽度（`readable` / `wide` / `expanded` / `full`）由宿主按 T3 的页面排，`Actions` 画在标题栏右侧。`host.pages.useIsOpen(id, params?)` 是 hook，给侧栏入口标选中状态；一个页面有几个入口时用 `params` 区分，如 `useIsOpen("home", { item: "3" })`。

## 右侧面板

```js
host.panels.register({ id: "info", title: "信息", icon: Bot, Component: Info, available: (ctx) => !!ctx.projectId });
host.panels.open("info", { params: { tab: "log" } }); // 默认当前会话，也可以给 thread
```

出现在 T3 右侧面板的“添加标签页”里。组件收到会话、`visible`、`params`。面板标签不跨重启保留。

## 命令、快捷键、右键菜单

```js
host.commands.register({ id: "new", title: "新建", keywords: ["add"], shortcut: "mod+shift+n", when: (ctx) => !!ctx.threadId, run: (ctx) => {} });
host.menus.register("thread", (ctx) => [{ id: "send", label: "交给它", run: (ctx) => {} }]);
```

命令出现在 T3 的命令面板里，按当前会话的项目判断开没开；不在会话里时，扩展在任何一处开着就有。快捷键写成 `mod+shift+n`，`mod` 在 macOS 上是 ⌘、其他系统是 Ctrl；除了 F1–F12，都要带 `mod`、`ctrl` 或 `meta`，免得抢走打字；和 T3 的快捷键重复时 T3 优先。右键菜单的位置是 `"thread"`（侧栏会话、会话标题）和 `"project"`（侧栏项目），插在“删除”那组前面，支持 `children` 子菜单。`run` 抛错时宿主弹提示，不影响 T3。

## 侧栏的会话列表

```js
const off = host.sidebar.hideThreads((thread) => thread.projectId === mine);
```

返回 `true` 的会话不出现在侧栏的会话列表里，适合已经有专门入口的会话。只影响列表：搜索仍能找到，会话本身不变，扩展停用后马上恢复。规则依赖的数据变了，就 `off()` 后重新登记一次。

## 代码块

```js
host.codeBlocks.register(["dot", "graphviz"], ({ code, streaming, native }) => (streaming ? native : h(Graph, { code })));
```

消息里这种语言的围栏代码块交给你画，组件还会收到所在的会话；`native` 是 T3 原来的样子，出错时也退回它。几个扩展认同一种语言时，后启用的优先。

## 组件、提示、输入框、跳转

- `host.ui`：T3 自己的组件，设置面板、整页、对话框里都能用。有按钮、输入框、选择器、开关、菜单、弹出层、对话框、提示、空状态、侧栏行、设置用的 `Section` / `Row` 等，全部名字见类型定义；`host.ui.Icon` 画线条图标（名字见 `host/icons.js`）。宿主 0.17.0 起（apiVersion 11）还有两个按 id 画 T3 图标的：`ProjectIcon({ environmentId, projectId, className, fallback })` 画项目的图标，`ProviderIcon({ environmentId, instanceId, driver, className, fallback })` 画 provider 的标志（认不出实例时按 `driver` 画）；找不到时画 `fallback`，大小用 `className` 定，放在固定深色的界面里时给外层加上 class `dark`。用法和 T3 源码里的同名组件一样（底层是 Base UI）。
- `host.toast({ type, title, description })`：T3 的提示条，`type` 是 `success` / `error` / `warning` / `info`。
- `host.composer.getText()` / `insert(text)` / `setText(text)` / `focus()`：当前会话的输入框。最后一个参数可以给 `{ thread }`，指定 side chat 这类同时开着的会话；那个会话没开着时 `getText` 返回 `null`，其余返回 `false`。agent 正在提问时，输入框里是给它的回答，`setText` 返回 `false`，不改草稿。
- `host.openThread({ environmentId, threadId })`：打开一个会话。

标题这类文字可以给函数（`() => host.t("中文", "English")`），切语言时会重新取。

## 后台推消息给界面

```js
// server.mjs
t3x.handle("state", () => ({ count }));
t3x.emit("changed"); // count 变了
// web.js
React.useEffect(() => host.server.watch("state", "changed", setState), []);
```

要在界面上显示后台的状态就用 `watch(调用名, 事件名, fn)`：先取一次，之后每次收到事件都重新取，旧的不会盖掉新的，后台重启后自己接上。

要逐条收事件（比如日志）就用 `host.server.on(事件名, fn, { onMissed })`。一条最大 256 KB，超过时 `emit` 抛错；没有人听的时候不排队补发；后台重启过，或者积压太多丢了一些时调用 `onMissed`。事件和 `host.server.call` 的结果谁先到不一定，别用后到的 `call` 结果盖掉事件里更新的内容。

## 没有的能力

- 扩展不能替你批准 agent 的权限请求。
- 后台没有对外的 HTTP 路由；需要时自己在后台脚本里起服务。
- 不能给 agent 注册工具；可以在后台脚本里起一个 MCP 服务，再加到 T3 的 MCP 设置里。
