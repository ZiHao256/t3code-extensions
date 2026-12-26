// T3 Code Extensions 的类型定义（宿主 0.17.0，apiVersion 11）。
// 用法：把这个文件放进自己的扩展仓库，web.js 第一行写 /// <reference path="./t3x.d.ts" />，后台脚本里写
//   /** @param {import("./t3x").T3x} t3x */
// 说明见 docs/writing-extensions.md 和 docs/ui.md。

import type * as ReactNS from "react";

type Disposer = () => void;
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** 给函数时，切语言会重新取。 */
type Text = string | (() => string);
type Icon = ReactNS.ComponentType<{ className?: string }>;
type Component<P = {}> = ReactNS.ComponentType<P>;

export interface ThreadRef {
  environmentId: string;
  threadId: string;
}
/** 和会话有关的位置都收到它；不在会话里时四项都是 null。 */
export interface ThreadContext {
  environmentId: string | null;
  threadId: string | null;
  projectId: string | null;
  title: string | null;
}
export interface Message {
  id: string;
  role: "user" | "assistant" | (string & {});
  text: string;
  streaming: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  runId: string | null;
}
export interface TimelineRow {
  id: string;
  /** T3 的行类型：message、work、thinking、proposed-plan…… */
  kind: string;
  message: Message | null;
  /** T3 自己的行对象，结构跟着 T3 版本走；只给声明了 t3-internals 的扩展。 */
  raw?: unknown;
}

export interface Slots {
  "chat.overlay": Record<string, unknown> & { threadKey: string; environmentId: string | null; threadId: string | null; projectId: string | null; embedded: boolean };
  "composer.effort": { label: string; steps: { id: string; label: string; description?: string | null; isDefault?: boolean }[]; activeIndex: number; defaultIndex: number; disabled: boolean; select(index: number): void };
  app: {};
  "sidebar.top": {};
  "sidebar.section": {};
  "sidebar.footer": {};
  "thread.row": ThreadContext;
  "chat.header": ThreadContext;
  "composer.banner": ThreadContext;
  "composer.toolbar": ThreadContext;
  "message.actions": ThreadContext & { message: Message };
  "timeline.row": ThreadContext & { row: TimelineRow };
}

export interface Page {
  /** 地址是 /ext/<扩展 id>/<id>。 */
  id: string;
  title: Text;
  icon?: Icon;
  Component: Component<{ params: Record<string, unknown> }>;
  /** 标题栏右侧的按钮。 */
  Actions?: Component<{ params: Record<string, unknown> }>;
  /** 内容区宽度，默认 readable；full 不加边距和滚动，自己排。 */
  width?: "readable" | "wide" | "expanded" | "full";
}
export interface Panel {
  id: string;
  title: Text;
  description?: Text;
  icon?: Icon;
  Component: Component<ThreadContext & { visible: boolean; params: Record<string, unknown> }>;
  /** 在“添加标签页”里出不出现，默认出现。 */
  available?(ctx: ThreadContext): boolean;
  order?: number;
}
export interface Command {
  id: string;
  title: Text;
  description?: Text;
  keywords?: string[];
  icon?: Icon;
  /** 如 "mod+shift+b"；mod 在 macOS 上是 ⌘，其他系统是 Ctrl。除了 F1–F12，都要带 mod、ctrl 或 meta。 */
  shortcut?: string;
  when?(ctx: ThreadContext): boolean;
  /** 返回 Promise 时，出错会弹提示。 */
  run(ctx: ThreadContext): unknown;
  order?: number;
}
export interface MenuItem<C> {
  id: string;
  label: Text;
  /** T3 内置的图标名，如 settings、folder、copy。 */
  icon?: string;
  disabled?: boolean;
  destructive?: boolean;
  separatorBefore?: boolean;
  children?: MenuItem<C>[];
  run?(ctx: C): unknown;
}
export interface ProjectContext {
  environmentId: string;
  projectId: string;
  title: string | null;
  path: string | null;
}

type UiName =
  | "Button" | "Input" | "Textarea" | "Checkbox" | "Switch" | "Label" | "Badge" | "Toggle" | "Spinner" | "Skeleton" | "Kbd" | "ScrollArea"
  | "RadioGroup" | "Radio" | "InputGroup" | "InputGroupAddon" | "InputGroupInput"
  | "Select" | "SelectTrigger" | "SelectValue" | "SelectPopup" | "SelectItem" | "SelectGroup" | "SelectLabel" | "SelectSeparator"
  | "Menu" | "MenuTrigger" | "MenuPopup" | "MenuGroup" | "MenuLabel" | "MenuItem" | "MenuCheckboxItem" | "MenuRadioGroup" | "MenuRadioItem" | "MenuSeparator" | "MenuSub" | "MenuSubTrigger" | "MenuSubContent"
  | "Popover" | "PopoverTrigger" | "PopoverPopup" | "PopoverTitle" | "PopoverClose"
  | "Dialog" | "DialogTrigger" | "DialogPopup" | "DialogHeader" | "DialogTitle" | "DialogDescription" | "DialogPanel" | "DialogFooter" | "DialogClose"
  | "Collapsible" | "CollapsibleTrigger" | "CollapsiblePanel"
  | "Alert" | "AlertTitle" | "AlertDescription" | "AlertAction"
  | "Empty" | "EmptyHeader" | "EmptyMedia" | "EmptyTitle" | "EmptyDescription" | "EmptyContent"
  | "SidebarInset" | "SidebarGroup" | "SidebarMenu" | "SidebarMenuItem" | "SidebarMenuButton" | "PageHeader" | "PageContainer";

export type Ui = Record<UiName, Component<any>> & {
  /** 设置页的一节：title，children 是若干 Row。 */
  Section: Component<{ title: ReactNS.ReactNode; children?: ReactNS.ReactNode; [key: string]: unknown }>;
  /** 一行设置：左边标题和说明，右边 control。 */
  Row: Component<{ title: ReactNS.ReactNode; description?: ReactNS.ReactNode; control?: ReactNS.ReactNode; children?: ReactNS.ReactNode; [key: string]: unknown }>;
  /** 悬停提示：render 是被提示的元素。 */
  Tooltip: Component<{ label: ReactNS.ReactNode; render: ReactNS.ReactElement; side?: "top" | "bottom" | "left" | "right"; children?: ReactNS.ReactNode }>;
  Icon: Component<{ name: string; size?: number; className?: string }>;
  /** apiVersion 11：T3 给项目画的图标（设的图标、favicon、字母缩写）。找不到项目时画 fallback。 */
  ProjectIcon: Component<{ environmentId: string; projectId: string; className?: string; fallback?: ReactNS.ReactNode }>;
  /** apiVersion 11：T3 给 provider 画的标志。认不出实例时按 driver 画，driver 也没有时画 fallback。 */
  ProviderIcon: Component<{ environmentId?: string; instanceId?: string | null; driver?: string | null; className?: string; fallback?: ReactNS.ReactNode }>;
  /** composer.banner 位置只显示它。 */
  ComposerBanner: Component<{ variant?: "error" | "warning" | "info" | "success" | "default"; icon?: ReactNS.ReactNode; title: ReactNS.ReactNode; description?: ReactNS.ReactNode; actions?: ReactNS.ReactNode; onDismiss?(): void; dismissLabel?: string; children?: ReactNS.ReactNode }>;
};

export interface LimitAccount {
  /** 宿主编的号，只在这次打开 T3 期间不变，不要存下来。 */
  id: string;
  name: string;
  plan: string | null;
  usedPercent: number;
  remainingPercent: number;
  resetsAt: string | null;
  /** 这个时间窗还剩百分之几的时间；不知道时间窗多长时是 null。 */
  timeLeftPercent: number | null;
  resetCredits: number;
  /** 花费上限设成了 0：这个时间窗里没有额度可用，百分比是用完了。 */
  zeroCap: boolean;
}
export interface LimitWindow {
  id: string;
  kind: "session" | "weekly" | "monthly" | "other";
  label: string | null;
  usedPercent: number;
  remainingPercent: number;
  pace: "ahead" | "on" | "under" | null;
  refill: { at: string; percent: number } | null;
  accounts: LimitAccount[];
}
/** 这里只写了 apiVersion 11 加的，其余的见 docs/writing-extensions.md。 */
export interface Agent {
  useEnvironments(): { environmentId: string; name: string; primary: boolean }[];
  useProviders(): { environmentId: string; instanceId: string; driver: string | null; name: string; enabled: boolean; status: string | null; runtimeModes: string[]; models: { id: string; name: string; isDefault: boolean }[] }[];
  useLimits(options?: { environmentIds?: string[] }): { showUsed: boolean; groups: { id: string; driver: string | null; name: string; color: string; windows: LimitWindow[] }[]; notices: string[] };
  useLastReply(thread: ThreadRef | null): { text: string; at: string | null } | null;
  [key: string]: any;
}

export interface Host {
  id: string;
  manifest: Record<string, any>;
  React: typeof ReactNS;
  h: typeof ReactNS.createElement;
  register<S extends keyof Slots>(slot: S, component: Component<Slots[S]>, options?: { order?: number }): Disposer;
  settings(component: Component<{ ui: Ui }>): void;
  openSettings(): void;
  ui: Ui;
  toast(toast: { type?: "success" | "error" | "warning" | "info"; title: ReactNS.ReactNode; description?: ReactNS.ReactNode }): Promise<unknown>;
  confirm(message: string, options?: { variant?: "default" | "destructive" }): Promise<boolean>;
  contextMenu(items: Record<string, any>[], position: { x: number; y: number }): Promise<string | null>;
  openThread(ref: ThreadRef): void;
  pages: { register(page: Page): Disposer; open(id: string, params?: Record<string, string>): void; useIsOpen(id: string, params?: Record<string, string>): boolean };
  panels: {
    register(panel: Panel): Disposer;
    open(id: string, options?: { thread?: ThreadRef | ThreadContext; params?: Record<string, unknown> }): void;
    close(id: string, options?: { thread?: ThreadRef | ThreadContext }): void;
  };
  commands: { register(command: Command): Disposer };
  menus: {
    register(place: "thread", items: (ctx: ThreadContext) => (MenuItem<ThreadContext> | null | false)[]): Disposer;
    register(place: "project", items: (ctx: ProjectContext) => (MenuItem<ProjectContext> | null | false)[]): Disposer;
  };
  codeBlocks: { register(languages: string | string[], component: Component<ThreadContext & { language: string; code: string; streaming: boolean; native: ReactNS.ReactElement }>): Disposer };
  /** hides 返回 true 的会话不出现在侧栏的会话列表里（搜索仍能找到）；规则变了就取消、重新登记。 */
  sidebar: { hideThreads(hides: (thread: ThreadContext) => boolean): Disposer };
  /** 不给 thread 时是当前会话。side chat 里的按钮要把自己收到的会话传进来。 */
  composer: {
    getText(options?: { thread?: ThreadRef | ThreadContext }): string | null;
    insert(text: string, options?: { thread?: ThreadRef | ThreadContext }): boolean;
    /** agent 正在提问时返回 false，不改草稿。 */
    setText(text: string, options?: { thread?: ThreadRef | ThreadContext }): boolean;
    focus(options?: { thread?: ThreadRef | ThreadContext }): boolean;
  };
  storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): Promise<void>; subscribe(key: string, fn: (value: any) => void): Disposer; use<T>(key: string, fallback: T): T };
  files: { list(): string[]; text(path: string): string | undefined; url(path: string): string | null };
  style(css: string): Disposer;
  onDispose(fn: Disposer): void;
  dom: { composer(): Element | null; modelPicker(target: EventTarget | null): Element | null };
  chat: { last(): Slots["chat.overlay"] | null };
  /** 只有带后台脚本的扩展有。 */
  server?: {
    call<T = any>(name: string, data?: Json): Promise<T>;
    /** 一直拿着最新的一份：先 call(name, data) 取一次交给 fn，之后每次收到 event 都重新取。 */
    watch<T = any>(name: string, event: string, fn: (value: T) => unknown, data?: Json): Disposer;
    /** 逐条收后台用 t3x.emit 推的事件。后台重启过、积压太多丢了一些时调用 onMissed。 */
    on<T = any>(event: string, fn: (data: T) => void, options?: { onMissed?(): void }): Disposer;
  };
  /** 以下几组要在 permissions 里声明，接口见文档。 */
  agent: Agent;
  outputs: { dir(): Promise<string>; read(path: string): Promise<{ bytes: Uint8Array; size: number; modified: number } | null> };
  tray: Record<string, any>;
  t3: Record<string, any>;
  system: { notify(options: { title: string; body?: string; silent?: boolean; onClick?(): void }): Promise<Disposer>; copy(text: string): Promise<void>; openExternal(url: string): Promise<void> };
  lang(): "zh" | "en";
  useLang(): "zh" | "en";
  t(zh: string, en: string): string;
}

/** 后台脚本 activate(t3x) 收到的接口。 */
export interface T3x {
  id: string;
  version: string;
  dataDir: string;
  log(...args: unknown[]): void;
  lang(): "zh" | "en";
  handle<D = any>(name: string, fn: (data: D) => unknown): Disposer;
  /** 推给窗口里的 host.server.on(event, fn) 和 watch；停用后什么都不做，超过 256 KB 抛错。 */
  emit(event: string, data?: Json): void;
  usage: { registerSource(source: { driver: "antigravity"; read(ctx: Record<string, any>): Promise<{ windows: Record<string, any>[] }> }): Disposer };
}

declare global {
  /** web.js 里直接可用。 */
  const host: Host;
}
