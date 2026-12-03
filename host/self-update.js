// 宿主自己的更新走 T3 自己的更新入口：侧栏的更新按钮、设置里“版本”那一行（查新版、下载和进度、确认后重启安装都是 T3 的界面）。
// 主进程接管了 T3 的更新通道，状态由它给（update-main.cjs）；下载失败、下载完、装不上的提示也是 T3 自己弹的。
// 这里只做两件事：扩展页标题旁显示宿主版本和更新状态、“检查更新”；启动时报告上次更新的结果。
// 只有 T3 Code Extensions 桌面版有这些（serverBridge.update）；浏览器里打开的 T3 没有。

const HOST_VERSION = bind.version;
const selfUpdate = serverBridge?.update ?? null;
const updateBridge = selfUpdate ? (window.desktopBridge ?? null) : null;

let hostUpdate = null; // T3 的更新状态（主进程给的那份；t3x.official 是这次要下的官方 T3 版本）
let hostCheckError = null;

function onHostUpdate(next) {
  hostUpdate = next;
  if (next?.status === "checking") hostCheckError = null; // 侧栏或设置里又查了一次
  bump();
}

async function checkHostUpdate() {
  if (!updateBridge) return;
  hostCheckError = null;
  try {
    const r = await updateBridge.checkForUpdate();
    if (!r.checked) hostCheckError = r.state?.message || L("检查失败", "Check failed");
    onHostUpdate(r.state);
  } catch (error) {
    hostCheckError = String(error?.message ?? error);
    bump();
  }
}

/** 标题旁的一行状态，尽量短；更新本身在侧栏的更新按钮里做。 */
function hostUpdateText(s) {
  if (hostCheckError) return L("检查失败", "Check failed");
  if (!s) return null;
  if (s.errorContext === "download") return L("下载失败", "Download failed");
  if (s.errorContext === "install") return L("安装失败", "Install failed");
  const official = s.t3x?.official;
  switch (s.status) {
    case "disabled":
      return L("暂不支持自动更新", "No auto-update yet");
    case "checking":
      return L("检查中…", "Checking…");
    case "up-to-date":
      return L("已是最新版", "Up to date");
    case "available":
      return official ? L(`有新版 ${s.availableVersion}，需下载 T3 Code ${official}`, `${s.availableVersion} is available, with T3 Code ${official}`) : L(`有新版 ${s.availableVersion}`, `${s.availableVersion} is available`);
    case "downloading":
      return L(`下载中 ${s.downloadPercent ?? 0}%`, `Downloading ${s.downloadPercent ?? 0}%`);
    case "downloaded":
      return L(`${s.downloadedVersion} 已下载`, `${s.downloadedVersion} downloaded`);
    default:
      return null;
  }
}

function HostVersion({ ui }) {
  useHostVersion();
  const s = hostUpdate;
  const status = hostUpdateText(s);
  const reason = hostCheckError ?? (s?.errorContext ? s.message : null);
  const canCheck = updateBridge && !["checking", "downloading", "downloaded", "disabled"].includes(s?.status);
  return h(
    "div",
    { className: "t3x-host-version" },
    h("span", { title: reason ?? undefined }, `T3 Code Extensions ${HOST_VERSION}`, status ? ` · ${status}` : null),
    canCheck ? h(ui.Button, { size: "xs", variant: "ghost", onClick: () => void checkHostUpdate() }, t3xIcon("refresh", 12), L("检查更新", "Check for updates")) : null,
  );
}

/** 启动时：跟上主进程的更新状态，报告上次更新的结果。 */
async function bootHostUpdate() {
  if (!selfUpdate) return;
  if (updateBridge) {
    updateBridge.onUpdateState(onHostUpdate);
    updateBridge.getUpdateState().then((s) => hostUpdate ?? onHostUpdate(s), (error) => console.error(TAG, "读取更新状态失败", error));
  }
  try {
    const r = await selfUpdate.result();
    if (!r) return;
    await new Promise((resolve) => setTimeout(resolve, 3000)); // T3 的 toast 容器挂载前加的提示会丢
    showToast(
      r.ok
        ? { type: "success", title: L(`已更新到 T3 Code Extensions ${r.version}`, `Updated to T3 Code Extensions ${r.version}`) }
        : { type: "error", title: L("T3 Code Extensions 没有更新成功", "T3 Code Extensions wasn’t updated"), description: r.error },
    );
  } catch (error) {
    console.error(TAG, "读取上次更新的结果失败", error);
  }
}
