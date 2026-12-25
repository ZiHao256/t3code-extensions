// 每个界面位置各放一个小标记，再各登记一个整页、面板、命令、菜单和代码块。
const { h, React, ui, t } = host;
const { Icon } = ui;
const Bot = ({ className }) => h(Icon, { name: "bot", className });

const chip = (label) => h(ui.Badge, { variant: "outline", size: "sm" }, label);

/** 后台的时间：先取一次，后台说变了再取。 */
function useTick() {
  const [time, setTime] = React.useState(null);
  React.useEffect(() => host.server.watch("now", "tick", (r) => setTime(r.time)), []);
  return time;
}

function Section() {
  host.useLang();
  const open = host.pages.useIsOpen("tour");
  return h(
    ui.SidebarGroup,
    null,
    h(
      ui.SidebarMenu,
      null,
      h(ui.SidebarMenuItem, null, h(ui.SidebarMenuButton, { isActive: open, onClick: () => host.pages.open("tour", { from: "sidebar" }) }, h(Bot), h("span", { className: "truncate" }, t("分区里的一行", "A row in a section")))),
    ),
  );
}

function Page({ params }) {
  host.useLang();
  const time = useTick();
  const [open, setOpen] = React.useState(false);
  return h(
    React.Fragment,
    null,
    h(
      ui.Section,
      { title: t("整页", "Page") },
      h(ui.Row, { title: t("参数", "Params"), description: JSON.stringify(params) }),
      h(ui.Row, { title: t("后台推来的时间", "Time from the background"), description: time ?? "…" }),
      h(ui.Row, { title: t("对话框", "Dialog"), description: t("T3 自己的组件", "T3’s own components"), control: h(ui.Button, { size: "sm", variant: "outline", onClick: () => setOpen(true) }, t("打开", "Open")) }),
    ),
    h(
      ui.Dialog,
      { open, onOpenChange: setOpen },
      h(
        ui.DialogPopup,
        null,
        h(ui.DialogHeader, null, h(ui.DialogTitle, null, t("对话框", "Dialog")), h(ui.DialogDescription, null, t("标题、内容、按钮都按 T3 的样子排。", "Laid out like T3’s own dialogs."))),
        h(ui.DialogPanel, null, h(ui.Input, { placeholder: t("随便写点什么", "Type something") })),
        h(ui.DialogFooter, null, h(ui.Button, { onClick: () => setOpen(false) }, t("好", "Done"))),
      ),
    ),
  );
}

function PageActions() {
  return h(
    ui.Menu,
    null,
    h(ui.MenuTrigger, { render: h(ui.Button, { size: "icon-sm", variant: "ghost", "aria-label": t("更多", "More") }) }, h(Icon, { name: "more" })),
    h(ui.MenuPopup, { align: "end" }, h(ui.MenuItem, { onClick: () => host.openSettings() }, h(Icon, { name: "settings" }), t("设置", "Settings"))),
  );
}

const Panel = ({ title, params, visible }) => h("div", { className: "flex flex-col gap-2 p-4 text-sm" }, h("p", null, `${title ?? ""}`), h("p", { className: "text-muted-foreground" }, JSON.stringify({ params, visible })));

host.register("app", () => null); // 常驻、不画东西的组件也可以，适合放监听
host.register("sidebar.top", () => h("div", { className: "px-2 py-1" }, chip("sidebar.top")));
host.register("sidebar.section", Section);
host.register("sidebar.footer", () => h(ui.SidebarMenuItem, { className: "shrink-0" }, h(ui.Tooltip, { label: "sidebar.footer", render: h(ui.SidebarMenuButton, { size: "icon", "aria-label": "sidebar.footer", onClick: () => host.pages.open("tour") }) }, h(Bot))));
host.register("thread.row", () => h("span", { className: "size-1.5 shrink-0 rounded-full bg-info", title: "thread.row" }));
host.register("chat.header", (thread) => h(ui.Button, { size: "xs", variant: "ghost", onClick: () => host.panels.open("info", { thread, params: { from: "header" } }) }, "chat.header"));
host.register("composer.banner", () => {
  const [open, setOpen] = React.useState(true);
  return open ? h(ui.ComposerBanner, { icon: h(Bot), title: "composer.banner", description: t("输入框上方的提示", "A notice above the composer"), onDismiss: () => setOpen(false) }) : null;
});
host.register("composer.toolbar", (thread) => h(ui.Button, { size: "xs", variant: "ghost", onClick: () => host.composer.insert(t("来自扩展", "from an extension"), { thread }) }, "composer.toolbar"));
host.register("message.actions", ({ message }) => h(ui.Button, { size: "icon-xs", variant: "ghost", "aria-label": "message.actions", onClick: () => host.toast({ type: "info", title: `${message.role} · ${message.text.length}` }) }, h(Bot)));
host.register("timeline.row", ({ row }) => (row.kind === "message" ? h("p", { className: "text-2xs text-muted-foreground" }, `timeline.row · ${row.kind}`) : null));

host.pages.register({ id: "tour", title: () => t("界面导览", "UI tour"), icon: Bot, Component: Page, Actions: PageActions });
host.panels.register({ id: "info", title: () => t("导览面板", "Tour panel"), description: () => t("扩展画的标签页", "A tab drawn by an extension"), icon: Bot, Component: Panel });
host.commands.register({ id: "open", title: () => t("打开界面导览", "Open UI tour"), keywords: ["tour", "extension"], icon: Bot, shortcut: "mod+alt+u", run: () => host.pages.open("tour", { from: "command" }) });
host.menus.register("thread", ({ title }) => [{ id: "show", label: t("导览：看这个会话", "Tour: show this thread"), run: () => host.toast({ type: "info", title: title ?? "—" }) }]);
host.menus.register("project", ({ title }) => [{ id: "show", label: t("导览：看这个项目", "Tour: show this project"), run: () => host.toast({ type: "info", title: title ?? "—" }) }]);
host.sidebar.hideThreads(({ title }) => !!title?.startsWith("[tour hidden]")); // 标题这样开头的会话不列在侧栏
host.codeBlocks.register("tour", ({ code, streaming }) => h("div", { className: "rounded-lg border p-3 text-sm" }, streaming ? "…" : `codeBlocks: ${code}`));
