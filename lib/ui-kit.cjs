"use strict";
// host.ui：T3 自己的组件，按模块列出 { 给扩展的名字: 0.1.18 的导出名 }。T3 换版本时只改这张表；tests/ui-tests.cjs 按组件的 data-slot 核对。
const UI_KIT = {
  "ownerWindow-yERPV0Qm.js": {
    Button: "rd",
    Input: "Uu",
    Badge: "gu",
    Tooltip: "Gl",
    Spinner: "Vu",
    Toggle: "s",
    Menu: "_u",
    MenuTrigger: "Pu",
    MenuPopup: "wu",
    MenuGroup: "yu",
    MenuLabel: "bu",
    MenuItem: "xu",
    MenuCheckboxItem: "vu",
    MenuRadioGroup: "Tu",
    MenuRadioItem: "Eu",
    MenuSeparator: "ku",
    MenuSub: "ju",
    MenuSubTrigger: "Nu",
    MenuSubContent: "Mu",
  },
  "PierreEntryIcon-DWjsIoyw.js": {
    Popover: "WT",
    PopoverTrigger: "YT",
    PopoverPopup: "qT",
    PopoverTitle: "JT",
    PopoverClose: "GT",
    Collapsible: "qi",
    CollapsibleTrigger: "Yi",
    CollapsiblePanel: "Ji",
  },
  "dialog-C3h-9hwO.js": {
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
  "observeResize-DbcFr71L.js": {
    Select: "n",
    SelectTrigger: "l",
    SelectValue: "u",
    SelectPopup: "s",
    SelectItem: "o",
    SelectGroup: "i",
    SelectLabel: "a",
    SelectSeparator: "c",
  },
  "checkbox-SUDRZx-Q.js": {
    Checkbox: "t",
  },
  "textarea-U4O5o4I0.js": {
    Textarea: "t",
  },
  "input-group-BB1tyuCG.js": {
    InputGroup: "t",
    InputGroupAddon: "n",
    InputGroupInput: "r",
  },
  "command-DaOryCUX.js": {
    Skeleton: "K",
    Kbd: "_",
    Alert: "A",
    AlertTitle: "N",
    AlertDescription: "M",
    AlertAction: "j",
  },
  "sourceControlAppAccessToast-IkerIHzN.js": {
    Empty: "x",
    EmptyHeader: "w",
    EmptyMedia: "T",
    EmptyTitle: "E",
    EmptyDescription: "C",
    EmptyContent: "S",
  },
  "main-Bg2NIYRp.js": {
    Switch: "jl",
    Label: "Ml",
    RadioGroup: "nl",
    Radio: "tl",
    SidebarInset: "Ys",
    SidebarGroup: "qs",
    SidebarMenu: "Xs",
    SidebarMenuItem: "Qs",
    SidebarMenuButton: "Zs",
  },
  "settingsLayout-Bm97Xjgt.js": {
    Section: "l",
    Row: "s",
  },
  "WorkspacePageHeader-DnbpI1jD.js": {
    PageHeader: "t",
  },
  "WorkspacePageContainer-Dd68XUYN.js": {
    PageContainer: "t",
  },
};

/** 追加在 ChatView 模块里的 import 和 bind.ui 的内容。模块名冲突不了：局部名都带 t3xUi 前缀。 */
const uiImports = () =>
  Object.entries(UI_KIT).map(([file, names]) => `import{${Object.entries(names).map(([n, exp]) => `${exp} as t3xUi${n}`).join(",")}}from"./${file}";`).join("");
const uiObject = () => `{${Object.values(UI_KIT).flatMap((names) => Object.keys(names)).map((n) => `${n}:t3xUi${n}`).join(",")}}`;

module.exports = { UI_KIT, uiImports, uiObject };
