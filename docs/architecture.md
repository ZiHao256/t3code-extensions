[← 返回 README](../README.md) · **简体中文** | [English](architecture.en.md)

# 原理与限制

- 界面补丁只开三个口子：聊天视图把会话状态交给 `chat.overlay`；推理档位列表交给 `composer.effort`；设置里加一个“扩展”页（路由表、导航分组和名字、导航图标各改一处，页面组件追加在外观设置页模块里，顶部沿用 T3 的项目/环境作用域选择）。宿主运行时追加在 T3 的 `ThreadRouteView` 模块末尾（聊天视图所在，`_chat` 静态导入它；见 `lib/patch.cjs`、`host/`）。
- `host.agent` 用的是这个模块顶层导入的 T3 会话命令（`startTurn`，输入框发送用的那个）和会话、项目列表 hook，测试会核对它们真是这些东西。
- 后台扩展另有四处补丁（`lib/patch-server.cjs`）：preload 给主窗口一个只能领一次的入口（宿主先领走，界面扩展拿不到；同步后台脚本、读扩展输出目录都经过它）；主进程校验并落盘后台脚本；T3 后台加载它们，并在 Antigravity provider 里接回额度读取（T3 0.1.13 删掉了自己的读取，补丁照 0.1.12 的做法：只在有扩展接手时读，健康检查通过、会话开始时读，不挡这两件事，一次只读一个；登录、登出时作废正在读的结果）；最后一处改在 `runtimeLayer` 里：在 T3 所有 provider 共用的 managed provider 里加一个开关，T3 原本只让健康检查的结果改已发布的额度，Antigravity 打开这个开关后，只要有额度要显示或要清掉，额度就和登录状态、模型列表在同一次发布里更新，不用等正在跑的健康检查（没装额度扩展时照 T3 原样发布）；同时在 `ProviderRegistry` 合并上次保存的模型列表后再重算 Antigravity 窗口的 `modelIds`。别的 provider 不打开、也不受影响。测试用官方 app 里真的 provider、managed provider 和 `ProviderRegistry` 跑这些时序。
- 界面语言跟着 T3：T3 的原文是英文，中文由它的翻译函数在渲染时查表。导航和搜索里的“Extensions / 扩展”靠在这个翻译函数入口补了一处；扩展页和扩展自己按 `<html lang>` 选中文或英文，其他语言显示英文。
- 依赖 0.1.13 压缩代码里的变量名，T3 一更新就要重新适配（扩展不用改，只改这个仓库）；补丁前会核对原始文件哈希，对不上直接拒绝安装，不会装出一个坏掉的应用。
- macOS 本机 ad-hoc 签名，没有官方签名和公证，也没有 Hardened Runtime：官方的 entitlements 依赖官方描述文件，ad-hoc 签名带上它们反而启动不了。
- macOS 主程序换成自己的 Mach-O UUID（由 bundle id 推出，重装、更新都不变）：macOS 的本地网络权限除了签名还看主程序 UUID（[TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)）。实测和官方版同一个 UUID 时，应用里的终端和 agent 连局域网会被静默拦截，也不弹授权框；换成自己的 UUID 后会弹框，之后更新（签名变了、UUID 不变）授权沿用。
- macOS 的 `--isolated` 副本和官方版注册的是同一个 `t3code://` 链接。两者同时开着时，T3 Connect 等网页登录的回调可能被另一个应用接走，这时先关掉另一个再登录。
- T3 官方正在做插件系统（实验 PR，尚未合并）。合并后计划把这些扩展迁成官方插件，这个宿主就可以退役。

- Linux（x64 / arm64，X11 / Wayland）复用同一套核对哈希的 asar 补丁。`lib/linux.cjs` 复制解开的 Electron 目录、解包 AppImage，或用 Node 读取 Debian ar 容器后交给系统 tar 解包。应用、桌面入口、数据和更新缓存遵循 XDG，不需要 root 或 npm 依赖。
- Linux 更新先构建新版，再替换用户目录里的应用；回滚失败时保留旧版，不改 `/opt`。独立模式隔离 Electron 目录、`T3CODE_HOME` 和端口，桌面入口不注册 URL 协议。托盘有可见的后备图标，小窗兼容缺失的边界和工作区接口；托盘支持和 Wayland 的窗口位置取决于桌面环境。
