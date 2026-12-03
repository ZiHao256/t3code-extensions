/* T3X_TRAY_PLATFORM_V1 */
// 追加到 T3 Electron 主进程（main.cjs）末尾，接在 server-main.cjs 后面、tray-main.cjs 前面（apiVersion 9）：
// 菜单栏图标的平台差异放在宿主里，扩展用同一套 host.tray：macOS 是屏幕顶上的菜单栏，Windows 是任务栏的通知区域（任务栏可以在四条边上），
// Linux 是桌面环境的托盘（StatusNotifierItem；GNOME 要装 AppIndicator 扩展），拿不到图标位置，小窗摆在鼠标旁边。
//   弹出小窗的窗口样式和摆放（tray-main.cjs 用）；图标所在区域的深浅色和缩放（窗口里的宿主按它画图标，见 tray-icon.js），变了推给窗口。
const t3xTrayPlatform = (() => {
  const GAP = 6;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /**
   * 弹出小窗：无边框、透明、置顶，不进 Dock / 任务栏，不能拖动、缩放；macOS 上是不抢焦点的面板（type: panel）。
   * Windows 上透明窗口的显示动画由 tray-main.cjs 的 install 关掉（BrowserWindow 没有逐窗的选项）。
   */
  const popoverOptions = (size, platform) => ({
    ...size,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    ...(platform === "darwin" ? { type: "panel" } : {}),
    hasShadow: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
  });

  /**
   * 小窗摆在图标旁边、往屏幕里面开：图标在工作区外的哪一侧（菜单栏、任务栏占着的那条边）就从那边往里放，再夹进工作区。
   * 图标在工作区里面时（通知区域的溢出面板、自动隐藏的任务栏）：只有一条边被占着就按它，否则按离哪条屏幕边近算。
   * a 是图标的位置，display 是它所在的屏幕；工作区放不下时小窗缩到放得下。
   */
  function placePopover(a, size, display) {
    const { bounds: d, workArea: w } = display;
    const cx = a.x + a.width / 2;
    const cy = a.y + a.height / 2;
    const near = { top: cy - d.y, bottom: d.y + d.height - cy, left: cx - d.x, right: d.x + d.width - cx };
    const taken = Object.keys(near).filter((k) => ({ top: w.y > d.y, bottom: w.y + w.height < d.y + d.height, left: w.x > d.x, right: w.x + w.width < d.x + d.width })[k]);
    const outside = cy < w.y ? "top" : cy >= w.y + w.height ? "bottom" : cx < w.x ? "left" : cx >= w.x + w.width ? "right" : null;
    const edge = outside ?? (taken.length === 1 ? taken[0] : Object.keys(near).reduce((m, k) => (near[k] < near[m] ? k : m)));
    const width = Math.min(size.width, w.width - 2 * GAP);
    const height = Math.min(size.height, w.height - 2 * GAP);
    // 往里开的方向：离菜单栏、任务栏的内侧（自动隐藏时是图标）留一点空；另一个方向对着图标居中
    const x = edge === "left" ? Math.max(a.x + a.width, w.x) + GAP : edge === "right" ? Math.min(a.x, w.x + w.width) - GAP - width : cx - width / 2;
    const y = edge === "top" ? Math.max(a.y + a.height, w.y) + GAP : edge === "bottom" ? Math.min(a.y, w.y + w.height) - GAP - height : cy - height / 2;
    return { x: Math.round(clamp(x, w.x + GAP, w.x + w.width - width - GAP)), y: Math.round(clamp(y, w.y + GAP, w.y + w.height - height - GAP)), width, height };
  }

  /**
   * 图标所在区域：{ platform: "macos" | "windows" | "linux", dark, scale }。T3 会把 nativeTheme.themeSource 设成它自己的主题，
   * 所以不看 shouldUseDarkColors：macOS 读系统外观，Windows 读系统（任务栏）的深浅色，和应用的深浅色分开。
   * scale：Windows 的托盘图标按主屏缩放取 16 像素 × scale 的图；macOS 一律按 2x 画；Linux 给 32 像素，由托盘缩到面板的大小。
   * shortcut: macOS 26 起菜单栏透明、图标颜色跟着壁纸，这里只按系统外观算；要更准得读菜单栏的实际外观。
   * shortcut: Linux 读不到面板的深浅色，按深色算（GNOME 的顶栏一直是深色）；KDE 等浅色面板上单色图标会看不清。
   */
  function trayEnv(electron, platform) {
    if (platform === "darwin") return { platform: "macos", dark: electron.systemPreferences.getUserDefault("AppleInterfaceStyle", "string") === "Dark", scale: 2 };
    if (platform === "linux") return { platform: "linux", dark: true, scale: 2 };
    return { platform: "windows", dark: electron.nativeTheme.shouldUseDarkColorsForSystemIntegratedUI === true, scale: electron.screen.getPrimaryDisplay().scaleFactor };
  }

  /** 要过图标环境的窗口在环境变了时收到 t3x:tray:env；第一次有人要时才开始监听系统。返回 get(sender)。 */
  function envChannel(electron, platform) {
    const senders = new Set();
    let last = "";
    let watching = false;
    const push = () => {
      const env = trayEnv(electron, platform);
      const key = JSON.stringify(env);
      if (key === last) return; // T3 换主题也会触发 nativeTheme 的 updated
      last = key;
      for (const s of senders) if (!s.isDestroyed()) s.send("t3x:tray:env", env);
    };
    return (sender) => {
      if (!watching) {
        watching = true;
        if (platform === "darwin") electron.systemPreferences.subscribeNotification("AppleInterfaceThemeChangedNotification", push);
        else {
          electron.nativeTheme.on("updated", push);
          electron.screen.on("display-metrics-changed", push); // 改了缩放
        }
      }
      push(); // 现读一次：没在监听的变化（比如改了主屏）也能跟上，变了顺便推给别的窗口
      if (!senders.has(sender)) {
        senders.add(sender);
        sender.once("destroyed", () => senders.delete(sender));
      }
      return JSON.parse(last);
    };
  }

  return { popoverOptions, placePopover, trayEnv, envChannel };
})();
// @node-only
module.exports = t3xTrayPlatform;
