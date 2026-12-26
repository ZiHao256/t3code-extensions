// apiVersion 10：T3 界面各处的位置、整页、右侧面板、命令、右键菜单、代码块。
// T3 那边只有 lib/patch-ui.cjs 插进去的几行，全部转到这里；T3 改版时改那边，扩展不用跟着改。

const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
const contributions = { pages: [], panels: [], commands: [], menus: [], codeBlocks: [], hiddenThreads: [] };
const ENTRY_ID_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;
/** 标题这类文字可以给函数，切语言时重新取。 */
const textOf = (v) => String((typeof v === "function" ? v() : v) ?? "");
/** T3 画自己的界面时顺带调用的扩展函数：出错就记下来、用 fallback，不能让 T3 的菜单、命令面板跟着打不开。 */
function safely(e, fn, fallback) {
  try {
    return fn();
  } catch (error) {
    console.error(TAG, e.rec.manifest.id, error);
    return fallback;
  }
}
const iconOf = (e, props, fallback = null) => (e?.icon ? h(Guard, { key: e.key, rec: e.rec, fallback }, h(e.icon, props)) : fallback);

function needUiApi(rec, what) {
  if (rec.manifest.apiVersion < UI_API_VERSION) throw new Error(L(`${what} 需要 apiVersion ${UI_API_VERSION}`, `${what} needs apiVersion ${UI_API_VERSION}`));
}

// ---------- 当前会话 ----------

// 正开着的聊天视图；在设置、用量这些页面时是 null（lastChat 则一直留着最后一个会话）。
let activeChat = null;
const setActiveChat = (chat) => void (activeChat = chat);

const threadOf = (ref) => (ref?.environmentId && ref?.threadId ? { environmentId: ref.environmentId, threadId: ref.threadId } : null);
const chatKeyOf = (ref) => `${ref.environmentId}:${ref.threadId}`;

// 开着的每个会话的输入框，side chat 也算（弹窗里没有 ChatOverlay，不算）：会话 -> { handle, prompt, target, setPrompt }，见 lib/patch.cjs 的 CHAT_COMPOSER
const composers = new Map();
function trackComposer(chat, composer) {
  if (!composer || !threadOf(chat)) return;
  const key = chatKeyOf(chat);
  composers.set(key, composer);
  return () => void (composers.get(key) === composer && composers.delete(key));
}

/** 会话的 { environmentId, threadId, projectId, title }。T3 各处给的引用里没有项目，从会话列表里补；草稿还不在列表里，用当前聊天的。 */
function threadContext(ref) {
  const id = threadOf(ref);
  if (!id) return { environmentId: null, threadId: null, projectId: null, title: null };
  const shell = bind.threadShell(id);
  return { ...id, projectId: shell?.projectId ?? draftProject(id), title: shell?.title ?? null };
}
const draftProject = (ref) => (ref && lastChat?.threadId === ref.threadId && lastChat.environmentId === ref.environmentId ? (lastChat.projectId ?? null) : null);
const currentContext = () => threadContext(activeChat);

/** 有会话的地方按会话算开没开，侧栏、整页、命令这些和会话无关的只要在任何一处开着就算。 */
const visibleIn = (rec, ctx) => rec.status === "on" && (ctx?.environmentId ? enabledAt(rec, ctx) : shouldRun(rec));
/** 菜单、命令面板画出来之后，扩展可能已经停用或取消了这一项：执行前再看一次。 */
const live = (e, ctx) => !e.gone && visibleIn(e.rec, ctx);

// ---------- 挂载点 ----------

const messageCache = new WeakMap(); // T3 的消息对象 -> 给扩展的那份：同一条消息引用不变，memo 过的组件不会白白重绘
function messageOf(m) {
  if (!m) return null;
  if (!messageCache.has(m)) {
    const { id, role, text = "", streaming = false, createdAt = null, updatedAt = null, runId = null } = m;
    messageCache.set(m, Object.freeze({ id, role, text, streaming: !!streaming, createdAt, updatedAt, runId }));
  }
  return messageCache.get(m);
}

const SLOT_PROPS = {
  "message.actions": ({ message }) => ({ message: messageOf(message) }),
  // raw 是 T3 自己的行对象，结构跟着 T3 版本走：只给声明了 t3-internals 的扩展
  "timeline.row": ({ row }, rec) => ({ row: { id: row.id, kind: row.kind, message: messageOf(row.message), raw: hasT3(rec) ? row : undefined } }),
};

/** 界面补丁里的 <t3xHost.Slot name="…" thread={…} />。没有扩展用这个位置时什么都不画。 */
function Slot(props) {
  useHostVersion();
  return slotEntries[props.name].length ? h(SlotEntries, props) : null;
}
function SlotEntries({ name, thread, ...rest }) {
  useLang();
  React.useSyncExternalStore(subscribeChat, () => draftProject(thread)); // 草稿的项目由聊天视图画完才报上来
  const ctx = thread === undefined ? null : threadContext(thread);
  return slotEntries[name]
    .filter((e) => visibleIn(e.rec, ctx))
    .map((e) => h(Guard, { key: e.key, rec: e.rec, fallback: null }, h(e.Component, { ...ctx, ...SLOT_PROPS[name]?.(rest, e.rec) })));
}

// ---------- 整页 ----------

// 由 main 模块里的 t3xApp 交进来（T3 路由的 navigate）；没有时退回改地址栏，T3 桌面版用 hash 路由。
let navigate = null;
const setNavigate = (fn) => void (navigate = fn);
function goTo(path, search) {
  if (navigate) return void navigate({ to: path, search: search ?? {} });
  const query = new URLSearchParams(search ?? {}).toString();
  location.hash = `#${path}${query ? `?${query}` : ""}`;
}
const openThread = (ref) => {
  const id = threadOf(ref);
  if (!id) throw new Error(L("会话参数无效", "Invalid thread"));
  goTo(`/${encodeURIComponent(id.environmentId)}/${encodeURIComponent(id.threadId)}`);
};

function Missing({ what }) {
  const { Empty, EmptyHeader, EmptyTitle, EmptyDescription } = bind.ui;
  return h(
    Empty,
    null,
    h(EmptyHeader, null, h(EmptyTitle, null, what), h(EmptyDescription, null, L("扩展已停用或已移除。", "The extension is disabled or was removed."))),
  );
}

// 正开着的扩展页面，给 host.pages.useIsOpen 用。
let openPage = null; // { extensionId, pageId, search }
const pageWatchers = new Set();
function setOpenPage(page) {
  openPage = page;
  for (const fn of [...pageWatchers]) fn();
}
const subscribePage = (fn) => (pageWatchers.add(fn), () => pageWatchers.delete(fn));
/** params 里写了的都对上才算；地址里的参数会被 T3 的路由转成数字、布尔，所以按文字比。 */
const isPageOpen = (extensionId, pageId, params) =>
  openPage?.extensionId === extensionId && openPage.pageId === pageId && Object.entries(params ?? {}).every(([k, v]) => String(openPage.search[k] ?? "") === String(v ?? ""));

/** 路由 /ext/<扩展>/<页面>：标题栏和内容区照 T3 自己的页面排。 */
function PageView({ extensionId, pageId, search }) {
  useHostVersion();
  useLang();
  const { SidebarInset, PageHeader, PageContainer } = bind.ui;
  const page = contributions.pages.find((e) => e.rec.manifest.id === extensionId && e.id === pageId && visibleIn(e.rec));
  const params = search ?? {};
  React.useLayoutEffect(() => {
    const mine = { extensionId, pageId, search: params };
    setOpenPage(mine);
    return () => void (openPage === mine && setOpenPage(null));
  }, [extensionId, pageId, JSON.stringify(params)]);
  const guard = (node, fallback = null) => h(Guard, { key: page.key, rec: page.rec, fallback }, node);
  const failed = () => h("p", { className: "t3x-error p-6" }, L("页面出错了，可以在 设置 → 扩展 里看原因。", "This page ran into an error. See Settings → Extensions."));
  const body = page ? guard(h(page.Component, { params }), failed()) : h(Missing, { what: L("找不到这个页面", "Page not found") });
  return h(
    SidebarInset,
    { className: "h-dvh min-h-0 overflow-hidden overscroll-y-none" },
    h(
      "div",
      { className: "flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background" },
      h(
        PageHeader,
        { electron: !!window.desktopBridge },
        iconOf(page, { className: "size-4 shrink-0 text-muted-foreground" }),
        h("h1", { className: "min-w-0 flex-1 truncate text-sm font-medium" }, page ? safely(page, () => textOf(page.title), "") : ""),
        page?.Actions ? guard(h(page.Actions, { params })) : null,
      ),
      page?.width === "full"
        ? h("div", { className: "flex min-h-0 min-w-0 flex-1 flex-col" }, body)
        : h("div", { className: "topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto" }, h(PageContainer, { width: page?.width ?? "readable" }, body)),
    ),
  );
}

// ---------- 右侧面板 ----------

// 标签页存在 T3 自己的面板状态里（kind 是 t3x）；写盘时由补丁滤掉，官方版读到同一份数据也认得。
const panelParams = new Map(); // `${标签页所在的会话}|${surfaceId}` -> { thread 从哪个会话打开的, params }
const surfaceOf = (e) => ({ id: `t3x:${e.rec.manifest.id}:${e.id}`, kind: "t3x", extensionId: e.rec.manifest.id, panelId: e.id });
const panelKey = (ref, id) => `${chatKeyOf(ref)}|${id}`;
const panelFor = (s) => contributions.panels.find((e) => e.rec.manifest.id === s.extensionId && e.id === s.panelId);
const panelTitle = (s) => {
  const e = panelFor(s);
  return (e && safely(e, () => textOf(e.title), "")) || L("扩展", "Extension");
};
/** 标签页在 T3 那边关掉时不通知宿主：下次打开面板时顺手清掉它们的 params。 */
function dropPanelParams() {
  const threads = bind.panels.getState().byThreadKey;
  for (const key of [...panelParams.keys()]) {
    const at = key.indexOf("|");
    if (!threads[key.slice(0, at)]?.surfaces.some((s) => s.id === key.slice(at + 1))) panelParams.delete(key);
  }
}

function openPanel(e, ref, params) {
  const thread = threadOf(ref ?? activeChat);
  if (!thread) throw new Error(L("先打开一个会话", "Open a thread first"));
  const surface = surfaceOf(e);
  dropPanelParams();
  panelParams.set(panelKey(bind.panelThread(thread), surface.id), { thread, params: params ?? {} }); // side chat 打开的，T3 放进它主会话的面板里
  bind.panels.getState().open(thread, surface);
  bump(); // 已经开着时让它拿到新的 params
}
function closePanel(e, ref) {
  const thread = threadOf(ref ?? activeChat);
  if (thread) bind.panels.getState().closeSurface(thread, surfaceOf(e).id);
}

function PanelIcon({ surface, className = "size-3 shrink-0" }) {
  useHostVersion();
  return iconOf(panelFor(surface), { className }, t3xIcon("plugin", 12, "shrink-0"));
}

function PanelSurface({ threadRef, surface, visible }) {
  useHostVersion();
  useLang();
  const entry = panelFor(surface);
  const from = panelParams.get(panelKey(threadRef, surface.id));
  const ctx = threadContext(from?.thread ?? threadRef);
  if (!entry || !visibleIn(entry.rec, ctx)) return h(Missing, { what: L("面板不可用", "Panel unavailable") });
  const failed = h("p", { className: "t3x-error p-4" }, L("面板出错了，可以在 设置 → 扩展 里看原因。", "This panel ran into an error. See Settings → Extensions."));
  return h(
    Guard,
    { key: entry.key, rec: entry.rec, fallback: failed },
    h("div", { className: "h-full min-h-0 overflow-auto" }, h(entry.Component, { ...ctx, visible: visible !== false, params: from?.params ?? {} })),
  );
}

/** 面板的“添加标签页”菜单和空面板里的列表：格式照 T3 的条目，快捷键按顺序给 1、2、3……会话由面板自己报（弹出的窗口里不是当前会话），key 是 T3 的“环境:会话”。 */
function panelActions(environmentId, key) {
  const ctx = threadContext({ environmentId, threadId: key?.slice(`${environmentId}:`.length) });
  if (!ctx.threadId) return [];
  return contributions.panels
    .flatMap((e) => safely(e, () => (visibleIn(e.rec, ctx) && (e.available?.(ctx) ?? true) ? [{ e, label: textOf(e.title), description: textOf(e.description) }] : []), []))
    .map(({ e, label, description }, i) => ({
      label,
      description,
      icon: (p) => h(PanelIcon, { ...p, surface: surfaceOf(e) }),
      shortcut: String(i + 1),
      available: true,
      disabledReason: null,
      onClick: () => runContributed(e, ctx, () => openPanel(e, ctx)), // 列表画出来时的会话，不是点的时候的
    }));
}

// ---------- 命令：命令面板和快捷键 ----------

async function runContributed(e, ctx, run) {
  try {
    if (!live(e, ctx)) throw new Error(L("扩展已停用", "The extension is disabled"));
    await run?.(ctx);
  } catch (error) {
    console.error(TAG, e.rec.manifest.id, error);
    const name = safely(e, () => textOf(e.title), "") || localized(e.rec.manifest, "name");
    showToast({ type: "error", title: L(`“${name}”没有完成`, `“${name}” failed`), description: String(error?.message ?? error) });
  }
}
/** 按执行这一刻的会话来：命令面板开着时可能已经换了会话。 */
const runCommand = (e) => {
  const ctx = currentContext();
  return runContributed(e, ctx, (c) => {
    if (!activeCommands(ctx).includes(e)) throw new Error(L("在当前会话里不能用", "Not available in this thread"));
    return e.run(c);
  });
};
const activeCommands = (ctx) => contributions.commands.filter((e) => visibleIn(e.rec, ctx) && safely(e, () => e.when?.(ctx) ?? true, false));

/** T3 命令面板每次打开时来取；iconClass 是 T3 自己给条目图标用的样式。 */
function paletteItems(iconClass) {
  const ctx = currentContext();
  const item = (e) => ({
    kind: "action",
    value: `t3x:${e.rec.manifest.id}:${e.id}`,
    searchTerms: [textOf(e.title), localized(e.rec.manifest, "name"), ...(e.keywords ?? [])],
    title: textOf(e.title),
    ...(e.description ? { description: textOf(e.description) } : {}),
    icon: iconOf(e, { className: iconClass }, t3xIcon("plugin", 16, iconClass)),
    ...(e.shortcut ? { titleTrailingContent: h(bind.ui.Kbd, { className: "ms-auto" }, t3xShortcutLabel(e.shortcut, isMac)) } : {}),
    run: () => runCommand(e),
  });
  return activeCommands(ctx).flatMap((e) => safely(e, () => [item(e)], []));
}

function onShortcut(ev) {
  if (ev.defaultPrevented || ev.isComposing || ev.repeat) return; // T3 自己的快捷键先处理，它拦下的不算
  const hit = activeCommands(currentContext()).find((e) => t3xMatchShortcut(e.shortcut, ev));
  if (!hit) return;
  ev.preventDefault();
  runCommand(hit);
}

// ---------- 会话和项目的右键菜单 ----------

const MENU_CONTEXT = {
  thread: (ref) => threadContext(ref),
  project: (p) => ({ environmentId: p.environmentId, projectId: p.id, title: p.displayName ?? p.title ?? null, path: p.workspaceRoot ?? null }),
};
/** 问扩展要菜单项。返回 [{ e, items: 给 T3 的, runs: 菜单项 id -> run }]。 */
function menuEntries(place, ctx) {
  const wrap = (e, item) => ({
    id: `t3x:${e.key}:${item.id}`,
    label: textOf(item.label),
    ...(item.icon ? { icon: item.icon } : {}),
    ...(item.disabled ? { disabled: true } : {}),
    ...(item.destructive ? { destructive: true } : {}),
    ...(item.separatorBefore ? { separatorBefore: true } : {}),
    ...(item.children ? { children: item.children.map((c) => wrap(e, c)) } : {}),
  });
  const flat = (items) => items.flatMap((i) => [i, ...flat(i.children ?? [])]);
  return contributions.menus
    .filter((e) => e.place === place && visibleIn(e.rec, ctx))
    .flatMap((e) => {
      const make = () => {
        const items = (e.items(ctx) ?? []).filter(Boolean);
        return [{ e, items: items.map((i) => wrap(e, i)), runs: new Map(flat(items).map((i) => [`t3x:${e.key}:${i.id}`, i.run])) }];
      };
      return safely(e, make, []);
    });
}
const shownMenus = new WeakMap(); // T3 传来的会话或项目 -> 画出来的那份菜单：点到的一定是看到的那一项
function withMenu(place, target, items) {
  const ctx = MENU_CONTEXT[place](target);
  if (!ctx.environmentId) return items;
  const entries = menuEntries(place, ctx);
  shownMenus.set(target, { ctx, entries });
  return t3xInsertMenu(items, entries.flatMap((m) => m.items));
}
/** 点的是扩展的菜单项就执行并返回 true。 */
function runMenu(place, target, id) {
  if (typeof id !== "string" || !id.startsWith("t3x:")) return false;
  const { ctx, entries } = shownMenus.get(target);
  const hit = entries.find((m) => m.runs.has(id));
  runContributed(hit.e, ctx, hit.runs.get(id));
  return true;
}

// ---------- 侧栏的会话列表 ----------

/** 有没有要藏的、规则变没变：没有时是 0。 */
const hidingVersion = () => (contributions.hiddenThreads.length ? hostVersion : 0);
const listed = new WeakMap(); // T3 的会话数组 -> { version, out }：没有变化时给同一个数组，T3 那边才不会重画
/** 去掉扩展用 host.sidebar.hideThreads 藏起来的会话。 */
function listThreads(threads) {
  const seen = listed.get(threads);
  if (seen?.version === hostVersion) return seen.out;
  const hidden = (t) => {
    const ctx = { environmentId: t.environmentId, threadId: t.id, projectId: t.projectId ?? null, title: t.title ?? null };
    return contributions.hiddenThreads.some((e) => visibleIn(e.rec, ctx) && safely(e, () => e.hides(ctx) === true, false));
  };
  const kept = threads.filter((t) => !hidden(t));
  const out = kept.length === threads.length ? threads : kept;
  listed.set(threads, { version: hostVersion, out });
  return out;
}

// ---------- 代码块 ----------

/** 围栏代码块：有扩展认这种语言就交给它画，出错退回 T3 自己画的 native。 */
function CodeBlock({ language, code, streaming, native, thread }) {
  useHostVersion();
  const lang = String(language ?? "").toLowerCase();
  const ctx = threadContext(thread);
  const entry = contributions.codeBlocks.filter((e) => e.languages.includes(lang) && visibleIn(e.rec, ctx)).at(-1);
  return entry ? h(Guard, { key: entry.key, rec: entry.rec, fallback: native }, h(entry.Component, { ...ctx, language: lang, code, streaming: !!streaming, native })) : native;
}

// ---------- 交给扩展的接口 ----------

function uiApi(rec, life) {
  const guarded = (what) => {
    needUiApi(rec, what);
    if (!life.alive) throw new Error(L("扩展已停用", "The extension is disabled"));
  };
  const checkId = (kind, item) => {
    if (typeof item?.id !== "string" || !ENTRY_ID_RE.test(item.id)) throw new Error(L(`${kind} 的 id 无效：${item?.id}`, `Invalid ${kind} id: ${item?.id}`));
    if (contributions[kind].some((e) => e.rec === rec && e.id === item.id)) throw new Error(L(`${kind} 里已经有 ${item.id}`, `${kind} already has ${item.id}`));
  };
  const need = (ok, zh, en) => {
    if (!ok) throw new Error(L(zh, en));
  };
  const isComponent = (C) => typeof C === "function" || (typeof C === "object" && Boolean(C?.$$typeof) && !React.isValidElement(C)); // memo、forwardRef、lazy 是对象
  const mine = (kind, id) => {
    const e = contributions[kind].find((x) => x.rec === rec && x.id === id);
    need(e, `${kind} 里没有 ${id}`, `${kind} has no ${id}`);
    return e;
  };
  const composer = (options) => {
    guarded("host.composer");
    const thread = threadOf(options?.thread ?? activeChat);
    const c = thread && composers.get(chatKeyOf(thread));
    return c?.handle.current ? c : null;
  };
  return {
    /** T3 自己的组件，和设置面板 props 里的 ui 是同一套，多了对话框、菜单、侧栏等。 */
    ui: hostUi,
    toast: (toast) => (guarded("host.toast"), showToast(toast)),
    /** 打开一个会话。 */
    openThread: (ref) => (guarded("host.openThread"), openThread(ref)),
    pages: {
      register(page) {
        guarded("host.pages");
        checkId("pages", page);
        need(isComponent(page.Component) && page.title, "整页需要 title 和 Component", "A page needs a title and a Component");
        const { id, title, icon, Component, Actions, width } = page;
        return addEntry(contributions.pages, rec, life, { id, title, icon, Component, Actions, width });
      },
      open: (id, params) => (guarded("host.pages"), mine("pages", id), goTo(`/ext/${rec.manifest.id}/${id}`, params)),
      /** hook：这个页面是不是正开着，给侧栏入口标选中状态；给了 params 时参数也要对上。 */
      useIsOpen: (id, params) => React.useSyncExternalStore(subscribePage, () => isPageOpen(rec.manifest.id, id, params)),
    },
    panels: {
      register(panel) {
        guarded("host.panels");
        checkId("panels", panel);
        need(isComponent(panel.Component) && panel.title, "面板需要 title 和 Component", "A panel needs a title and a Component");
        const { id, title, description, icon, Component, available, order = 0 } = panel;
        return addEntry(contributions.panels, rec, life, { id, title, description, icon, Component, available, order });
      },
      open: (id, { thread, params } = {}) => (guarded("host.panels"), openPanel(mine("panels", id), thread, params)),
      close: (id, { thread } = {}) => (guarded("host.panels"), closePanel(mine("panels", id), thread)),
    },
    commands: {
      register(command) {
        guarded("host.commands");
        checkId("commands", command);
        need(typeof command.run === "function" && command.title, "命令需要 title 和 run", "A command needs a title and a run function");
        const shortcut = command.shortcut === undefined ? null : t3xParseShortcut(command.shortcut, isMac);
        need(command.shortcut === undefined || shortcut, `快捷键写法不对：${command.shortcut}`, `Invalid shortcut: ${command.shortcut}`);
        const { id, title, description, keywords, icon, when, run, order = 0 } = command;
        return addEntry(contributions.commands, rec, life, { id, title, description, keywords, icon, when, run, shortcut, order });
      },
    },
    menus: {
      /** place："thread" | "project"。items(ctx) 返回 [{ id, label, icon?, disabled?, destructive?, separatorBefore?, children?, run(ctx) }]。 */
      register(place, items) {
        guarded("host.menus");
        need(Object.hasOwn(MENU_CONTEXT, place) && typeof items === "function", "host.menus.register(\"thread\" 或 \"project\", 函数)", 'Use host.menus.register("thread" or "project", function)');
        return addEntry(contributions.menus, rec, life, { place, items });
      },
    },
    sidebar: {
      /** hides(会话) 返回 true 的不出现在侧栏的会话列表里，搜索仍然能找到。规则变了就取消、重新登记一次。 */
      hideThreads(hides) {
        guarded("host.sidebar");
        need(typeof hides === "function", "host.sidebar.hideThreads 要一个函数", "host.sidebar.hideThreads needs a function");
        return addEntry(contributions.hiddenThreads, rec, life, { hides });
      },
    },
    codeBlocks: {
      register(languages, Component) {
        guarded("host.codeBlocks");
        const list = [languages].flat().map((l) => String(l).toLowerCase());
        need(list.length && isComponent(Component), "代码块需要语言和组件", "A code block needs languages and a component");
        return addEntry(contributions.codeBlocks, rec, life, { languages: list, Component });
      },
    },
    /** 会话的输入框，不给 thread 时是当前会话的；那个会话没开着时 getText 返回 null，其余返回 false。 */
    composer: {
      getText: (options) => composer(options)?.handle.current.readSnapshot().value ?? null,
      insert: (text, options) => composer(options)?.handle.current.insertTextAtEnd(String(text), { ensureLeadingBoundary: true }) ?? false,
      setText(text, options) {
        const c = composer(options);
        if (!c || c.handle.current.getSendContext().answeringPendingUserInput) return false; // agent 在提问时输入框里是给它的回答，草稿还留着，不能盖掉
        const value = String(text);
        c.prompt.current = value;
        c.setPrompt(c.target, value);
        c.handle.current.resetCursorState({ prompt: value, cursor: value.length });
        return true;
      },
      focus(options) {
        const c = composer(options);
        c?.handle.current.focusAtEnd();
        return !!c;
      },
    },
  };
}

const hostUi = Object.freeze({
  ...bind.ui,
  /** 24×24 的线条图标，名字见 host/icons.js。 */
  Icon: ({ name, size = 16, className }) => t3xIcon(name, size, className),
  ProjectIcon,
  ProviderIcon,
  /** composer.banner 位置用的横幅，和 T3 自己的提示排在一起：{ variant?, icon?, title, description?, actions?, onDismiss?, children? }。那个位置只显示横幅。 */
  ComposerBanner: (item) => h(bind.banner.Attachment, null, h(bind.banner.Item, { item })),
});
/** 设置页自己的 Section、Row 等按那一页的样子画，其余的用 hostUi 补上。 */
let settingsKit = null;
const settingsUi = (ui) => (settingsKit ??= { ...hostUi, ...ui });

function bootSlots() {
  window.addEventListener("keydown", onShortcut);
}
