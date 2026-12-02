[← Back to README](../README.en.md) · [简体中文](install.md) | **English**

# Install and update

Requires macOS or a Linux desktop (x64 / arm64, X11 / Wayland), official T3 Code 0.1.13 (for other versions see [the table in the README](../README.en.md#quick-start)), and Node.js 22 or later.

## Install with an agent

Paste this to Claude Code, Codex or another coding agent:

```text
Install T3 Code Extensions (https://github.com/ZiHao256/t3code-extensions) on this macOS / Linux desktop.
1. Check that node -v is 22 or later. On macOS, check the version of /Applications/T3 Code (Beta).app. On Linux, find the official .deb, .AppImage, or /opt/T3 Code (Beta) for this architecture and follow the Linux instructions below.
2. Pick the version from the table in that README: T3 Code 0.1.13 uses the main branch, 0.1.12 uses the v0.5.0 tag, 0.1.11 uses the v0.1.0 tag. For any other version, stop and tell me.
3. Clone the repository to ~/t3code-extensions (or update an existing checkout to that version) and run npm test there. If it fails, stop and show me the output.
4. Ask me whether to share data with the official app or use separate data (--isolated, can run alongside the official app). For shared data, remind me to quit T3 Code first and wait for my confirmation, then run node install.cjs install (add --isolated for separate data).
5. Run node install.cjs status, show me the output, then launch the app (open ~/Applications/T3 Code Extensions.app on macOS; use the command printed by status on Linux).
Do not use sudo and do not modify the official app in /Applications or /opt.
```

## Install manually

```sh
node install.cjs install             # shares ~/.t3 (threads, projects, settings) with the official app; the two can't run at the same time
node install.cjs install --isolated  # separate data and port 3775; can run alongside the official app
node install.cjs status
node install.cjs uninstall           # quit the app first
```

**macOS**: the installed app is `~/Applications/T3 Code Extensions.app`. Installation verifies the official signature → copies the app → patches it (each target file is checked against the original 0.1.13 hash first, and `node --check` checks the syntax after patching) → updates the asar integrity values → re-signs it locally. Auto-update is turned off, because it would replace the patched files.

## Linux desktop

Run as your desktop user, without sudo. Requires system `tar` and the package’s decompressor (`xz`, `gzip`, or `zstd`); no `dpkg-deb`, binutils, or npm dependencies. AppImages use `--appimage-extract`, so FUSE is unnecessary. Use a package matching your machine’s architecture.

```sh
node install.cjs install "/opt/T3 Code (Beta)"
node install.cjs install --isolated ~/Downloads/T3-Code-0.1.13-amd64.deb
node install.cjs install --isolated ~/Downloads/T3-Code-x86_64.AppImage
```

Choose one source. Without a source, the installer first checks `/opt/T3 Code (Beta)/resources/app.asar`, then scans `~/Applications`, `~/.local/bin`, and `~/Downloads` for `T3-Code*.AppImage` (case insensitive). Exactly one match is required; otherwise pass a path. Unpacked directories and directories containing `squashfs-root/t3code` also work. Installation checks the asar’s `package.json` name and version, then the original hashes of every patch target.

| Content | Default path | Environment variable |
|---|---|---|
| App and `launch.sh` | `~/.local/share/t3code-extensions` | `XDG_DATA_HOME` |
| Application menu entry | `~/.local/share/applications/t3code-extensions.desktop` | `XDG_DATA_HOME` |
| Separate data | `~/.config/t3-extensions-profile` | `XDG_CONFIG_HOME` |
| Update cache and log | `~/.cache/t3code-extensions` | `XDG_CACHE_HOME` |

Blank XDG values use the defaults. Shared mode uses `~/.t3` and cannot run alongside the official app. Isolated mode keeps T3 data in `t3-home/`, Electron data in `electron/`, and defaults to port 3775 (override with `T3CODE_PORT`). Isolated mode does not register `t3code://` / `t3code-dev://`; browser sign-in callbacks still go to the official app. Uninstall removes the app and desktop entry, keeping user data.

The launcher preserves Electron’s X11 / Wayland selection; pass `--ozone-platform=x11` or `--ozone-platform=wayland` to choose. Unless you pass `--sandbox` / `--no-sandbox`, it probes user namespaces with `unshare -Ur true`. If unavailable (including missing `unshare`), it adds `--no-sandbox`, disabling Chromium’s sandbox. The copied non-SUID `chrome-sandbox` is removed. Trays require desktop support for StatusNotifier / AppIndicator; GNOME typically needs an AppIndicator extension. When Wayland supplies no tray bounds, popovers use the work area of the cursor’s display; the compositor still controls final placement.

Linux updates download the official `.deb` for the current architecture or reuse a matching `/opt/T3 Code (Beta)`. The official directory stays unchanged. The new app is built before replacing the user installation, with rollback on failure. The cache above holds `update.log` and `update-result.json`; failed rollback preserves `work-*/t3code-extensions.previous` and reports its path.

**Updating T3 Code Extensions**: T3's own auto-update is replaced by this repository's, through T3's own update button (in the sidebar, and the Version row in Settings → About). About 10 seconds after launch it checks the latest Release once (one GitHub API call, plus two more when there's a new version), and the button lights up when there's a new version. The title of Settings → Extensions shows the status too, with a manual check:
- On macOS, click the button to download the new version inside the app. If the official app in Applications isn't the T3 version the new release targets, that version's official package (about 230 MB) is needed too, and the title says so. A complete official package is kept in `~/Library/Caches/t3code-extensions` and reused by later updates for the same T3 version. When installing, its official signature is verified and it replaces the official app. If the official app is running, is newer, or macOS blocks the change (you may see "prevented from modifying apps"; allow it under System Settings → Privacy & Security → App Management), it's left alone and the downloaded package is used for the install.
- Once downloaded, click the button again and confirm; the app quits, reinstalls the same way as before (with or without `--isolated`) and reopens; the result is shown on the next launch. If the install fails you keep the previous version. On macOS the log is at `~/Library/Caches/t3code-extensions/update.log`; see the table above for Linux.

**Upgrading from an older version with bundled extensions**: quit the app, run `node install.cjs uninstall`, then `install` again (with `--isolated` if you used it; uninstalling keeps your data). Edge glow, Effort slider and Desk pets no longer ship with the host:
- If you installed a newer version with "Check for updates" before, it is still under Installed; click Refresh to update it if it is out of date.
- Reinstall the others from Browse. Their settings and data are still there (don't click Remove first: removing deletes the data).
- Local pets in `local-pets/` are no longer merged in; upload them again with "Add desk pet" in the desk pet settings.

**Switching from T3 Code Enhancer**: quit Enhancer, run `node macos.cjs uninstall` in the old repository (threads are in `~/.t3` and are not affected), then run `node install.cjs install` here. The two can coexist; with shared data, only one can be open at a time.
