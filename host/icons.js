// 宿主设置页和 host.ui.Icon 用的线条图标（24×24）。

const T3X_ICON_PATHS = {
  plugin: [
    ["rect", { x: 3.5, y: 3.5, width: 7, height: 7, rx: 1.5 }],
    ["rect", { x: 3.5, y: 13.5, width: 7, height: 7, rx: 1.5 }],
    ["rect", { x: 13.5, y: 13.5, width: 7, height: 7, rx: 1.5 }],
    ["path", { d: "M17 3.5v7M13.5 7h7" }],
  ],
  github: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z",
      },
    ],
  ],
  search: [
    ["circle", { cx: 11, cy: 11, r: 7 }],
    ["path", { d: "m20 20-3.5-3.5" }],
  ],
  star: [["path", { d: "M12 2.8l2.8 5.6 6.2.9-4.5 4.4 1.1 6.2L12 17l-5.6 2.9 1.1-6.2-4.5-4.4 6.2-.9z" }]],
  check: [["path", { d: "M20 6 9 17l-5-5" }]],
  alert: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 8v4.5M12 16h.01" }],
  ],
  refresh: [
    ["path", { d: "M20 11a8 8 0 0 0-14.9-4M4 4v5h5" }],
    ["path", { d: "M4 13a8 8 0 0 0 14.9 4M20 20v-5h-5" }],
  ],
  x: [["path", { d: "M18 6 6 18M6 6l12 12" }]],
  folder: [["path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }]],
  zip: [
    ["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }],
    ["path", { d: "M14 3v5h5M10 12h2M10 15h2M10 9h1" }],
  ],
  chevron: [["path", { d: "m6 9 6 6 6-6" }]],
  plus: [["path", { d: "M12 5v14M5 12h14" }]],
  settings: [
    ["circle", { cx: 12, cy: 12, r: 3 }],
    [
      "path",
      {
        d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z",
      },
    ],
  ],
  external: [
    ["path", { d: "M14 5h5v5" }],
    ["path", { d: "M10 14 19 5" }],
    ["path", { d: "M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4" }],
  ],
  upload: [
    ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
    ["path", { d: "m17 8-5-5-5 5" }],
    ["path", { d: "M12 3v12" }],
  ],
  link: [
    ["path", { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" }],
    ["path", { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" }],
  ],
  arrowLeft: [
    ["path", { d: "m12 19-7-7 7-7" }],
    ["path", { d: "M19 12H5" }],
  ],
  bot: [
    ["path", { d: "M12 8V4H8" }],
    ["rect", { x: 4, y: 8, width: 16, height: 12, rx: 2 }],
    ["path", { d: "M2 14h2M20 14h2M15 13v2M9 13v2" }],
  ],
  trash: [["path", { d: "M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6M10 11v6M14 11v6" }]],
  more: [["path", { d: "M5 12h.01M12 12h.01M19 12h.01", strokeWidth: 3 }]],
  chevronRight: [["path", { d: "m9 18 6-6-6-6" }]],
  copy: [
    ["rect", { x: 9, y: 9, width: 12, height: 12, rx: 2 }],
    ["path", { d: "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" }],
  ],
  play: [["path", { d: "m7 4 13 8-13 8Z" }]],
  pause: [["path", { d: "M8 5v14M16 5v14" }]],
  clock: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 7v5l3 2" }],
  ],
  message: [["path", { d: "M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z" }]],
  user: [
    ["circle", { cx: 12, cy: 8, r: 4 }],
    ["path", { d: "M4 21a8 8 0 0 1 16 0" }],
  ],
  bell: [["path", { d: "M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0" }]],
  terminal: [["path", { d: "m5 7 5 5-5 5M13 18h6" }]],
};

function t3xIcon(name, size = 14, className = "") {
  const shapes = T3X_ICON_PATHS[name] ?? [];
  return h(
    "svg",
    {
      className: className ? `t3x-icon ${className}` : "t3x-icon",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.75,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
    },
    shapes.map(([tag, props], i) => h(tag, { key: i, ...props })),
  );
}

// apiVersion 11：host.ui 里 T3 自己的项目图标和 provider 图标。扩展只给 id，T3 的数据和组件参数由宿主对上；
// 找不到或画不出来时画 fallback，不算扩展出错（所以不记到扩展那一行）。className 用来定大小，比如 T3 有的 "size-4"。
const T3_ICONS = { manifest: { id: "T3 图标" }, error: null };
const t3Drawn = (key, fallback, node) => React.createElement(Guard, { rec: T3_ICONS, resetKey: key, fallback }, node);

/** 在 T3 里设的图标、仓库里的 favicon，都没有时是 T3 画的字母缩写。 */
function ProjectIcon({ environmentId, projectId, className, fallback = null }) {
  const projects = bind.agent.useProjects();
  const project = Array.isArray(projects) ? projects.find((p) => p?.id === projectId && p.environmentId === environmentId) : null;
  return project ? t3Drawn(`${environmentId}\n${projectId}`, fallback, React.createElement(bind.icons.Project, { project, className })) : fallback;
}

/** 按 { environmentId, instanceId } 画那个 harness 的（ACP Registry 里的智能体各有各的图标），认不出时按 driver 画；没有标志的 provider 由 T3 画字母。 */
function ProviderIcon({ environmentId, instanceId, driver, className, fallback = null }) {
  // 一个列表里会有很多个：用不着的数据不订阅，免得跟着重画
  const byEnv = useAtomValue(environmentId && instanceId ? bind.atoms.t3.environments.providersByEnvironmentAtom : null);
  const p = byEnv?.get(environmentId)?.find((x) => x?.instanceId === instanceId);
  const kind = p?.driver ?? driver;
  const inRegistry = kind === "acpRegistry" && !!environmentId;
  const settings = useAtomValue(React.useMemo(() => (inRegistry ? bind.atoms.server.settingsValueAtom(environmentId) : null), [inRegistry, environmentId]));
  if (!kind) return fallback;
  // T3 的规则：先看实例配置里的图标，本机自己加的（source: local）没有图标
  const config = kind === "acpRegistry" ? settings?.providerInstances?.[instanceId]?.config : null;
  const acp = kind === "acpRegistry" && config?.source !== "local" ? { acpRegistryAgentId: config?.agentId, acpRegistryIconUrl: config?.registryIconUrl?.trim() || p?.iconUrl } : {};
  return t3Drawn(`${environmentId}\n${instanceId}\n${kind}`, fallback, React.createElement(bind.icons.Provider, { driverKind: kind, displayName: p?.displayName || driverName(kind), iconClassName: className, ...acp }));
}
