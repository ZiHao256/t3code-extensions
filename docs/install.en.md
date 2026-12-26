[← Back to README](../README.en.md) · [简体中文](install.md) | **English**

# Install and update

Requirements: `/Applications/T3 Code (Beta).app` is the official 0.1.18 (for other versions see [the table in the README](../README.en.md#quick-start)), and Node.js 22 or later. For Windows and Linux, see the end of this page ([Windows](#windows), [Linux](#linux)).

## Install with an agent

Paste this to Claude Code, Codex or another coding agent:

```text
Install T3 Code Extensions (https://github.com/ZiHao256/t3code-extensions) on this Mac.
1. Check the prerequisites: /Applications/T3 Code (Beta).app exists (read CFBundleShortVersionString from its Contents/Info.plist) and node -v is 22 or later.
2. Pick the version from the table in that README: T3 Code 0.1.18 uses the latest release, 0.1.17 uses the v0.15.0 tag, 0.1.16 uses the v0.13.0 tag, 0.1.15 uses the v0.12.1 tag, 0.1.14 uses the v0.11.1 tag, 0.1.13 uses the v0.10.0 tag, 0.1.12 uses the v0.5.0 tag, 0.1.11 uses the v0.1.0 tag. For any other version, stop and tell me.
3. Put it in ~/t3code-extensions (if that already exists, ask me what to do first): for the latest release, download https://github.com/ZiHao256/t3code-extensions/releases/latest/download/t3code-extensions.tar.gz and extract it in the home folder; for an older version, clone the repository and check out its tag. Run npm test there. If it fails, stop and show me the output.
4. Ask me whether to share data with the official app or use separate data (--isolated, can run alongside the official app). For shared data, remind me to quit T3 Code first and wait for my confirmation, then run node install.cjs install (add --isolated for separate data).
5. Run node install.cjs status, show me the output, then open ~/Applications/T3 Code Extensions.app.
Do not use sudo and do not modify the official app in /Applications.
```

## Install manually

Download and extract it as shown in the [README](../README.en.md#quick-start), then run the line you need in the `t3code-extensions` folder (don't paste the whole block: the last line uninstalls):

```sh
node install.cjs install             # shares ~/.t3 (threads, projects, settings) with the official app; the two can't run at the same time
node install.cjs install --isolated  # separate data and port 3775; can run alongside the official app
node install.cjs status
node install.cjs uninstall           # quit the app first
```

The installed app is `~/Applications/T3 Code Extensions.app`. Installation verifies the official signature → copies the app → patches it (each target file is checked against the original 0.1.18 hash first, and `node --check` checks the syntax after patching) → updates the asar integrity values → re-signs it locally. Auto-update is turned off, because it would replace the patched files.

**Updating T3 Code Extensions**: T3's own auto-update is replaced by this repository's, through T3's own update button (in the sidebar, and the Version row in Settings → About). About 10 seconds after launch it checks the latest Release once (it reads github.com pages and git URLs, so it doesn't use up GitHub API calls), and the button lights up when there's a new version. The title of Settings → Extensions shows the status too, with a manual check:
- Click the button to download the new version inside the app. If the official app in Applications isn't the T3 version the new release targets, that version's official package is needed too, and the title says so. If an older official package is at hand (the one downloaded last time, or the one the official T3 kept from its own update), only the changed parts are downloaded, for example about 124 MB from 0.1.15 to 0.1.16 (about 253 MB in full). Either way the result is checked against the SHA-512 the official release publishes. The official package is kept in `~/Library/Caches/t3code-extensions`, reused by later updates for the same T3 version, and used as the base for the next T3 version. When installing, its official signature is verified and it replaces the official app. If the official app is running, is newer, or macOS blocks the change (you may see "prevented from modifying apps"; allow it under System Settings → Privacy & Security → App Management), it's left alone and the downloaded package is used for the install.
- Once downloaded, click the button again and confirm; the app quits, reinstalls the same way as before (with or without `--isolated`) and reopens; the result is shown on the next launch. If the install fails you keep the previous version. The log is at `~/Library/Caches/t3code-extensions/update.log`.
- Other machines can update this one from T3's "Update N machines" too (since 0.14.1). It uses the same updater: this machine downloads the update, the machine that started it confirms the install, and this one reopens and reconnects on the new T3 version. Releases that only change the host and keep the same T3 version have to be installed with the button on this machine; if no release supports the T3 version the other machine asks for yet, the remote update reports that it can't find that version. If an administrator turned updates off or set an update feed, it is skipped as in T3. Switching to nightly remotely isn't supported. On Windows the official installer has to be downloaded, which on a slow connection can exceed T3's 20-minute limit for remote updates; download it with the button on this machine first, then update from the other machine.

**Upgrading from an older version with bundled extensions**: quit the app, run `node install.cjs uninstall`, then `install` again (with `--isolated` if you used it; uninstalling keeps your data). Edge glow, Effort slider and Desk pets no longer ship with the host:
- If you installed a newer version with "Check for updates" before, it is still under Installed; click Refresh to update it if it is out of date.
- Reinstall the others from Browse. Their settings and data are still there (don't click Remove first: removing deletes the data).
- Local pets in `local-pets/` are no longer merged in; upload them again with "Add desk pet" in the desk pet settings.

**Switching from T3 Code Enhancer**: quit Enhancer, run `node macos.cjs uninstall` in the old repository (threads are in `~/.t3` and are not affected), then run `node install.cjs install` here. The two can coexist; with shared data, only one can be open at a time.

## Windows

x64 only. You need the official T3 Code (Beta) 0.1.18 where the official installer puts it, `%LOCALAPPDATA%\Programs\t3code` (if it's elsewhere, pass that folder as the last argument to `install`). In PowerShell:

```powershell
node install.cjs install             # shares %USERPROFILE%\.t3 with the official app; the two can't run at the same time
node install.cjs install --isolated  # separate data (%APPDATA%\t3-extensions-profile) and port 3775, can run alongside the official app
node install.cjs status
node install.cjs uninstall           # quit the app first
```

Without Node.js, you can use the runtime that comes with the official T3 instead of `node`:

```powershell
$env:ELECTRON_RUN_AS_NODE = 1
& "$env:LOCALAPPDATA\Programs\t3code\T3 Code (Beta).exe" install.cjs install | Out-Host
```

The installed app is in `%LOCALAPPDATA%\Programs\T3 Code Extensions`, with T3 Code Extensions in the Start menu. What install does: copies the official app (without its uninstaller) → checks the exe's official signature → patches `app.asar` and `server.asar` in `resources` (checking the original hashes and the syntax, as on macOS). Electron on Windows doesn't check asar integrity, so the exe and its signature stay untouched.

Differences from the macOS version:
- Menu bar icons (such as Menu bar threads') sit in the notification area at the bottom right of the taskbar; at first they may be in the ^ overflow, and you can drag them onto the taskbar;
- In-app updates (from 0.9.1) use T3's update button too. If the new release targets a T3 version other than the official app's, that version's official installer is needed: it's downloaded the same differential way (about 283 MB from 0.1.14 to 0.1.15, 394 MB in full), and when you confirm the install its official signature is checked and it upgrades the official app silently in the background before the reinstall. It won't upgrade while the official T3 is running (you're asked to quit it), and if the official app is newer than the release targets, the update can't be done automatically. Downloads and the log (`update.log`) are in `%USERPROFILE%\AppData\Local\t3code-extensions`;
- 0.9.0 has no in-app update, so update it by hand once: quit the app, run `git pull` in the repository, then `node install.cjs uninstall` and `install` again (add `--isolated` again if you used it; uninstalling keeps your data);
- When T3's settings run the backend in WSL, background extensions don't load (extensions in the window still work).

## Linux

x64 and arm64, on X11 or Wayland. You need the official T3 Code (Beta) 0.1.18: if the official deb installed it in `/opt/T3 Code (Beta)`, that is used; otherwise pass the official `.deb`, `.AppImage` or an unpacked folder as the last argument to `install` (it must match your architecture; an AppImage is unpacked with its own `--appimage-extract`, so FUSE isn't needed). Run as your desktop user, without sudo in front:

```sh
node install.cjs install                                                   # uses the official app in /opt; shares ~/.t3 with it, the two can't run at the same time
node install.cjs install --isolated ~/Downloads/T3-Code-x86_64.AppImage   # separate data (~/.config/t3-extensions-profile) and port 3775, can run alongside the official app
node install.cjs status
node install.cjs uninstall           # quit the app first
```

The installed app is in `~/.local/share/t3code-extensions`, with T3 Code Extensions in the applications menu (the folders follow the XDG environment variables). What install does: copies the official app → checks it is the official 0.1.18 for your architecture → patches `app.asar` (checking the original hashes and the syntax, as on macOS). The official Linux packages have no signature that can be checked locally: a `.deb` or `.AppImage` is checked against the official SHA-256 recorded in this repository, and is neither unpacked nor run if it doesn't match; an unpacked folder can only be checked by its version, architecture and the original hashes of the patched files.

Sandbox: from Ubuntu 23.10, ordinary programs can't create user namespaces by default, and Chromium's sandbox needs them. The official deb installs an AppArmor profile that allows this for the program in `/opt`, but the copy lives elsewhere, so `install` uses sudo (asking for your password) to add the same kind of profile, `/etc/apparmor.d/t3code-extensions-<user ID>`, which only covers this installation's program. It isn't added if anyone else can modify a folder on the path to the installation, since they could put their own program at that path. If it can't be added (no password given, no sudo rights), or it is no longer loaded in the kernel (for example after someone unloaded it by hand), the app can only start with the sandbox off, and `status` says so; run `install` again to retry. `uninstall` uses sudo to remove the profile before removing the app; if that fails, nothing is uninstalled and you can run it again.

Differences from the macOS version:
- Menu bar icons sit in the desktop's tray (GNOME needs the AppIndicator extension); the host can't tell where the icon is, so popovers open next to the pointer;
- In-app updates use T3's update button too. If the new release targets a T3 version other than the official app in `/opt` (or there is no deb install), that version's official AppImage is needed (about 250 MB; there is no delta download on Linux, so it's a full download). It is checked against the sha512 the official release publishes and the app is rebuilt from it. The official app in `/opt` is left alone; update it with apt. Downloads and the log (`update.log`) are in `~/.cache/t3code-extensions`;
- On every start, T3 registers the `t3code://` link (used for web sign-in callbacks and more) to itself, so whichever of the copy and the official app started last gets it. Uninstalling removes the registration if it points at the copy; the official app registers itself again the next time it starts.
