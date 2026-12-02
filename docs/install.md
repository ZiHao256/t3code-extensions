[← 返回 README](../README.md) · **简体中文** | [English](install.en.md)

# 安装与更新

需要：macOS 或 Linux 桌面（x64 / arm64，X11 / Wayland），官方 T3 Code 0.1.13（其他版本看 [README 里的对照表](../README.md#快速开始)），Node.js 22 以上。

## 让 agent 安装

把下面的提示词发给 Claude Code、Codex 等 coding agent：

```text
帮我在这台 macOS / Linux 桌面上安装 T3 Code Extensions（https://github.com/ZiHao256/t3code-extensions）。
1. 检查 node -v 是 22 以上。macOS 检查 /Applications/T3 Code (Beta).app 的版本；Linux 找到对应架构的官方 .deb、.AppImage 或 /opt/T3 Code (Beta)，按下文安装。
2. 按这个仓库 README 里的对照表选版本：T3 Code 0.1.13 用 main 分支，0.1.12 用 v0.5.0 标签，0.1.11 用 v0.1.0 标签；其他版本停下来告诉我，不要安装。
3. 把仓库 clone 到 ~/t3code-extensions（已存在就更新到对应版本），在里面运行 npm test，失败就停下把输出给我。
4. 问我要“和官方版共用数据”还是“独立数据（--isolated，可以和官方版同时开）”。共用数据时先提醒我退出 T3 Code，等我确认后再运行 node install.cjs install（独立数据加 --isolated）。
5. 运行 node install.cjs status，把输出给我，然后启动应用（macOS 打开 ~/Applications/T3 Code Extensions.app，Linux 用 status 打印的启动命令）。
不要用 sudo，不要修改 /Applications 或 /opt 里的官方应用。
```

## 手动安装

```sh
node install.cjs install             # 和官方版共用 ~/.t3（会话、项目、设置），两者不能同时开
node install.cjs install --isolated  # 独立数据和端口 3775，可以和官方版同时开
node install.cjs status
node install.cjs uninstall           # 先退出应用
```

**macOS**：装好的应用在 `~/Applications/T3 Code Extensions.app`。安装过程：校验官方签名 → 复制 → 打补丁（每个目标文件先核对 0.1.13 的原始哈希，补丁后用 `node --check` 检查语法）→ 更新 asar 完整性值 → 本机重新签名。自动更新会被关掉（否则会换掉打过补丁的文件）。

## Linux 桌面

以桌面用户运行，不要 sudo。需要系统 `tar` 和包对应的解压器（`xz`、`gzip` 或 `zstd`）；不需要 `dpkg-deb`、binutils 或 npm 依赖。AppImage 通过 `--appimage-extract` 解包，不需要 FUSE；包的架构要与本机一致。

```sh
node install.cjs install "/opt/T3 Code (Beta)"
node install.cjs install --isolated ~/Downloads/T3-Code-0.1.13-amd64.deb
node install.cjs install --isolated ~/Downloads/T3-Code-x86_64.AppImage
```

以上三种来源任选一种。省略来源时先找 `/opt/T3 Code (Beta)/resources/app.asar`，再扫描 `~/Applications`、`~/.local/bin`、`~/Downloads` 下的 `T3-Code*.AppImage`（不区分大小写）。只有一个匹配才安装；没有或有多个时需传入路径。也接受解开的目录或包含 `squashfs-root/t3code` 的目录。安装前读取 asar 的 `package.json`，核对名称、版本及补丁目标的原始哈希。

| 内容 | 默认路径 | 环境变量 |
|---|---|---|
| 应用与 `launch.sh` | `~/.local/share/t3code-extensions` | `XDG_DATA_HOME` |
| 应用菜单入口 | `~/.local/share/applications/t3code-extensions.desktop` | `XDG_DATA_HOME` |
| 独立数据 | `~/.config/t3-extensions-profile` | `XDG_CONFIG_HOME` |
| 更新缓存与日志 | `~/.cache/t3code-extensions` | `XDG_CACHE_HOME` |

空白 XDG 值按默认值处理。共用模式沿用 `~/.t3`，不能与官方版同时运行；独立模式的 T3 数据在 `t3-home/`，Electron 数据在 `electron/`，端口默认 3775（可通过 `T3CODE_PORT` 改）。独立模式不注册 `t3code://` / `t3code-dev://`，网页登录回调仍交给官方版。卸载只删除应用和桌面入口，保留用户数据。

启动器保留 Electron 的 X11 / Wayland 选择，可传 `--ozone-platform=x11` 或 `--ozone-platform=wayland`。没有显式 `--sandbox` / `--no-sandbox` 时，用 `unshare -Ur true` 探测用户命名空间；不可用（或没有 `unshare`）时加 `--no-sandbox`，此时 Chromium 沙箱关闭。复制出的非 SUID `chrome-sandbox` 会被删除。托盘需要桌面环境支持 StatusNotifier / AppIndicator；GNOME 通常需要 AppIndicator 扩展。Wayland 不提供托盘边界时，小窗按鼠标所在屏幕的工作区摆放；最终位置仍受合成器控制。

Linux 更新下载对应架构的官方 `.deb`，或复用 `/opt/T3 Code (Beta)` 的匹配版本；官方目录不改。新版先完整构建，再替换用户目录里的应用，失败时回滚。日志和 `update-result.json` 在上表的缓存目录；回滚失败时保留 `work-*/t3code-extensions.previous`，错误信息会给出路径。

**更新 T3 Code Extensions**：T3 自己的自动更新关掉了，换成本仓库的更新，用的还是 T3 的更新按钮（侧栏，以及 设置 → 关于 的“版本”一行）。启动约 10 秒后查一次最新 Release（1 次 GitHub 接口，有新版时再多 2 次），有新版时按钮会亮起；设置 → 扩展 标题旁也显示状态，可以手动检查：
- macOS：点按钮在 app 里下载新版；「应用程序」里的官方版不是新版针对的 T3 版本时，还要那个版本的官方安装包（约 230 MB，标题旁会写“需下载 T3 Code …”）。下完整的官方包留在 `~/Library/Caches/t3code-extensions`，以后针对同一个 T3 版本的更新直接用。装的时候校验官方签名后替换官方版。官方版正在运行、比它还新，或者 macOS 不让改（可能弹“已阻止修改 App”，可在 系统设置 → 隐私与安全性 → App 管理 里允许）时不替换，直接用下载的包安装；
- 下载完再点按钮，确认后 app 退出，按原来的方式（有没有 `--isolated`）重装并重新打开，下次启动时提示结果；没装成就还是原来的版本。macOS 日志在 `~/Library/Caches/t3code-extensions/update.log`，Linux 见上表。

**从带内置扩展的旧版升级**：退出应用，`node install.cjs uninstall` 后重新 `install`（原来用 `--isolated` 的照样加上；卸载不删数据）。边缘光、推理强度滑条、桌宠不再随宿主分发：
- 以前点“检查更新”装过新版的，还在“已安装”里，版本旧的话点刷新更新；
- 其余的到“浏览”里重新安装，原来的设置和数据还在（别先点“移除”，移除会删掉数据）；
- 以前放在 `local-pets/` 的本机宠物不再并入，到桌宠设置里“添加桌宠”重新上传。

**从 T3 Code Enhancer 切换**：退出 Enhancer 后在旧仓库运行 `node macos.cjs uninstall`（会话在 `~/.t3`，不受影响），再在这里 `node install.cjs install`。两者可以并存，只是共用数据时同一时间只能开一个。
