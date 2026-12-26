[← 返回 README](../README.md) · **简体中文** | [English](writing-extensions.en.md)

# 写扩展

```
my-ext/
  plugin.json
  web.js          # 可以是多个文件，按顺序拼接
  styles.css
  assets/…        # 图片等二进制素材
```

```json
{
  "id": "my-ext",
  "apiVersion": 1,
  "name": "我的扩展",
  "version": "1.0.0",
  "description": "…",
  "author": "…",
  "locales": { "en": { "name": "My extension", "description": "…" } },
  "repository": "https://github.com/me/my-ext",
  "permissions": ["ui"],
  "entries": { "web": ["web.js"], "styles": ["styles.css"] },
  "assets": ["assets/icon.webp"]
}
```

`apiVersion`：用到 `host.agent` 的 `useLimits` / `useEnvironments` / `useProviders` / `useLastReply`、`useThreads()` 的 `sideChat` / `parent` / `ownNeeds`、`useUsage()` 的 `summary.providers`，或者 `host.ui` 的 `ProjectIcon` / `ProviderIcon` 写 `11`；用到 `chat.overlay`、`composer.effort` 以外的界面位置，或者 `host.pages` / `panels` / `commands` / `menus` / `codeBlocks` / `sidebar` / `ui` / `toast` / `composer` / `openThread`、`host.server.on` / `watch`、`t3x.emit` 写 `10`；用到 `host.tray` 的 `status`、`icon: { onDark, onLight }` 或 `host.tray.features` 写 `9`；用到 `host.t3` 或 `host.system` 写 `8`；用到 `host.tray`、`host.agent.replies` 或 `host.agent.useUsage` 写 `7`；用到 `host.server` 或后台的 `t3x.handle` / `t3x.lang` 写 `6`；用到 `host.agent` 或 `host.outputs` 写 `5`；带后台脚本（`entries.server`）写 `4`；用到 `host.dom` 或 `host.confirm()` 写 `3`；用到设置面板的 `Input` / `Select` 系列、`host.openSettings()` 或 `host.contextMenu()` 写 `2`；只用其余接口写 `1`。宿主会拒绝安装 apiVersion 比自己新的扩展。

`repository` 可选：扩展的 GitHub 仓库，卡片上的“详情”链接到这里。

`locales` 可选：`name`、`description` 在另一种语言下的版本（`en` 或 `zh`），设置页按 T3 的界面语言显示。

字段尽量和 T3 官方插件草案（[#40222](https://github.com/pingdotgg/t3code/pull/40222) 的 `plugin.json`）对齐，方便以后迁移。不同点：`web.js` 不是 ES 模块，而是作为 `function (host) { … }` 的函数体执行（T3 的 CSP 允许内联脚本，不允许 `eval` 和 `blob:` 模块）；顶层可以 `return` 一个清理函数，停用时调用。

`host` 提供：

| API | 说明 |
|---|---|
| `host.React`、`host.h` | T3 自己的 React 和 `createElement` |
| `host.register(slot, Component)` | 挂到挂载点，返回取消函数 |
| `host.pages`、`host.panels`、`host.commands`、`host.menus`、`host.codeBlocks`、`host.ui`、`host.toast`、`host.composer`、`host.openThread` | 整页、右侧面板、命令和快捷键、右键菜单、代码块、T3 原生组件、提示、输入框、跳转（apiVersion 10），见[界面接口](ui.md) |
| `host.settings(Component)` | 扩展设置面板；props 里的 `ui` 是 T3 原生的 `Section` / `Row` / `Switch` / `Button` / `Input` / `Select` / `SelectTrigger` / `SelectValue` / `SelectPopup` / `SelectItem` |
| `host.storage.get/set/subscribe/use(key, fallback)` | 扩展自己的持久化存储（IndexedDB），`use` 是 React hook。扩展停用后（包括重载、升级、卸载时还没回来的异步操作）`set` 会被拒绝 |
| `host.files.list/text/url(path)` | 扩展包里的文件；`url` 给素材的 data URL |
| `host.style(css)` | 追加样式，停用时自动移除 |
| `host.openSettings()` | 跳到 设置 → 扩展，打开本扩展的设置 |
| `host.contextMenu(items, { x, y })` | 弹出 T3 样式的右键菜单，返回选中项的 `id`（没选是 `null`）。项：`{ id, label, detail?, icon?, checked?, disabled?, separatorBefore?, children? }`，`icon` 只能用 T3 内置的几个名字（如 `settings`） |
| `host.confirm(message, { variant? })` | 弹出 T3 自己的确认框，返回 `Promise<boolean>`（用 `if (await host.confirm(…))`）。`message` 里以问号结尾的那行是标题，其余行是说明；`variant: "destructive"` 时确认按钮是红色 |
| `host.dom.composer()`、`host.dom.modelPicker(target)` | 主聊天视图的输入框外壳；`target` 在主输入框的模型选择器里时返回那个选择器（side chat 里的都不算），否则 `null`。需要找 T3 页面元素时用这里，别自己查 T3 的 DOM：T3 改版时宿主跟着改，扩展不用动 |
| `host.chat.last()` | 最近一次聊天视图的会话状态（设置页里也能拿到 provider 列表） |
| `host.agent` | 用你在 T3 里配置的 agent 开会话、发消息，要声明 `"permissions": ["agent"]`，见下文“让 agent 干活” |
| `host.outputs.dir()`、`host.outputs.read(path)` | 扩展自己的输出目录 `<T3 数据目录>/t3x-out/<id>/`：`dir()` 返回绝对路径（不存在就建），`read("job/sheet.png")` 读里面的文件，不存在是 `null`，否则 `{ bytes, size, modified }`。只读普通文件，路径不能含 `..`、不跟随符号链接、不读硬链接，单个文件最大 32 MB；读的时候文件大小变了（还在写）会抛错，稍后再读 |
| `host.server.call(name, data?)` | 调用本扩展后台用 `t3x.handle(name, fn)` 登记的函数，返回它的结果；只有带后台脚本的扩展有。见下文“后台扩展” |
| `host.tray` | 在菜单栏（Windows 上是任务栏的通知区域，Linux 上是桌面环境的托盘）放一个图标，点开是菜单或扩展自己画的小窗，要声明 `"permissions": ["tray"]`，见下文“菜单栏” |
| `host.t3` | 直接读 T3 自己的数据（会话、环境、设置等的 atom），要声明 `"permissions": ["t3-internals"]`，见下文“T3 内部数据” |
| `host.system` | 系统通知、写剪贴板、用浏览器打开链接，要声明 `"permissions": ["system"]`，见下文“系统能力” |
| `host.lang()`、`host.useLang()` | 当前界面语言：T3 是中文时为 `"zh"`，其他语言都是 `"en"`。`useLang` 是 React hook，切语言时触发重绘 |
| `host.t(中文, 英文)` | 按当前界面语言二选一；在渲染时调用，组件里先调一次 `host.useLang()` |
| `host.onDispose(fn)` | 停用时调用 |

挂载点（侧栏、标题栏、输入框、消息、时间线等 10 个位置见[界面接口](ui.md)，apiVersion 10）：

| slot | 方式 | 组件收到的 props |
|---|---|---|
| `chat.overlay` | 所有扩展都渲染 | `threadKey`、`threadId`（宿主 0.15.0 起）、`awaiting`（`"approval"`/`"input"`/`null`）、`working`、`error`、`runStatus`、`providerInstanceId`、`driver`、`providers`、`model`、`subagents`、`context`（上下文用量：`usedTokens`、`maxTokens`、`usedPercentage`、`autoCompactThreshold`，没有时为 `null`）、`compacting`（正在压缩历史）、`embedded`（side chat 里为真）。弹出到单独窗口的会话（T3 0.1.16 起）不挂这个位置，扩展只跟主窗口的会话视图 |
| `composer.effort` | 最后启用的替换原生档位列表 | `label`、`steps[{id,label,description,isDefault}]`、`activeIndex`、`defaultIndex`、`disabled`、`select(index)` |

`providers`、`subagents`、`context` 是 T3 自己的对象，里面这些字段由宿主保证，T3 改名时宿主负责换回来；没列出的字段跟着 T3 走：

- `providers`：每项的 `instanceId`、`driver`、`displayName`、`enabled`，和 `usageLimits`（读不出时没有）的 `checkedAt`、`windows[]`：`id`、`kind`（`session` / `weekly` / `monthly` / `other`）、`label`、`usedPercent`、`resetsAt`、`windowDurationMins`。只要显示额度时用 `host.agent.useLimits()` 更省事。
- `subagents`：每项的 `id`、`driver`、`model`、`title`、`status`（`idle` / `pending` / `running` / `waiting` / `completed` / `failed` / `cancelled` / `interrupted`）。
- `context`：上面列的四项。

扩展组件出错只影响它自己：overlay 不渲染，`composer.effort` 退回原生列表，错误显示在扩展那一行。颜色请用 T3 的主题变量（`var(--foreground)`、`var(--muted-foreground)`、`var(--border)` 等），`html.dark` 是暗色模式。

## 让 agent 干活

声明 `"apiVersion": 5`、`"permissions": ["agent"]` 的扩展可以用 `host.agent` 让你配置好的 agent 干活，安装确认框和卡片上会标出“Agent”。发消息走 T3 输入框同一条路：会话出现在侧边栏，过程和审批都在会话里看。只针对当前会话所在的环境：

| `host.agent` | 说明 |
|---|---|
| `providers()` | harness（T3 的 provider 实例）：`{ instanceId, driver, name, enabled, status, runtimeModes, models: [{ id, name, isDefault }] }` |
| `useThreads(opts?)` | React hook，当前环境里能看到的会话（宿主 0.8.0 起传 `{ allEnvironments: true }` 给所有环境的）：`{ environmentId, threadId, projectId, title, instanceId, model, runtimeMode, interactionMode, running, lastError, lastRunCompletedAt, archived, needs }`；`needs` 是会话在等你什么：`"approval"`（批准）、`"input"`（回答）或 `null`，宿主 0.5.0 起才有。宿主 0.8.0 起还有：`branch`、`runStatus`（`preparing` / `queued` / `starting` / `running` / `waiting` / `idle` …）、`lastRunStatus`（`completed` / `failed` / `interrupted` …）、`runStartedAt`、`limitResetAt`（撞到用量限额时的恢复时间）、`updatedAt`、`lastVisitedAt`（你上次打开它的时间），时间都是 ISO 字符串或 `null`；`pinned`；和 T3 侧栏排序、分组用的 `createdAt`、`pinOrderKey`、`activeOrderKey`（排序键，没有是 `null`）、`unsettledAt`（取消收尾的时间）、`settled`（你在 T3 里把它收尾了）、`snoozedUntil`（稍后提醒到什么时候）、`child`（子代理、侧聊、工作流步骤，或者从还在的会话委派出来的；T3 侧栏不列它们）。宿主 0.17.0 起（apiVersion 11）还有：`sideChat`（是不是侧聊）、`parent`（从哪个会话开出来或委派出来的，`{ environmentId, threadId }` 或 `null`）、`ownNeeds`（会话自己在等你什么；`needs` 还算上它的子会话） |
| `useProjects(opts?)` | React hook，当前环境里的项目（`{ allEnvironments: true }` 给所有环境的）：`{ environmentId, projectId, title, scratch }`，`scratch` 是“无项目” |
| `useEnvironments()` | React hook，T3 里登记的环境（宿主 0.17.0 起，apiVersion 11）：`[{ environmentId, name, primary }]`，`primary` 是本机那个，排在最前，其余按名字 |
| `useProviders()` | React hook，所有环境的 harness（宿主 0.17.0 起，apiVersion 11）：每项是 `providers()` 的内容加上 `environmentId` |
| `useSend()` | React hook，返回 `send(req)`：`req.target` 是 `{ threadId }`（已有会话，用它自己的 harness 和运行模式，排在正在跑的那轮后面）或 `{ newThread: { projectId, title } }`；另有 `instanceId`、`model`、`runtimeMode`（`approval-required` / `auto-accept-edits` / `auto` / `full-access`，新会话用，要在这个 harness 的 `runtimeModes` 里）、`text`、`images?: [{ name, dataUrl }]`（PNG / JPEG / WebP / GIF，最多 8 张、每张 10 MB）。返回 `Promise<{ environmentId, threadId }>`，T3 不接受、渲染后切了环境或扩展已停用时抛错 |
| `replies(threads)` | 会话最后一条说完的 agent 回复（宿主 0.8.0 起，apiVersion 7）：传 `useThreads()` 给的会话，返回 `Promise<{ [threadId]: { text, at } }>`，`text` 最多 2000 字，`at` 是 ISO 时间。只读得到本机环境的会话；远程环境的、已删除的、还没有回复的不在结果里 |
| `useLastReply(thread)` | React hook，一个会话最后一条说完的 agent 回复（宿主 0.17.0 起，apiVersion 11）：`{ text, at }`（`text` 最多 2000 字），还没读出来、没有回复是 `null`。其他环境的会话也读得到。挂着的时候 T3 会一直拉这个会话的详情，所以只给正在看的那个会话用，不看时传 `null`；一次要很多本机会话的回复用 `replies()` |
| `useUsage(range, { environmentIds? })` | React hook，T3 用量页的那份数据（宿主 0.8.0 起，apiVersion 7）：`range` 是 `"24h"` / `"7d"` / `"30d"` / `"90d"`。不给 `environmentIds` 时查当前会话所在的环境；给了（宿主 0.8.0 起，apiVersion 8）就查这些环境，照 T3 用量页的规则合并（几个环境扫到同一份记录时只算一次，`sources` 每个 provider 一项），有环境还在读时 `refreshing` 为真，读不出的环境略过，全都读不出才是 `"error"`。返回 `{ status, refreshing, summary, error }`，`status` 是 `"loading"` / `"ready"` / `"error"` / `"unavailable"`（还不知道是哪个环境）。查询和 T3 用量页一样带上 T3 设置里这个环境的模型过滤。`summary` 是 `{ sinceDay, untilDay, sinceTime, untilTime, timeZone, readAt, buckets, sources, providers }`：24h 的 `sinceTime` / `untilTime` 是查询的时间窗（每 5 分钟往前挪一次，`untilTime` 不含），桶从 `sinceTime` 起每 60 分钟一个；其余范围这两个是 `null`。每个 bucket 是一天（24h 是一小时，带 `hourStart`）、一个 provider（`claude` / `codex` / `grok` / `cursor` / `opencode` / `antigravity` / `pi` / `muse` / `githubCopilot`）、一个模型的合计：`uncachedInput`、`cacheRead`、`cacheWrite`、`output`、`reasoning`（token），`costUsd`、`cacheSavingsUsd`（按 T3 里设的价格估算），`sessions`（这个桶里的会话数，同一个会话会出现在几个桶里，不能相加），`unpriced`（有没有没价格的记录）。`sources` 是读到的用量来源 `{ provider, status, distinctSessions }`，会话总数用 `status` 不是 `"missing"` 的来源的 `distinctSessions` 相加。`providers`（宿主 0.17.0 起，apiVersion 11）是 T3 用量页给每个 provider 的名字和颜色：`{ [provider]: { name, color, driver } }`，`color` 是 CSS 颜色，有的会引用 T3 的主题变量，固定深色或浅色的界面要在自己的根元素上把 `--foreground`、`--contrast-foreground`、`--muted-foreground`、`--background` 定好；`driver` 可以交给 `host.ui.ProviderIcon` |
| `useLimits({ environmentIds? })` | React hook，T3 用量页「限制」那一页的数据（宿主 0.17.0 起，apiVersion 11），几个账号怎么合成一条、快慢怎么算都和 T3 一样。`environmentIds` 同 `useUsage`。返回 `{ showUsed, groups, notices }`：`showUsed` 是你在 T3 里选了“显示已用”；`groups` 一个 provider 一组 `{ id, driver, name, color, windows }`（`color` 同 `useUsage` 的；自己配的 HTTP 额度来源一个账号一组，`driver` 是 `null`）；`windows` 是 5 小时、每周这些时间窗 `{ id, kind, label, usedPercent, remainingPercent, pace, refill, accounts }`，`pace` 是 `"ahead"`（用得比时间快）/ `"on"` / `"under"` / `null`，`refill` 是几个账号合在一起时下一次能恢复多少 `{ at, percent }`；`accounts` 是这条里的各个账号 `{ id, name, plan, usedPercent, remainingPercent, resetsAt, timeLeftPercent, resetCredits, zeroCap }`，`zeroCap` 是花费上限设成了 0；`label`、`refill`、`plan`、`resetsAt`、`timeLeftPercent` 不知道时是 `null`；账号的 `id` 只在这次打开 T3 期间不变，不要存下来。`notices` 是读不出额度的说明文字。邮箱都换成首字母（`zoe@example.com` 是 `ZE`），额度来源的地址不给 |
| `open({ environmentId, threadId })` | 跳到这个会话 |

生成文件的活：先用 `host.outputs.dir()` 拿到输出目录，在消息里让 agent 写到那里，再用 `host.outputs.read()` 读回来（可以轮询一个 agent 最后写的结果文件）。agent 在沙箱里时写这个目录可能要你在会话里批准。输出目录在运行桌面应用的这台机器上，所以要用本机环境里的 agent；远程环境的 agent 写的是远程机器上的同名路径，这里读不到。卸载扩展时输出目录一起删。

## 菜单栏

声明 `"apiVersion": 7`、`"permissions": ["tray"]` 的扩展可以用 `host.tray` 在 macOS 菜单栏放一个图标（宿主 0.8.0 起；0.9.0 起 Windows 上放在任务栏的通知区域，0.10.0 起 Linux 上放在桌面环境的托盘里，用法一样），安装确认框和卡片上会标出“菜单栏”。点开可以是原生菜单（`items`），也可以是扩展自己用 React 画的弹出小窗（`popover`）。每个扩展一个图标；扩展停用、卸载，或者 T3 窗口关掉、重载时自动去掉：

| `host.tray` | 说明 |
|---|---|
| `set({ title?, tooltip?, icon?, template?, status?, items?, popover? })` | 显示或更新图标。`icon` 是扩展包 `assets` 里的 PNG 路径，或者扩展自己画的 PNG data URL，文件最大 64 KB，宽最多 512、高最多 64 像素；也可以给 `{ onDark, onLight }` 两张（apiVersion 9），宿主按图标所在区域的深浅挑一张。`template` 默认 `true`：单色图，宿主按平台着色；彩色图要写 `false`。`status` 是 `{ color: "#rrggbb", text? }`（apiVersion 9，`text` 最多 40 字，要和 `icon` 一起用），宿主按平台画状态点和状态文字，不给或 `null` 是没有状态。`title` 是图标旁边的文字（最多 40 字），`title` 和 `icon` 至少要有一个。`tooltip` 是悬停说明（最多 1000 字）。`items` 最多 60 项：`{ id, label, detail?, tooltip?, disabled?, separatorBefore? }`，`detail` 是第二行小字，`tooltip` 是悬停说明（最多 1000 字），`disabled` 的项可以当分组标题。`popover` 是 `{ width, height }`（宽 240–560、高 60–760），有它时点图标开关小窗、右键弹 `items` 的菜单；没有时点开就是菜单。小窗大小以最近一次 `set` 或 `resize` 为准，所以每次 `set` 都要带上当前大小 |
| `Popover` | 组件：`h(host.tray.Popover, null, 内容)` 把内容画进小窗。内容还在 T3 的 React 树里，hooks、`host.agent` 照常用。小窗照搬 T3 窗口的样式表和主题（深浅色），页面背景透明，圆角、边框、背景色由扩展自己画；还没 `set` 过 `popover` 时什么都不画。小窗里的内容出错时只有小窗换成一句提示，图标照常，关掉再点开会重试（宿主 0.16.0 起）。小窗收起时也照常排版（打开时大小已经对了），所以里面不要放一直在动的动画。macOS 上每次点图标都换一个新窗口，内容会重新挂载：要跨开关保留的状态（滚动位置、选中的标签页等）放在 `Popover` 外面的组件里 |
| `usePopover()` | React hook：`{ open, close({ focusWindow? }), resize({ width, height }) }`。`open` 是小窗现在是否打开；`close({ focusWindow: true })` 收起后把 T3 窗口提到前面（打开会话时用）。小窗失焦或按 Esc 会收起（扩展处理了 Esc 并 `preventDefault` 时不收） |
| `onSelect(fn)` | 点菜单项时先把 T3 窗口提到前面，再调 `fn(itemId)`。返回取消函数，停用时自动取消 |
| `clear()` | 去掉图标和小窗 |
| `features` | 这个平台上图标怎么显示（apiVersion 9）：`{ platform: "macos" \| "windows" \| "linux", inlineText }`。`inlineText` 为 `false` 时 `title`、`status.text` 不显示在图标旁边，要紧的信息放进小窗或菜单。不是桌面版时是 `null` |

各平台上的样子（宿主按平台画，扩展不用分开写）：
- macOS：图标在菜单栏，按 2x 图显示（高 36 像素显示成 18 点），`title` 在图标右边；`status` 是图标右下角的状态点，`text` 是旁边同色的胶囊。小窗开在图标下面。
- Windows：图标在任务栏的通知区域（可能先被收进 ^ 溢出区），按屏幕缩放画成 16 像素 × 缩放的方块：宽图取左边一块，单色图按任务栏深浅涂白或黑，`status` 是右下角的状态点。图标旁边放不下字：`status.text`（没有时是 `title`）放到悬停说明的第一行。小窗开在任务栏那一边，图标在溢出区里时开在鼠标旁边。
- Linux：图标在桌面环境的托盘里（GNOME 要装 AppIndicator 扩展），和 Windows 一样画成方块（32 像素，由托盘缩到面板的大小），单色图按深色面板涂白；`status.text`（没有时是 `title`）放到悬停说明。拿不到图标的位置，小窗开在鼠标旁边。

小窗里的键盘事件在小窗自己的 `document` 上（用组件里元素的 `ownerDocument` 拿到）。菜单栏只在窗口里的宿主活着时更新：T3 窗口关掉后图标也跟着去掉，重新打开窗口时扩展再 `set` 一次（Windows、Linux 上打开了 T3 的「在托盘中继续运行」时，关窗只是藏起来，图标还在）。

## T3 内部数据

声明 `"apiVersion": 8`、`"permissions": ["t3-internals"]` 的扩展可以用 `host.t3` 直接读 T3 自己的 atom（宿主 0.8.0 起），安装确认框和卡片上会标出“T3 数据”。宿主整理过的接口（`host.agent` 等）没有的数据从这里拿，不用等宿主加接口。宿主只给读的方法、不给 `set`，写操作照旧用整理过的接口；但只读是约定，不是隔离：拿到的是 T3 自己的对象（比如 `presentationsAtom` 的值是 T3 缓存的那个 `Map`），不要改它们，也不要把自己造的 atom 交给 `get` / `subscribe`。

| `host.t3` | 说明 |
|---|---|
| `atoms` | T3 的几组 atom，原样交出（外层冻结，里面是 T3 自己的对象）：`server`（各环境后台数据：`configValueAtom(env)`、`settingsValueAtom(env)`、`usageSummary(…)` 等），`threads`（`threadShellAtom`、`hiddenThreadKeysAtom` 等），`threadState(环境 id, 会话 id)`（会话详情的 atom，T3 打开会话时读的那个：值是 `Result`，成功时 `value` 是 `{ status, data, error }`，`data` 是 `Option`，`Some` 时 `value.messages` 是 `[{ id, role, text, runId, updatedAt, … }]`。订阅它会让 T3 去拉这个会话的详情，用完就取消），`threadStatus`（会话数据的同步状态：`statusAtom`、`quietThreadAtom`），`shells`（环境后台的 shell 状态 `stateValueAtom(env)`），`environments`（`providersByEnvironmentAtom`：`Map<环境 id, provider 列表>`，额度在每个 provider 的 `usageLimits` 里；`presentationsAtom`：`Map<环境 id, { entry: { target: { _tag, label } }, connection: { phase }, serverConfig }>`，`target._tag` 是 `"PrimaryConnectionTarget"` 的是本机环境），`catalog`（`catalogValueAtom`：已登记的环境）。不交出会话连接那组：里面有远程环境的访问令牌 |
| `get(atom)` | atom 现在的值；扩展停用后调用会抛错 |
| `subscribe(atom, fn)` | 值变了调 `fn()`，返回取消函数；扩展停用时自动取消 |
| `useAtom(atom)` | React hook：订阅 atom 的值，`atom` 是 `null` 时返回 `undefined` |

这些是 T3 压缩代码里的内部对象，结构跟着 T3 版本走：宿主只保证在它针对的 T3 版本（README 里的对照表）上交出的是上面这几组，组里每个 atom 的值是什么形状要自己看 T3 的代码。T3 更新后可能要跟着改；能用整理过的接口时优先用整理过的接口。

## T3 升级后扩展要不要改

T3 每次升级，要改的应该只有宿主。能做到什么程度，看扩展用的是哪一类接口：

| 用的东西 | T3 升级后 |
|---|---|
| 宿主整理过的接口：本文和[界面接口](ui.md)里除下面两行以外的全部 | 不用改，宿主负责跟上。T3 自己去掉或重做了某个功能时，对应的接口可能变成空的或用不了 |
| T3 的东西原样交出：`host.ui` 里 T3 组件的参数，`chat.overlay` 和 `host.chat.last()` 的 `providers`、`subagents`、`context` 里上文没列出的字段 | 名字和入口由宿主保证，里面的参数和字段跟着 T3，多数时候不用改 |
| 不保证的：`host.t3`、`row.raw`，以及绕过宿主的做法（自己 `import("/assets/…")`、扫描 T3 的模块、按类名或 `data-*` 找 T3 的页面元素、直接连 T3 后台的 WebSocket 或数据库） | 随时可能坏，要自己跟着改 |

不要自己 `import("/assets/<文件名>.js")`：文件名带哈希、导出名是压缩后的字母，T3 每个版本都会变，扩展就得每个版本都发一次更新。缺什么接口，到[宿主仓库](https://github.com/ZiHao256/t3code-extensions/issues)提。

## 系统能力

声明 `"apiVersion": 8`、`"permissions": ["system"]` 的扩展可以用 `host.system`（宿主 0.8.0 起），安装确认框和卡片上会标出“系统”：

| `host.system` | 说明 |
|---|---|
| `notify({ title, body?, silent?, onClick? })` | 发一条系统通知（`title` 最多 200 字，`body` 最多 2000 字），返回 `Promise<关掉它的函数>`。用的是 T3 自己发完成提醒的那套：点通知先把 T3 窗口提到前面，再调 `onClick()`（可以是 async，出错记在控制台）。没授权时先请求，被拒绝时抛错；系统设置里关掉了 T3 Code Extensions 的通知时不会显示。扩展停用时关掉它发的通知 |
| `copy(text)` | 把文字写进系统剪贴板（走主进程，T3 窗口不在前台、比如在菜单栏小窗里点时也能写） |
| `openExternal(url)` | 用默认浏览器打开链接；只收 `http`、`https`，打不开时抛错 |

## 后台扩展

`entries.server` 指向一个 `.mjs` 文件时，它会在 T3 后台（Node）里运行，以你的用户权限读写文件、运行程序；清单要声明 `"apiVersion": 4` 和 `"permissions": ["server"]`，安装确认框和卡片上会标出“后台”。后台脚本是单个 ES 模块（不能 import 扩展包里的其他文件），导出 `activate(t3x)`，可以返回停用时调用的清理函数。停用后再启用同一版本时，`activate` 会在同一个模块实例上再调用一次（模块顶层状态还在），10 秒内没激活完算加载失败：

```js
export function activate(t3x) {
  t3x.usage.registerSource({
    driver: "antigravity",
    read: async (ctx) => ({ windows: [{ id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 12.5, resetsAt: "2026-12-01T00:00:00Z", windowDurationMins: 10080 }] }),
  });
}
```

| `t3x` | 说明 |
|---|---|
| `id`、`version` | 扩展的 id 和版本 |
| `dataDir` | 扩展自己的数据目录（不保证已存在）；卸载扩展时整个删掉，停用和升级时保留 |
| `log(...args)` | 写进 T3 后台日志 |
| `lang()` | 当前界面语言，`"zh"` 或 `"en"`（同 `host.lang()`），切换后下一次调用就是新值 |
| `emit(event, data)` | 推一个事件给窗口里的 `host.server.on(event, fn)`（apiVersion 10），见[界面接口](ui.md#后台推消息给界面) |
| `handle(name, fn)` | 处理窗口里 `host.server.call(name, data)`：`fn(data)` 的返回值（可以是 Promise）就是调用结果，抛错时窗口那边收到同样的说明。返回取消函数，停用时自动撤掉 |
| `usage.registerSource({ driver, read })` | 接手某个 provider 的额度读取，目前只支持 `antigravity`。T3 0.1.14 起自己也用官方 CLI 的 `agy usage` 读（CLI 要 1.5.22 以上，0.1.15 起优先用 PATH 里的 `agy`）；0.1.15 起用户没允许 T3 读额度时，T3 不读，也不会调用登记的 `read(ctx)`（扩展自己另外去读的不受这个限制）；有扩展接手时，用 Google 登录（`authMethod` 是 `oauth-*`）、登录文件 `antigravity-acp/antigravity-oauth-token` 在的实例交给扩展读，其他实例照 T3 自己读（0.1.17 的 T3 只认登录文件：把它复制到临时目录里跑 CLI，不读钥匙串，没有登录文件的实例显示需要登录；T3 改用 unified 登录的实例，即有 `antigravity-oauth-token-unified-session` 且没把 `AGY_UNIFIED_LOGIN` 设成别的值，也由 T3 读）。交给扩展读时宿主照 T3 的做法先删掉 0.1.16 留在 `usage-home` 里的登录副本，读完核对登录文件，变了（换了账号，或者扩展跑的 CLI 刷新了 token）丢掉结果重读一次。`read(ctx)` 的结果显示在 T3 原生的额度面板里；什么时候读、出错后面板怎么显示、额度用完挡哪些模型都照 T3 原样，其中挡哪些模型由 T3 按窗口 `id` 判断，所以 `id` 要和 T3 自己读到的窗口用同一套（比如 `gemini-weekly`、`3p-5h`）。扩展启用、停用、升级，或者调用返回的撤销函数交回 T3 时，T3 作废正在进行的读取、马上重读；读到一半来源换了的结果作废，按现在的来源再读。新结果出来之前面板保留上一次的额度，新来源读取失败时也照 T3 的规则保留。启用的后台扩展没加载起来不算接手（原因显示在扩展卡片上），由 T3 自己读。`ctx`：`instanceId`、`profileDirectory`（T3 给这个实例的配置目录）、`authMethod`、`executablePath`（T3 解析出的 CLI 路径，没找到时是 `undefined`）、`environment`。返回 `{ windows: [{ id, label, kind: "session"/"weekly"/"monthly"/"other", usedPercent, resetsAt?, windowDurationMins? }] }`，出错就抛（消息显示在面板里），60 秒没结果算失败。超时只是不再等：扩展的 `read` 停不下来，可能还在跑，下一次读取会和它同时进行，扩展要自己处理并发。同一个 provider 只能由一个扩展接手 |

窗口和后台之间用 `host.server.call` ↔ `t3x.handle` 通信，扩展的设置、状态、按钮都可以自己做，不用等宿主加接口：

```js
// server.mjs
export function activate(t3x) {
  let hidden = [];
  t3x.handle("setHidden", (ids) => (hidden = ids));
  t3x.handle("status", () => ({ hidden, lang: t3x.lang() }));
}
// web.js（设置面板里）
const status = await host.server.call("status");
```

参数和结果只能是 JSON（参数最大 256 KB，结果最大 4 MB），50 秒没结果算失败。扩展 id 由宿主按调用方填，只能调到自己的后台。通道是 T3 后台在 `<T3 数据目录>/t3x-server/rpc.sock` 上开的本地 socket，目录只有你的用户能进。

启用、停用、升级后台扩展时，窗口把代码交给 Electron 主进程，写到 `<T3 数据目录>/t3x-server/`，T3 后台发现变化后重新加载（不用重启）。只有本应用启动的 T3 后台会加载它们：用官方 T3 Code 打开同一份数据时，后台扩展不运行，不影响官方版。

后台权限不是界面扩展的“上限”：界面扩展和宿主同在 T3 的窗口里，本来就能调用 T3 自己的接口（包括开终端、往终端里输入），一样能以你的权限运行程序。确认框里的“后台”提示是说明它会做什么，不是隔离。
