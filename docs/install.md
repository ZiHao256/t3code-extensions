[← 返回 README](../README.md) · **简体中文** | [English](install.en.md)

# 安装与更新

需要：`/Applications/T3 Code (Beta).app` 是官方 0.1.18（其他版本看 [README 里的对照表](../README.md#快速开始)），Node.js 22 以上。Windows、Linux 见文末（[Windows](#windows)、[Linux](#linux)）。

## 让 agent 安装

把下面的提示词发给 Claude Code、Codex 等 coding agent：

```text
帮我在这台 Mac 上安装 T3 Code Extensions（https://github.com/ZiHao256/t3code-extensions）。
1. 检查前提：/Applications/T3 Code (Beta).app 存在，读出它 Contents/Info.plist 里的 CFBundleShortVersionString；node -v 是 22 以上。
2. 按这个仓库 README 里的对照表选版本：T3 Code 0.1.18 用最新的 Release，0.1.17 用 v0.15.0 标签，0.1.16 用 v0.13.0 标签，0.1.15 用 v0.12.1 标签，0.1.14 用 v0.11.1 标签，0.1.13 用 v0.10.0 标签，0.1.12 用 v0.5.0 标签，0.1.11 用 v0.1.0 标签；其他版本停下来告诉我，不要安装。
3. 放到 ~/t3code-extensions（已经存在就先问我怎么处理）：最新的 Release 下载 https://github.com/ZiHao256/t3code-extensions/releases/latest/download/t3code-extensions.tar.gz 解压到家目录，旧版本 clone 仓库并切到对应标签。在里面运行 npm test，失败就停下把输出给我。
4. 问我要“和官方版共用数据”还是“独立数据（--isolated，可以和官方版同时开）”。共用数据时先提醒我退出 T3 Code，等我确认后再运行 node install.cjs install（独立数据加 --isolated）。
5. 运行 node install.cjs status，把输出给我，然后打开 ~/Applications/T3 Code Extensions.app。
不要用 sudo，不要修改 /Applications 里的官方应用。
```

## 手动安装

先按 [README](../README.md#快速开始) 下载、解压，再在 `t3code-extensions` 目录里运行需要的那一行（不要整段复制，最后一行是卸载）：

```sh
node install.cjs install             # 和官方版共用 ~/.t3（会话、项目、设置），两者不能同时开
node install.cjs install --isolated  # 独立数据和端口 3775，可以和官方版同时开
node install.cjs status
node install.cjs uninstall           # 先退出应用
```

装好的应用在 `~/Applications/T3 Code Extensions.app`。安装过程：校验官方签名 → 复制 → 打补丁（每个目标文件先核对 0.1.18 的原始哈希，补丁后用 `node --check` 检查语法）→ 更新 asar 完整性值 → 本机重新签名。自动更新会被关掉（否则会换掉打过补丁的文件）。

**更新 T3 Code Extensions**：T3 自己的自动更新关掉了，换成本仓库的更新，用的还是 T3 的更新按钮（侧栏，以及 设置 → 关于 的“版本”一行）。启动约 10 秒后查一次最新 Release（读 github.com 的仓库页和 git 地址，不占 GitHub 接口的访问次数），有新版时按钮会亮起；设置 → 扩展 标题旁也显示状态，可以手动检查：
- 点按钮在 app 里下载新版；「应用程序」里的官方版不是新版针对的 T3 版本时，还要那个版本的官方安装包（标题旁会写“需下载 T3 Code …”）。手上有旧版的官方包（上次下的，或者官方 T3 自己更新时留下的）时只下变了的部分，比如 0.1.15 → 0.1.16 约 124 MB（整包约 253 MB）；拼好或下好的都按官方公布的 sha512 核对。官方包留在 `~/Library/Caches/t3code-extensions`，以后针对同一个 T3 版本的更新直接用，下一个 T3 版本拿它做差量。装的时候校验官方签名后替换官方版。官方版正在运行、比它还新，或者 macOS 不让改（可能弹“已阻止修改 App”，可在 系统设置 → 隐私与安全性 → App 管理 里允许）时不替换，直接用下载的包安装；
- 下载完再点按钮，确认后 app 退出，按原来的方式（有没有 `--isolated`）重装并重新打开，下次启动时提示结果；没装成就还是原来的版本。日志在 `~/Library/Caches/t3code-extensions/update.log`。
- 别的机器在 T3 的“更新 N 台机器”里也能更新这台（0.14.1 起）：用的是同一个更新器，这台下好后由发起的机器确认安装，装完自动重开，以新的 T3 版本重新连上。只换宿主、T3 版本没变的新版要在这台点按钮装；还没适配发起的机器要的 T3 版本时，远程更新会报找不到这个版本；管理员关掉了更新或指定了更新源时照 T3 的跳过；不能远程换到 nightly。Windows 上要下官方安装包，网慢时可能超过 T3 远程更新的 20 分钟上限，可以先在这台点按钮下好，再从别的机器更新。

**从带内置扩展的旧版升级**：退出应用，`node install.cjs uninstall` 后重新 `install`（原来用 `--isolated` 的照样加上；卸载不删数据）。边缘光、推理强度滑条、桌宠不再随宿主分发：
- 以前点“检查更新”装过新版的，还在“已安装”里，版本旧的话点刷新更新；
- 其余的到“浏览”里重新安装，原来的设置和数据还在（别先点“移除”，移除会删掉数据）；
- 以前放在 `local-pets/` 的本机宠物不再并入，到桌宠设置里“添加桌宠”重新上传。

**从 T3 Code Enhancer 切换**：退出 Enhancer 后在旧仓库运行 `node macos.cjs uninstall`（会话在 `~/.t3`，不受影响），再在这里 `node install.cjs install`。两者可以并存，只是共用数据时同一时间只能开一个。

## Windows

只支持 x64。需要官方 T3 Code (Beta) 0.1.18 装在官方安装程序的默认位置 `%LOCALAPPDATA%\Programs\t3code`（装在别处时把那个目录作为 `install` 的最后一个参数）。在 PowerShell 里：

```powershell
node install.cjs install             # 和官方版共用 %USERPROFILE%\.t3，两者不能同时开
node install.cjs install --isolated  # 独立数据（%APPDATA%\t3-extensions-profile）和端口 3775，可以和官方版同时开
node install.cjs status
node install.cjs uninstall           # 先退出应用
```

没装 Node.js 时，可以用官方 T3 自带的运行时代替 `node`：

```powershell
$env:ELECTRON_RUN_AS_NODE = 1
& "$env:LOCALAPPDATA\Programs\t3code\T3 Code (Beta).exe" install.cjs install | Out-Host
```

装好的应用在 `%LOCALAPPDATA%\Programs\T3 Code Extensions`，开始菜单里有「T3 Code Extensions」。安装过程：复制官方版（不带它的卸载程序）→ 校验 exe 的官方签名 → 给 `resources` 里的 `app.asar`、`server.asar` 打补丁（同样先核对原始哈希、检查语法）。Windows 版 Electron 不校验 asar，exe 和它的签名不用动。

和 macOS 版的区别：
- 菜单栏图标（比如菜单栏会话的）在任务栏右下角的通知区域，第一次可能被收进 ^ 溢出区，可以拖到任务栏上；
- 应用内更新（0.9.1 起）也用 T3 的更新按钮。新版针对的 T3 版本和官方版不一样时，要那个版本的官方安装程序：同样差量下载（0.1.14 → 0.1.15 约 283 MB，整包约 394 MB），确认安装时先校验官方签名、在后台静默把官方版升上去，再重装。官方 T3 开着时不升，提示先退出它；官方版比新版针对的还新时没法自动更新。下载、日志（`update.log`）在 `%USERPROFILE%\AppData\Local\t3code-extensions`；
- 0.9.0 没有应用内更新，要手动更新一次：退出应用，在仓库里 `git pull`，然后 `node install.cjs uninstall` 再 `install`（原来用 `--isolated` 的照样加上；卸载不删数据）；
- T3 设置里让后台跑在 WSL 里时，后台扩展不加载（网页里的扩展照常）。

## Linux

支持 x64 和 arm64，X11、Wayland 都行。需要官方 T3 Code (Beta) 0.1.18：官方 deb 装在 `/opt/T3 Code (Beta)` 时直接用；没装时把官方的 `.deb`、`.AppImage` 或解开的目录作为 `install` 的最后一个参数（架构要和本机一致；AppImage 用它自带的 `--appimage-extract` 解开，不用 FUSE）。用桌面用户运行，不要在命令前加 sudo：

```sh
node install.cjs install                                                   # 用 /opt 里的官方版；和官方版共用 ~/.t3，两者不能同时开
node install.cjs install --isolated ~/Downloads/T3-Code-x86_64.AppImage   # 独立数据（~/.config/t3-extensions-profile）和端口 3775，可以和官方版同时开
node install.cjs status
node install.cjs uninstall           # 先退出应用
```

装好的应用在 `~/.local/share/t3code-extensions`，应用菜单里有「T3 Code Extensions」（目录按 XDG 环境变量）。安装过程：复制官方版 → 核对是官方 0.1.18、本机架构 → 给 `app.asar` 打补丁（同样先核对原始哈希、检查语法）。官方的 Linux 包没有能在本机核对的签名：`.deb`、`.AppImage` 按这个仓库记下的官方 sha256 核对，对不上就不解开、不运行；给的是解开的目录时只能靠版本号、架构和补丁的原始哈希。

沙箱：Ubuntu 23.10 起，系统默认不让普通程序建用户命名空间，Chromium 的沙箱要用它。官方 deb 给 `/opt` 里的程序装了一份放行的 AppArmor 配置，复制出来的这份不在那个路径上，所以 `install` 会用 sudo（要输密码）加一份同样的 `/etc/apparmor.d/t3code-extensions-<用户 ID>`，只放行这份安装的程序。安装目录的路径上有别人也能改的目录时不加（别人能把自己的程序换到这个路径上）。没加上（没给密码、没有 sudo 权限），或者配置不在内核里了（比如被手动卸下）时，应用只能关掉沙箱启动，`status` 会提示；再运行一次 `install` 可以重试。`uninstall` 先用 sudo 删掉这份配置再删应用，删不掉时不卸载，可以再运行一次。

和 macOS 版的区别：
- 菜单栏图标在桌面环境的托盘里（GNOME 要装 AppIndicator 扩展）；拿不到图标的位置，小窗开在鼠标旁边；
- 应用内更新也用 T3 的更新按钮。新版针对的 T3 版本和 `/opt` 里的官方版不一样（或者没装 deb）时，要那个版本的官方 AppImage（约 250 MB，Linux 上不做差量下载，下整包），按官方公布的 sha512 核对后用它重装；`/opt` 里的官方版不动，用 apt 更新。下载、日志（`update.log`）在 `~/.cache/t3code-extensions`；
- T3 每次启动都把 `t3code://` 链接（网页登录的回调等）登记给自己，副本和官方版谁最后打开就归谁；卸载时登记在副本上的会删掉，官方版下次启动会登记回去。
