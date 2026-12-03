[← Back to README](../README.en.md) · [简体中文](install.md) | **English**

# Install and update

Requirements: `/Applications/T3 Code (Beta).app` is the official 0.1.13 (for other versions see [the table in the README](../README.en.md#quick-start)), and Node.js 22 or later. For Windows, see [the end of this page](#windows).

## Install with an agent

Paste this to Claude Code, Codex or another coding agent:

```text
Install T3 Code Extensions (https://github.com/ZiHao256/t3code-extensions) on this Mac.
1. Check the prerequisites: /Applications/T3 Code (Beta).app exists (read CFBundleShortVersionString from its Contents/Info.plist) and node -v is 22 or later.
2. Pick the version from the table in that README: T3 Code 0.1.13 uses the main branch, 0.1.12 uses the v0.5.0 tag, 0.1.11 uses the v0.1.0 tag. For any other version, stop and tell me.
3. Clone the repository to ~/t3code-extensions (or update an existing checkout to that version) and run npm test there. If it fails, stop and show me the output.
4. Ask me whether to share data with the official app or use separate data (--isolated, can run alongside the official app). For shared data, remind me to quit T3 Code first and wait for my confirmation, then run node install.cjs install (add --isolated for separate data).
5. Run node install.cjs status, show me the output, then open ~/Applications/T3 Code Extensions.app.
Do not use sudo and do not modify the official app in /Applications.
```

## Install manually

```sh
node install.cjs install             # shares ~/.t3 (threads, projects, settings) with the official app; the two can't run at the same time
node install.cjs install --isolated  # separate data and port 3775; can run alongside the official app
node install.cjs status
node install.cjs uninstall           # quit the app first
```

The installed app is `~/Applications/T3 Code Extensions.app`. Installation verifies the official signature → copies the app → patches it (each target file is checked against the original 0.1.13 hash first, and `node --check` checks the syntax after patching) → updates the asar integrity values → re-signs it locally. Auto-update is turned off, because it would replace the patched files.

**Updating T3 Code Extensions**: T3's own auto-update is replaced by this repository's, through T3's own update button (in the sidebar, and the Version row in Settings → About). About 10 seconds after launch it checks the latest Release once (it reads github.com pages and git URLs, so it doesn't use up GitHub API calls), and the button lights up when there's a new version. The title of Settings → Extensions shows the status too, with a manual check:
- Click the button to download the new version inside the app. If the official app in Applications isn't the T3 version the new release targets, that version's official package is needed too, and the title says so. If an older official package is at hand (the one downloaded last time, or the one the official T3 kept from its own update), only the changed parts are downloaded, for example about 102 MB from 0.1.12 to 0.1.13 (about 230 MB in full). Either way the result is checked against the SHA-512 the official release publishes. The official package is kept in `~/Library/Caches/t3code-extensions`, reused by later updates for the same T3 version, and used as the base for the next T3 version. When installing, its official signature is verified and it replaces the official app. If the official app is running, is newer, or macOS blocks the change (you may see "prevented from modifying apps"; allow it under System Settings → Privacy & Security → App Management), it's left alone and the downloaded package is used for the install.
- Once downloaded, click the button again and confirm; the app quits, reinstalls the same way as before (with or without `--isolated`) and reopens; the result is shown on the next launch. If the install fails you keep the previous version. The log is at `~/Library/Caches/t3code-extensions/update.log`.

**Upgrading from an older version with bundled extensions**: quit the app, run `node install.cjs uninstall`, then `install` again (with `--isolated` if you used it; uninstalling keeps your data). Edge glow, Effort slider and Desk pets no longer ship with the host:
- If you installed a newer version with "Check for updates" before, it is still under Installed; click Refresh to update it if it is out of date.
- Reinstall the others from Browse. Their settings and data are still there (don't click Remove first: removing deletes the data).
- Local pets in `local-pets/` are no longer merged in; upload them again with "Add desk pet" in the desk pet settings.

**Switching from T3 Code Enhancer**: quit Enhancer, run `node macos.cjs uninstall` in the old repository (threads are in `~/.t3` and are not affected), then run `node install.cjs install` here. The two can coexist; with shared data, only one can be open at a time.

## Windows

x64 only. You need the official T3 Code (Beta) 0.1.13 where the official installer puts it, `%LOCALAPPDATA%\Programs\t3code` (if it's elsewhere, pass that folder as the last argument to `install`). In PowerShell:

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
- In-app updates (from 0.9.1) use T3's update button too. If the new release targets a T3 version other than the official app's, that version's official installer is needed: it's downloaded the same differential way (about 282 MB from 0.1.12 to 0.1.13, 395 MB in full), and when you confirm the install its official signature is checked and it upgrades the official app silently in the background before the reinstall. It won't upgrade while the official T3 is running (you're asked to quit it), and if the official app is newer than the release targets, the update can't be done automatically. Downloads and the log (`update.log`) are in `%USERPROFILE%\AppData\Local\t3code-extensions`;
- 0.9.0 has no in-app update, so update it by hand once: quit the app, run `git pull` in the repository, then `node install.cjs uninstall` and `install` again (add `--isolated` again if you used it; uninstalling keeps your data);
- When T3's settings run the backend in WSL, background extensions don't load (extensions in the window still work).
