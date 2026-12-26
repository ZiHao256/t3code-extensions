[← Back to README](../README.en.md) · [简体中文](writing-extensions.md) | **English**

# Writing extensions

```
my-ext/
  plugin.json
  web.js          # can be several files, concatenated in order
  styles.css
  assets/…        # images and other binary assets
```

```json
{
  "id": "my-ext",
  "apiVersion": 1,
  "name": "My extension",
  "version": "1.0.0",
  "description": "…",
  "author": "…",
  "locales": { "zh": { "name": "我的扩展", "description": "…" } },
  "repository": "https://github.com/me/my-ext",
  "permissions": ["ui"],
  "entries": { "web": ["web.js"], "styles": ["styles.css"] },
  "assets": ["assets/icon.webp"]
}
```

`apiVersion`: set `11` if you use `useLimits` / `useEnvironments` / `useProviders` / `useLastReply` of `host.agent`, `sideChat` / `parent` / `ownNeeds` of `useThreads()`, `summary.providers` of `useUsage()`, or `ProjectIcon` / `ProviderIcon` of `host.ui`; otherwise: `10` if you use any slot other than `chat.overlay` and `composer.effort`, `host.pages` / `panels` / `commands` / `menus` / `codeBlocks` / `sidebar` / `ui` / `toast` / `composer` / `openThread`, `host.server.on` / `watch` or `t3x.emit`; `9` if you use `status`, `icon: { onDark, onLight }` or `features` of `host.tray`; `8` if you use `host.t3` or `host.system`; `7` if you use `host.tray`, `host.agent.replies` or `host.agent.useUsage`; `6` if you use `host.server` or the background `t3x.handle` / `t3x.lang`; `5` if you use `host.agent` or `host.outputs`; `4` with a background script (`entries.server`); `3` if you use `host.dom` or `host.confirm()`; `2` if you use the settings panel's `Input` / `Select` family, `host.openSettings()` or `host.contextMenu()`; `1` if you use only the other APIs. The host refuses to install extensions whose apiVersion is newer than its own.

`repository` is optional: the extension's GitHub repository. The Details link on its card points here.

`locales` is optional: `name` and `description` in the other language (`en` or `zh`). The settings page shows them according to T3's UI language.

The fields follow T3's draft plugin format (the `plugin.json` in [#40222](https://github.com/pingdotgg/t3code/pull/40222)) where possible, to make a later migration easier. Differences: `web.js` is not an ES module. It runs as the body of `function (host) { … }` (T3's CSP allows inline scripts but not `eval` or `blob:` modules), and it can `return` a cleanup function at the top level, which is called when the extension is disabled.

`host` provides:

| API | Description |
|---|---|
| `host.React`, `host.h` | T3's own React and `createElement` |
| `host.register(slot, Component)` | Mounts a component into a slot; returns an unregister function |
| `host.pages`, `host.panels`, `host.commands`, `host.menus`, `host.codeBlocks`, `host.ui`, `host.toast`, `host.composer`, `host.openThread` | Pages, right panel tabs, commands and shortcuts, context menus, code blocks, T3's native components, toasts, the composer and navigation (apiVersion 10); see [UI APIs](ui.en.md) |
| `host.settings(Component)` | The extension's settings panel; `ui` in its props holds T3's native `Section` / `Row` / `Switch` / `Button` / `Input` / `Select` / `SelectTrigger` / `SelectValue` / `SelectPopup` / `SelectItem` |
| `host.storage.get/set/subscribe/use(key, fallback)` | The extension's own persistent storage (IndexedDB); `use` is a React hook. Once the extension is disabled, `set` is rejected, including for async work that comes back after a reload, upgrade or uninstall |
| `host.files.list/text/url(path)` | Files in the extension package; `url` gives an asset's data URL |
| `host.style(css)` | Adds styles, removed automatically when the extension is disabled |
| `host.openSettings()` | Opens Settings → Extensions at this extension's settings |
| `host.contextMenu(items, { x, y })` | Shows a T3-style context menu and returns the chosen item's `id` (`null` if none). Items: `{ id, label, detail?, icon?, checked?, disabled?, separatorBefore?, children? }`; `icon` must be one of T3's built-in names (such as `settings`) |
| `host.confirm(message, { variant? })` | Shows T3's own confirmation dialog and returns `Promise<boolean>` (use `if (await host.confirm(…))`). The line in `message` that ends with a question mark is the title, and the other lines are the description; with `variant: "destructive"` the confirm button is red |
| `host.dom.composer()`, `host.dom.modelPicker(target)` | The main chat view's composer shell; `modelPicker` returns the picker when `target` is inside the main composer's model picker (side chat pickers don't count), otherwise `null`. Use these instead of querying T3's DOM yourself: when T3 changes, the host is updated and extensions don't need to change |
| `host.chat.last()` | The thread state from the most recent chat view render (the provider list is available in Settings too) |
| `host.agent` | Starts threads and sends messages with the agents you configured in T3; requires `"permissions": ["agent"]`. See "Putting agents to work" below |
| `host.outputs.dir()`, `host.outputs.read(path)` | The extension's own output folder `<T3 data folder>/t3x-out/<id>/`. `dir()` returns the absolute path and creates the folder if needed; `read("job/sheet.png")` reads a file in it and returns `null` if it doesn't exist, otherwise `{ bytes, size, modified }`. Regular files only: no `..` in the path, symlinks are not followed, hard links are not read, and each file can be at most 32 MB. If the file's size changes while it is being read (it is still being written), `read` throws; read again later |
| `host.server.call(name, data?)` | Calls a function this extension's background script registered with `t3x.handle(name, fn)` and returns its result; only extensions with a background script have it. See "Background extensions" below |
| `host.tray` | Puts an icon in the menu bar (the taskbar's notification area on Windows, the desktop's tray on Linux) that opens a menu or a popover the extension draws; requires `"permissions": ["tray"]`. See "Menu bar" below |
| `host.t3` | Reads T3's own data directly (the atoms behind threads, environments, settings, …); requires `"permissions": ["t3-internals"]`. See "T3 internal data" below |
| `host.system` | System notifications, writing to the clipboard and opening links in the browser; requires `"permissions": ["system"]`. See "System capabilities" below |
| `host.lang()`, `host.useLang()` | The current UI language: `"zh"` when T3 is in Chinese, `"en"` for every other language. `useLang` is a React hook that re-renders when the language changes |
| `host.t(chinese, english)` | Picks one by the current UI language; call it while rendering, after calling `host.useLang()` once in the component |
| `host.onDispose(fn)` | Called when the extension is disabled |

Slots (10 more places such as the sidebar, thread header, composer, messages and timeline are in [UI APIs](ui.en.md), apiVersion 10):

| slot | Mode | Props the component receives |
|---|---|---|
| `chat.overlay` | Every extension renders | `threadKey`, `threadId` (host 0.15.0 and later), `awaiting` (`"approval"`/`"input"`/`null`), `working`, `error`, `runStatus`, `providerInstanceId`, `driver`, `providers`, `model`, `subagents`, `context` (context usage: `usedTokens`, `maxTokens`, `usedPercentage`, `autoCompactThreshold`; `null` when unavailable), `compacting` (history is being compacted), `embedded` (true in side chat). Threads popped out into their own window (T3 0.1.16 and later) don't mount this slot; extensions follow the main window's thread view only |
| `composer.effort` | The last enabled extension replaces the native level list | `label`, `steps[{id,label,description,isDefault}]`, `activeIndex`, `defaultIndex`, `disabled`, `select(index)` |

`providers`, `subagents` and `context` are T3's own objects. The host guarantees the fields below and maps them back if T3 renames them; fields that aren't listed follow T3:

- `providers`: `instanceId`, `driver`, `displayName` and `enabled` of each entry, and `checkedAt` and `windows[]` of its `usageLimits` (missing when they can't be read): `id`, `kind` (`session` / `weekly` / `monthly` / `other`), `label`, `usedPercent`, `resetsAt`, `windowDurationMins`. If you only want to show limits, `host.agent.useLimits()` is simpler.
- `subagents`: `id`, `driver`, `model`, `title` and `status` (`idle` / `pending` / `running` / `waiting` / `completed` / `failed` / `cancelled` / `interrupted`) of each entry.
- `context`: the four fields listed above.

An error in an extension's component only affects that extension: its overlay isn't rendered, `composer.effort` falls back to the native list, and the error shows on the extension's row. For colors, use T3's theme variables (`var(--foreground)`, `var(--muted-foreground)`, `var(--border)`, etc.); `html.dark` means dark mode.

## Putting agents to work

Extensions that declare `"apiVersion": 5` and `"permissions": ["agent"]` can use `host.agent` to put the agents you configured to work; the install dialog and the card show "Agent". Messages go through the same path as T3's composer: threads appear in the sidebar, and you follow progress and approvals in the thread. It only covers the environment of the current thread:

| `host.agent` | Description |
|---|---|
| `providers()` | Harnesses (T3 provider instances): `{ instanceId, driver, name, enabled, status, runtimeModes, models: [{ id, name, isDefault }] }` |
| `useThreads(opts?)` | React hook; the visible threads in the current environment (from host 0.8.0, pass `{ allEnvironments: true }` for every environment): `{ environmentId, threadId, projectId, title, instanceId, model, runtimeMode, interactionMode, running, lastError, lastRunCompletedAt, archived, needs }`; `needs` is what the thread is waiting on you for: `"approval"`, `"input"` or `null` (host 0.5.0 and later). Host 0.8.0 and later also give `branch`, `runStatus` (`preparing` / `queued` / `starting` / `running` / `waiting` / `idle` …), `lastRunStatus` (`completed` / `failed` / `interrupted` …), `runStartedAt`, `limitResetAt` (when a hit usage limit resets), `updatedAt` and `lastVisitedAt` (when you last opened it), all ISO strings or `null`, `pinned`, and what the T3 sidebar sorts and groups by: `createdAt`, `pinOrderKey` and `activeOrderKey` (order keys, `null` when unset), `unsettledAt` (when it was unsettled), `settled` (you settled it in T3), `snoozedUntil` (when a snooze ends) and `child` (a subagent, side chat or workflow step, or delegated from a thread that still exists; the T3 sidebar doesn’t list these). Host 0.17.0 and later (apiVersion 11) also give `sideChat` (whether it is a side chat), `parent` (the thread it was opened or delegated from, `{ environmentId, threadId }` or `null`) and `ownNeeds` (what the thread itself is waiting on you for; `needs` also covers its child threads) |
| `useProjects(opts?)` | React hook; projects in the current environment (`{ allEnvironments: true }` for every environment): `{ environmentId, projectId, title, scratch }`, where `scratch` is "No project" |
| `useEnvironments()` | React hook; the environments registered in T3 (host 0.17.0 and later, apiVersion 11): `[{ environmentId, name, primary }]`. `primary` marks the local one, which comes first; the others are sorted by name |
| `useProviders()` | React hook; the harnesses of every environment (host 0.17.0 and later, apiVersion 11): what `providers()` returns, plus `environmentId` |
| `useSend()` | React hook that returns `send(req)`. `req.target` is `{ threadId }` (an existing thread: it keeps its own harness and runtime mode and is queued after the running turn) or `{ newThread: { projectId, title } }`. The other fields are `instanceId`, `model`, `runtimeMode` (`approval-required` / `auto-accept-edits` / `auto` / `full-access`; for new threads, and it must be in the harness's `runtimeModes`), `text`, and `images?: [{ name, dataUrl }]` (PNG / JPEG / WebP / GIF, up to 8, 10 MB each). Returns `Promise<{ environmentId, threadId }>`; throws if T3 doesn't accept it, the environment changed after rendering, or the extension is disabled |
| `replies(threads)` | The last finished agent reply of each thread (host 0.8.0 and later, apiVersion 7). Pass threads from `useThreads()`; returns `Promise<{ [threadId]: { text, at } }>`, where `text` is at most 2000 characters and `at` is an ISO time. Only threads in the local environment can be read; threads in remote environments, deleted threads and threads without a reply are left out |
| `useLastReply(thread)` | React hook; the last finished agent reply of one thread (host 0.17.0 and later, apiVersion 11): `{ text, at }` (`text` is at most 2000 characters), or `null` while loading or when there is none. It also reads threads in other environments. T3 keeps fetching the thread's details while the hook is mounted, so use it only for the thread being looked at and pass `null` otherwise; for many local threads at once use `replies()` |
| `useUsage(range, { environmentIds? })` | React hook; the data behind T3's usage page (host 0.8.0 and later, apiVersion 7). `range` is `"24h"`, `"7d"`, `"30d"` or `"90d"`. Without `environmentIds` it reads the environment of the current thread; with them (host 0.8.0 and later, apiVersion 8) it reads those environments and merges them with the rules of T3's usage page (records that several environments scan are counted once, and `sources` has one entry per provider); `refreshing` is true while some environment is still loading, environments that fail are skipped, and the status is `"error"` only when all of them fail; returns `{ status, refreshing, summary, error }`, where `status` is `"loading"`, `"ready"`, `"error"` or `"unavailable"` (the environment isn't known yet). Like T3's usage page, the query includes the model filter set in T3's settings for this environment. `summary` is `{ sinceDay, untilDay, sinceTime, untilTime, timeZone, readAt, buckets, sources, providers }`. For 24h, `sinceTime` and `untilTime` are the queried window (it moves forward every 5 minutes; `untilTime` is exclusive), and buckets start at `sinceTime` and are 60 minutes each; for other ranges both are `null`. Each bucket totals one day (one hour for 24h, with `hourStart`), one provider (`claude`, `codex`, `grok`, `cursor`, `opencode`, `antigravity`, `pi`, `muse` or `githubCopilot`) and one model: `uncachedInput`, `cacheRead`, `cacheWrite`, `output` and `reasoning` tokens, `costUsd` and `cacheSavingsUsd` (estimated with the prices set in T3), `sessions` (sessions in that bucket; one session can appear in several buckets, so don't add them up), and `unpriced` (whether some records have no price). `sources` lists the usage sources read, as `{ provider, status, distinctSessions }`; for the session total, add up `distinctSessions` of the sources whose `status` isn't `"missing"`. `providers` (host 0.17.0 and later, apiVersion 11) holds the name and color T3's usage page gives each provider: `{ [provider]: { name, color, driver } }`. `color` is a CSS color; some refer to T3's theme variables, so an interface that is always dark or always light should set `--foreground`, `--contrast-foreground`, `--muted-foreground` and `--background` on its own root element. `driver` can be passed to `host.ui.ProviderIcon` |
| `useLimits({ environmentIds? })` | React hook; the data behind the Limits tab of T3's usage page (host 0.17.0 and later, apiVersion 11). Accounts are pooled and the pace is worked out as in T3. `environmentIds` works as in `useUsage`. Returns `{ showUsed, groups, notices }`: `showUsed` is true when you chose "show used" in T3; `groups` has one entry per provider, `{ id, driver, name, color, windows }` (`color` is as in `useUsage`; an HTTP limits source you set up gets one group per account, with `driver` `null`); `windows` are the 5-hour, weekly and other windows, `{ id, kind, label, usedPercent, remainingPercent, pace, refill, accounts }`, where `pace` is `"ahead"` (spending faster than time passes), `"on"`, `"under"` or `null`, and `refill` is what a pool of accounts gets back next, `{ at, percent }`; `accounts` are the accounts in that window, `{ id, name, plan, usedPercent, remainingPercent, resetsAt, timeLeftPercent, resetCredits, zeroCap }`, where `zeroCap` means the spend cap is set to 0; `label`, `refill`, `plan`, `resetsAt` and `timeLeftPercent` are `null` when unknown; an account's `id` only stays the same until T3 is closed, so don't store it. `notices` are sentences about limits that couldn't be read. E-mail addresses are replaced by their initials (`zoe@example.com` becomes `ZE`), and the addresses of limits sources aren't given |
| `open({ environmentId, threadId })` | Navigates to the thread |

For jobs that produce files: get the output folder with `host.outputs.dir()`, tell the agent in the message to write there, then read the files back with `host.outputs.read()` (you can poll for a result file the agent writes last). If the agent runs in a sandbox, writing that folder may need your approval in the thread. The output folder is on the machine running the desktop app, so use an agent in the local environment; an agent in a remote environment writes to the same path on the remote machine, which can't be read here. The output folder is removed when the extension is uninstalled.

## Menu bar

Extensions that declare `"apiVersion": 7` and `"permissions": ["tray"]` can use `host.tray` to put an icon in the macOS menu bar (host 0.8.0 and later; from 0.9.0 it goes in the taskbar's notification area on Windows and from 0.10.0 in the desktop's tray on Linux, with the same API); the install dialog and the card show "Menu bar". Clicking it opens either a native menu (`items`) or a popover the extension draws with React (`popover`). Each extension gets one icon. It is removed when the extension is disabled or uninstalled, or when the T3 window is closed or reloaded:

| `host.tray` | Description |
|---|---|
| `set({ title?, tooltip?, icon?, template?, status?, items?, popover? })` | Shows or updates the icon. `icon` is the path of a PNG in the extension's `assets`, or a PNG data URL the extension draws itself; at most 64 KB, 512 pixels wide and 64 pixels high. It can also be `{ onDark, onLight }` (apiVersion 9): the host picks one by how dark the area around the icon is. `template` defaults to `true`: a single-color image the host tints for each platform; set it to `false` for colored images. `status` is `{ color: "#rrggbb", text? }` (apiVersion 9; `text` up to 40 characters; needs an `icon`): the host draws a status dot and status text for each platform; leave it out or pass `null` for no status. `title` is the text next to the icon (up to 40 characters). At least one of `title` and `icon` is required. `tooltip` shows on hover (up to 1000 characters). `items` has up to 60 entries: `{ id, label, detail?, tooltip?, disabled?, separatorBefore? }`; `detail` is a smaller second line, `tooltip` shows on hover (up to 1000 characters), and `disabled` entries work as group headings. `popover` is `{ width, height }` (width 240–560, height 60–760). With it, clicking the icon opens or closes the popover and right-clicking shows the `items` menu; without it, clicking opens the menu. The popover size is whatever the last `set` or `resize` gave, so pass the current size with every `set` |
| `Popover` | Component: `h(host.tray.Popover, null, content)` draws the content in the popover. The content stays in T3's React tree, so hooks and `host.agent` work as usual. The popover copies the T3 window's style sheets and theme (light or dark); the page background is transparent, so the extension draws its own rounded corners, border and background. It draws nothing until `set` has been called with `popover`. If the content throws, only the popover is replaced by a short message; the icon stays, and closing and reopening the popover tries again (host 0.16.0 and later). The popover keeps laying out while closed (so it opens at the right size), so don't put endless animations in it. On macOS every click on the icon opens a new window and the content mounts again: keep any state that should survive closing (scroll position, selected tab) in a component outside `Popover` |
| `usePopover()` | React hook: `{ open, close({ focusWindow? }), resize({ width, height }) }`. `open` tells whether the popover is open; `close({ focusWindow: true })` closes it and brings the T3 window to the front (use it when opening a thread). The popover closes when it loses focus or on Esc (unless the extension handles Esc and calls `preventDefault`) |
| `onSelect(fn)` | When a menu item is clicked, the T3 window is brought to the front and then `fn(itemId)` is called. Returns a function that cancels it; cancelled automatically when the extension is disabled |
| `clear()` | Removes the icon and the popover |
| `features` | How icons show on this platform (apiVersion 9): `{ platform: "macos" \| "windows" \| "linux", inlineText }`. When `inlineText` is `false`, `title` and `status.text` don't show next to the icon, so put anything important in the popover or menu. `null` outside the desktop app |

How it looks on each platform (the host draws it; extensions don't need separate code):
- macOS: the icon sits in the menu bar as a 2x image (36 pixels high shows as 18 points), with `title` to its right; `status` is a dot at the icon's bottom right and `text` a capsule of the same color next to it. The popover opens below the icon.
- Windows: the icon sits in the taskbar's notification area (it may start out in the ^ overflow) as a square of 16 pixels × the display scale: wide images keep their left square, single-color images are tinted white or black to match the taskbar, and `status` is a dot at the bottom right. There is no room for text next to the icon, so `status.text` (or `title` when there is none) becomes the first line of the tooltip. The popover opens on the taskbar's side, or next to the pointer when the icon is in the overflow.
- Linux: the icon sits in the desktop's tray (GNOME needs the AppIndicator extension) as a square like on Windows (32 pixels, scaled by the tray to the panel), with single-color images tinted white for a dark panel; `status.text` (or `title` when there is none) goes in the tooltip. The host can't tell where the icon is, so the popover opens next to the pointer.

Keyboard events in the popover go to the popover's own `document` (get it from an element's `ownerDocument`). The menu bar only updates while the host in the window is running: when the T3 window is closed the icon goes away too, and the extension calls `set` again when the window reopens (on Windows and Linux with T3's "Keep running in tray" on, closing only hides the window and the icon stays).

## T3 internal data

Extensions that declare `"apiVersion": 8` and `"permissions": ["t3-internals"]` can use `host.t3` to read T3's own atoms directly (host 0.8.0 and later); the install dialog and the card show "T3 data". Use it for data the curated APIs (`host.agent` and friends) don't offer, without waiting for the host to add an API. The host gives only read methods and no `set`, and writes still go through the curated APIs. Read-only is a convention, not isolation: you get T3's own objects (for example, the value of `presentationsAtom` is the `Map` T3 caches), so don't mutate them, and don't pass atoms you build yourself to `get` / `subscribe`.

| `host.t3` | Description |
|---|---|
| `atoms` | T3's atom collections as they are (the outer object is frozen; the values are T3's own objects): `server` (per-environment backend data: `configValueAtom(env)`, `settingsValueAtom(env)`, `usageSummary(…)`, …), `threads` (`threadShellAtom`, `hiddenThreadKeysAtom`, …), `threadState(environmentId, threadId)` (the thread detail atom T3 reads when you open a thread: its value is a `Result` whose `value` on success is `{ status, data, error }`; `data` is an `Option`, and when it's `Some`, `value.messages` is `[{ id, role, text, runId, updatedAt, … }]`. Subscribing makes T3 fetch the thread's details, so unsubscribe when you're done), `threadStatus` (the sync state of thread data: `statusAtom`, `quietThreadAtom`), `shells` (the environment backend's shell state, `stateValueAtom(env)`), `environments` (`providersByEnvironmentAtom`: `Map<environment id, providers>`, with limits in each provider's `usageLimits`; `presentationsAtom`: `Map<environment id, { entry: { target: { _tag, label } }, connection: { phase }, serverConfig }>`; the one whose `target._tag` is `"PrimaryConnectionTarget"` is the local environment), `catalog` (`catalogValueAtom`: the registered environments). The session connection collection isn't included because it holds access tokens for remote environments |
| `get(atom)` | The atom's current value; throws after the extension is disabled |
| `subscribe(atom, fn)` | Calls `fn()` when the value changes and returns an unsubscribe function; unsubscribed automatically when the extension is disabled |
| `useAtom(atom)` | React hook that subscribes to the atom's value; returns `undefined` when `atom` is `null` |

These are internal objects from T3's minified code, and their structure follows the T3 version: the host only guarantees that, on the T3 version it targets (see the table in the README), it hands over the collections above. Check T3's code for the shape of each atom's value. Expect to update your extension when T3 updates, and prefer the curated APIs when they cover what you need.

## Will a T3 update break my extension?

When T3 updates, only the host should need to change. How far that holds depends on what your extension uses:

| What you use | After a T3 update |
|---|---|
| The host's curated APIs: everything in this guide and in [UI APIs](ui.en.md) except the two rows below | Nothing to change; the host keeps up. If T3 removes or redesigns a feature, the matching API may return nothing or stop working |
| T3's things passed through as they are: the props of T3's components in `host.ui`, and the fields not listed above inside `providers`, `subagents` and `context` of `chat.overlay` and `host.chat.last()` | The host keeps the names and entry points; the props and fields inside follow T3. Usually nothing to change |
| Not guaranteed: `host.t3`, `row.raw`, and anything that goes around the host (your own `import("/assets/…")`, scanning T3's modules, finding T3's elements by class name or `data-*`, talking to T3's backend WebSocket or database directly) | Can break at any time; you have to keep up yourself |

Don't `import("/assets/<file>.js")` yourself: file names carry a hash and export names are minified letters, so they change in every T3 version and your extension would need an update for each one. If an API is missing, ask for it in the [host repository](https://github.com/ZiHao256/t3code-extensions/issues).

## System capabilities

Extensions that declare `"apiVersion": 8` and `"permissions": ["system"]` can use `host.system` (host 0.8.0 and later); the install dialog and the card show "System":

| `host.system` | Description |
|---|---|
| `notify({ title, body?, silent?, onClick? })` | Shows a system notification (`title` up to 200 characters, `body` up to 2000) and returns `Promise<a function that closes it>`. It uses the same mechanism as T3's own completion alerts: clicking the notification brings the T3 window to the front, then calls `onClick()` (which may be async; errors are logged to the console). Asks for permission when it hasn't been granted yet and throws when it is denied; nothing shows when notifications for T3 Code Extensions are turned off in System Settings. Notifications are closed when the extension is disabled |
| `copy(text)` | Writes text to the system clipboard (through the main process, so it also works when the T3 window isn't in front, for example from a menu bar popover) |
| `openExternal(url)` | Opens a link in the default browser; accepts only `http` and `https`, and throws when the link can't be opened |

## Background extensions

When `entries.server` points to an `.mjs` file, it runs in T3's backend (Node) and can read and write files and run programs with your user permissions. The manifest must declare `"apiVersion": 4` and `"permissions": ["server"]`; the install dialog and the card show "Background". The background script is a single ES module (it can't import other files from the extension package) that exports `activate(t3x)`, which can return a cleanup function called when the extension is disabled. When the same version is disabled and enabled again, `activate` is called again on the same module instance (top-level module state is kept). If activation doesn't finish within 10 seconds, loading fails:

```js
export function activate(t3x) {
  t3x.usage.registerSource({
    driver: "antigravity",
    read: async (ctx) => ({ windows: [{ id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 12.5, resetsAt: "2026-12-01T00:00:00Z", windowDurationMins: 10080 }] }),
  });
}
```

| `t3x` | Description |
|---|---|
| `id`, `version` | The extension's id and version |
| `dataDir` | The extension's own data folder (not guaranteed to exist); deleted when the extension is uninstalled, kept when it is disabled or upgraded |
| `log(...args)` | Writes to T3's backend log |
| `lang()` | The current UI language, `"zh"` or `"en"` (same as `host.lang()`); after a switch, the next call returns the new value |
| `emit(event, data)` | Pushes an event to `host.server.on(event, fn)` in the window (apiVersion 10); see [UI APIs](ui.en.md#pushing-from-the-background-to-the-ui) |
| `handle(name, fn)` | Handles `host.server.call(name, data)` from the window: the value `fn(data)` returns (or resolves to) is the result, and if it throws, the window gets the same message. Returns a function that unregisters it; handlers are removed automatically when the extension is disabled |
| `usage.registerSource({ driver, read })` | Takes over usage reading for a provider; only `antigravity` is supported for now. From 0.1.14 T3 reads these limits itself too, with the official CLI's `agy usage` (CLI 1.5.22 or newer; from 0.1.15 it prefers the `agy` on PATH). From 0.1.15, when the user hasn't allowed T3 to read usage, T3 doesn't read and doesn't call the registered `read(ctx)` (reads the extension starts on its own aren't affected); once an extension takes over, instances signed in with Google (`authMethod` is `oauth-*`) whose sign-in file `antigravity-acp/antigravity-oauth-token` exists are read by the extension, and every other instance is read by T3 (T3 0.1.17 only uses the sign-in file: it copies it into a temporary folder and runs the CLI there without touching the Keychain, and an instance with no sign-in file shows that it needs to sign in; instances T3 has moved to unified sign-in, meaning `antigravity-oauth-token-unified-session` exists and `AGY_UNIFIED_LOGIN` isn't set to something else, are read by T3 too). Before handing a read to the extension the host deletes the sign-in copy 0.1.16 left in `usage-home`, as T3 does, and after the read it checks the sign-in file: if it changed (another account, or the extension's CLI refreshed the token), the result is dropped and read once more. The result of `read(ctx)` appears in T3's native usage panel; when reads happen, how failures show in the panel and which models a used-up limit blocks all follow T3. T3 decides what a window blocks from its `id`, so use the same ids as the windows T3 reads itself (such as `gemini-weekly` or `3p-5h`). When the extension is enabled, disabled or updated, or calls the returned function to hand reading back to T3, T3 cancels the read in progress and reads again right away; a read whose source changed midway is discarded and read again from the current source. Until the new result arrives the panel keeps the last limits, and T3's rule keeps them too if the new source fails to read. An enabled background extension that didn't load doesn't count as taking over (the reason shows on its card), so T3 reads. `ctx`: `instanceId`, `profileDirectory` (T3's config folder for this instance), `authMethod`, `executablePath` (the CLI path T3 resolved, `undefined` when none was found), `environment`. Return `{ windows: [{ id, label, kind: "session"/"weekly"/"monthly"/"other", usedPercent, resetsAt?, windowDurationMins? }] }` and throw on errors (the message shows in the panel); no result within 60 seconds counts as a failure. A timeout only stops waiting: the extension's `read` can't be stopped and may still be running when the next read starts, so the extension has to handle overlapping calls. Only one extension can take over a given provider |

The window and the background script talk through `host.server.call` ↔ `t3x.handle`, so an extension can add its own settings, status and buttons without waiting for new host APIs:

```js
// server.mjs
export function activate(t3x) {
  let hidden = [];
  t3x.handle("setHidden", (ids) => (hidden = ids));
  t3x.handle("status", () => ({ hidden, lang: t3x.lang() }));
}
// web.js (in the settings panel)
const status = await host.server.call("status");
```

Arguments and results must be JSON (arguments up to 256 KB, results up to 4 MB); no result within 50 seconds counts as a failure. The host fills in the extension id from the caller, so an extension can only reach its own background script. The channel is a local socket that T3's backend opens at `<T3 data folder>/t3x-server/rpc.sock`, in a folder only your user can enter.

When a background extension is enabled, disabled or upgraded, the window hands its code to Electron's main process, which writes it to `<T3 data folder>/t3x-server/`; T3's backend notices the change and reloads it without a restart. Only a T3 backend started by this app loads them: when the official T3 Code opens the same data, background extensions don't run and the official app is unaffected.

Background permission isn't a "ceiling" for UI extensions: UI extensions live in T3's window along with the host and can already call T3's own APIs (including opening a terminal and typing into it), so they can run programs with your permissions too. The "Background" note in the dialog describes what the extension does; it is not isolation.
