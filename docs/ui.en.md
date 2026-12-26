[← Back to README](../README.en.md) · [简体中文](ui.md) | **English**

# UI APIs (apiVersion 10)

Since host 0.15.0, extensions can add to T3's sidebar, thread header, composer, messages, timeline and right panel, and can have their own pages, commands, shortcuts and context menu items, all built from T3's own components. Declare `"apiVersion": 10` in the manifest.

- Full example: [examples/ui-tour](../examples/ui-tour) uses every slot and API once. Install it from Settings → Extensions → Add local extension to compare.
- Type definitions: [types/t3x.d.ts](../types/t3x.d.ts). Copy it into your repository for completion.

## Slots

`host.register(slot, Component, { order? })`; a lower `order` comes first, the default is 0. Every extension in a slot is shown; a component that returns `null` takes no space.

| slot | Where | props |
|---|---|---|
| `app` | Nowhere. Stays mounted across pages; a good place for listeners | none |
| `sidebar.top` | Top of the sidebar, below search; doesn't scroll | none |
| `sidebar.section` | Above the thread list; scrolls with it and hides while searching threads | none |
| `sidebar.footer` | The icon row at the bottom of the sidebar | none |
| `thread.row` | Right side of the first line of each sidebar thread | thread |
| `chat.header` | Right side of the thread header | thread |
| `composer.banner` | Above the composer; shows only `ui.ComposerBanner` | thread |
| `composer.toolbar` | The composer toolbar, left of the send button | thread |
| `message.actions` | The button row under each message | thread + `message` |
| `timeline.row` | Below each timeline row | thread + `row` |

"thread" means `environmentId`, `threadId`, `projectId` and `title`. `message` is `{ id, role, text, streaming, createdAt, updatedAt, runId }`; `row` is `{ id, kind, message }`, plus `row.raw` (T3's own row object) for extensions that declare `t3-internals`.

Thread slots check whether the extension is on for that thread's project. Places that don't belong to a thread, such as the sidebar and pages, show as long as the extension is on anywhere.

- Side chats have these slots too. When a component uses the composer or a panel, pass the thread it received, for example `host.composer.insert(text, { thread: props })`; otherwise the main thread is affected.
- `message.actions` can render more than once for one message (when several user messages follow each other), and automatic messages don't have this row, so don't do "once per message" work inside the component.

## Pages

```js
host.pages.register({ id: "home", title: () => host.t("首页", "Home"), icon: Bot, Component: Home, Actions: HomeActions, width: "readable" });
host.pages.open("home", { item: "3" }); // the component receives params.item
```

The address is `/ext/<extension id>/<page id>`. The host lays out the header and content width (`readable` / `wide` / `expanded` / `full`) like T3's own pages; `Actions` renders on the right of the header. `host.pages.useIsOpen(id, params?)` is a hook for marking a sidebar entry as active; when a page has several entries, tell them apart with `params`, as in `useIsOpen("home", { item: "3" })`.

## Right panel

```js
host.panels.register({ id: "info", title: "Info", icon: Bot, Component: Info, available: (ctx) => !!ctx.projectId });
host.panels.open("info", { params: { tab: "log" } }); // current thread by default, or pass thread
```

Panels appear in the right panel's "add tab" menu. The component receives the thread, `visible` and `params`. Panel tabs don't survive a restart.

## Commands, shortcuts, context menus

```js
host.commands.register({ id: "new", title: "New", keywords: ["add"], shortcut: "mod+shift+n", when: (ctx) => !!ctx.threadId, run: (ctx) => {} });
host.menus.register("thread", (ctx) => [{ id: "send", label: "Hand over", run: (ctx) => {} }]);
```

Commands show up in T3's command palette when the extension is on for the current thread's project; outside a thread, when it is on anywhere. `mod` is ⌘ on macOS and Ctrl elsewhere. Except for F1–F12, a shortcut must include `mod`, `ctrl` or `meta` so it doesn't get in the way of typing. When a shortcut clashes with one of T3's, T3 wins. Menu places are `"thread"` (sidebar threads and the thread title) and `"project"` (sidebar projects); items go right before the "Delete" group and can have `children`. If `run` throws, the host shows a toast and T3 is unaffected.

## The sidebar's thread list

```js
const off = host.sidebar.hideThreads((thread) => thread.projectId === mine);
```

Threads for which this returns `true` are left out of the sidebar's thread list, which suits threads that already have their own entry point. Only the list changes: search still finds them, the threads themselves are untouched, and they come back as soon as the extension is turned off. When the data behind the rule changes, call `off()` and register again.

## Code blocks

```js
host.codeBlocks.register(["dot", "graphviz"], ({ code, streaming, native }) => (streaming ? native : h(Graph, { code })));
```

Fenced code blocks in that language are yours to draw; the component also receives the thread it is in. `native` is T3's original rendering, which is also the fallback on errors. When several extensions claim a language, the last enabled one wins.

## Components, toasts, composer, navigation

- `host.ui`: T3's own components, usable in settings panels, pages and dialogs: buttons, inputs, selects, switches, menus, popovers, dialogs, alerts, empty states, sidebar rows, and `Section` / `Row` for settings. All names are in the type definitions; `host.ui.Icon` draws line icons (names in `host/icons.js`). Host 0.17.0 and later (apiVersion 11) add two that draw T3's icons by id: `ProjectIcon({ environmentId, projectId, className, fallback })` for a project, and `ProviderIcon({ environmentId, instanceId, driver, className, fallback })` for a provider's logo (drawn by `driver` when the instance isn't known). They draw `fallback` when there is nothing to show; set the size with `className`, and put the class `dark` on a parent element when your interface is always dark. They work like the components of the same name in T3's source (Base UI underneath).
- `host.toast({ type, title, description })`: T3's toast; `type` is `success` / `error` / `warning` / `info`.
- `host.composer.getText()` / `insert(text)` / `setText(text)` / `focus()`: the current thread's composer. The last argument can be `{ thread }` to address another open thread, such as a side chat. If that thread isn't open, `getText` returns `null` and the others return `false`. While an agent is asking a question the composer holds your answer to it, so `setText` returns `false` and leaves the draft alone.
- `host.openThread({ environmentId, threadId })`: opens a thread.

Titles and similar text can be functions (`() => host.t("中文", "English")`), which are read again when the language changes.

## Pushing from the background to the UI

```js
// server.mjs
t3x.handle("state", () => ({ count }));
t3x.emit("changed"); // count changed
// web.js
React.useEffect(() => host.server.watch("state", "changed", setState), []);
```

To show background state in the UI, use `watch(callName, eventName, fn)`: it fetches once, fetches again on every event, never lets an older result replace a newer one, and reconnects after the background restarts.

To receive events one by one, such as log lines, use `host.server.on(eventName, fn, { onMissed })`. Each event can be up to 256 KB; `emit` throws beyond that. Events aren't queued while nobody listens. `onMissed` runs when the background restarted or too many events piled up and some were dropped. Events and `host.server.call` results can arrive in either order, so don't let a late `call` result replace newer data from an event.

## What isn't available

- Extensions can't approve an agent's permission requests for you.
- The background has no public HTTP route; start your own server in the background script if you need one.
- Extensions can't register agent tools; start an MCP server in the background script and add it in T3's MCP settings.
