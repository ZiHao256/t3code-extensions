"use strict";
// host.ui：T3 自己的组件，按模块列出 { 给扩展的名字: 0.1.17 的导出名 }。T3 换版本时只改这张表；tests/ui-tests.cjs 按组件的 data-slot 核对。
const UI_KIT = {
  "ownerWindow-C16ireSR.js": {
    Button: "nd",
    Input: "Hu",
    Badge: "hu",
    Tooltip: "Wl",
    Spinner: "Bu",
    Toggle: "lt",
    Menu: "gu",
    MenuTrigger: "Nu",
    MenuPopup: "Cu",
    MenuGroup: "vu",
    MenuLabel: "yu",
    MenuItem: "bu",
    MenuCheckboxItem: "_u",
    MenuRadioGroup: "wu",
    MenuRadioItem: "Tu",
    MenuSeparator: "Ou",
    MenuSub: "Au",
    MenuSubTrigger: "Mu",
    MenuSubContent: "ju",
  },
  "PierreEntryIcon-CBgEP0BP.js": {
    Popover: "bC",
    PopoverTrigger: "TC",
    PopoverPopup: "CC",
    PopoverTitle: "wC",
    PopoverClose: "xC",
    Collapsible: "hi",
    CollapsibleTrigger: "_i",
    CollapsiblePanel: "gi",
  },
  "dialog-JyveOc9G.js": {
    Dialog: "n",
    DialogTrigger: "f",
    DialogPopup: "u",
    DialogHeader: "c",
    DialogTitle: "d",
    DialogDescription: "o",
    DialogPanel: "l",
    DialogFooter: "s",
    DialogClose: "a",
    ScrollArea: "h",
  },
  "observeResize-Be_EhXuV.js": {
    Select: "n",
    SelectTrigger: "l",
    SelectValue: "u",
    SelectPopup: "s",
    SelectItem: "o",
    SelectGroup: "i",
    SelectLabel: "a",
    SelectSeparator: "c",
  },
  "checkbox-Bxlpohee.js": {
    Checkbox: "t",
  },
  "textarea-i0EYv7pU.js": {
    Textarea: "t",
  },
  "input-group-DBL4fpDP.js": {
    InputGroup: "t",
    InputGroupAddon: "n",
    InputGroupInput: "r",
  },
  "command-Ii-oywkS.js": {
    Skeleton: "G",
    Kbd: "_",
    Alert: "O",
    AlertTitle: "j",
    AlertDescription: "A",
    AlertAction: "k",
  },
  "sourceControlAppAccessToast-Db8nidG_.js": {
    Empty: "x",
    EmptyHeader: "w",
    EmptyMedia: "T",
    EmptyTitle: "E",
    EmptyDescription: "C",
    EmptyContent: "S",
  },
  "main-B7818G9c.js": {
    Switch: "Su",
    Label: "Cu",
    RadioGroup: "mu",
    Radio: "pu",
    SidebarInset: "Uc",
    SidebarGroup: "Vc",
    SidebarMenu: "Wc",
    SidebarMenuItem: "Kc",
    SidebarMenuButton: "Gc",
  },
  "settingsLayout-C2UkKLS0.js": {
    Section: "c",
    Row: "o",
  },
  "WorkspacePageHeader-Djd3ISoR.js": {
    PageHeader: "t",
  },
  "WorkspacePageContainer-CG3J6Vtt.js": {
    PageContainer: "t",
  },
};

/** 追加在 ChatView 模块里的 import 和 bind.ui 的内容。模块名冲突不了：局部名都带 t3xUi 前缀。 */
const uiImports = () =>
  Object.entries(UI_KIT).map(([file, names]) => `import{${Object.entries(names).map(([n, exp]) => `${exp} as t3xUi${n}`).join(",")}}from"./${file}";`).join("");
const uiObject = () => `{${Object.values(UI_KIT).flatMap((names) => Object.keys(names)).map((n) => `${n}:t3xUi${n}`).join(",")}}`;

module.exports = { UI_KIT, uiImports, uiObject };
