// apiVersion 9：host.tray.set 的 icon、template、status 由宿主按平台画成图标，扩展不用管在哪个系统上：
//   macOS（菜单栏）：图标 18 点高（按 2x 画）；status 是图标右下角的状态点，status.text 是旁边同色的胶囊。没有 status 时图标原样交给主进程。
//   Windows（任务栏通知区域）：图标是 16 像素 × 缩放的方块，宽图（旧的“图标 + 标签”）取左边一块；单色图（template）按任务栏深浅涂白或黑；
//     图标旁边放不下字：status.text（没有时是 title）放到悬停说明的第一行。
//   Linux（桌面环境的托盘）：和 Windows 一样画成方块，32 像素，由托盘缩到面板的大小。
// icon 可以是 { onDark, onLight }：按图标所在区域的深浅挑一张。图标区域的深浅色和缩放由主进程给（tray-platform.cjs），变了宿主会重画。
const TRAY_MAC_H = 36; // 18 点 × 2
const TRAY_MAX_W = 512; // 主进程的上限
const TRAY_COLOR_RE = /^#[0-9a-f]{6}$/i;
const TRAY_STATUS_MAX = 40;
const TRAY_CAPSULE_FONT = '500 24px ui-rounded, "SF Pro Rounded", -apple-system, "PingFang SC", system-ui, sans-serif';

/** status：null / undefined 是没有状态，否则 { color: "#rrggbb", text?: 不超过 40 字 }，文字压成一行。 */
function trayStatus(status) {
  if (status === undefined || status === null) return null;
  const text = status?.text ?? "";
  if (typeof status !== "object" || typeof status.color !== "string" || !TRAY_COLOR_RE.test(status.color) || typeof text !== "string" || text.length > TRAY_STATUS_MAX) {
    throw new Error(L(`status 需要是 { color: "#rrggbb", text?: 不超过 ${TRAY_STATUS_MAX} 字 }`, `status must be { color: "#rrggbb", text?: up to ${TRAY_STATUS_MAX} characters }`));
  }
  return { color: status.color, text: text.replace(/\s+/g, " ").trim() };
}

/** PNG 的 data URL 解成位图（不经过 <img>，不受页面 CSP 的 img-src 管）。 */
async function trayBitmap(url) {
  try {
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
    return await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  } catch {
    throw new Error(L("icon 解不出图片", "Couldn’t decode the icon"));
  }
}

function trayRound(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 在 (x, y) 画状态点：先挖掉一圈（压在图标上也分得清），再填颜色。 */
function trayDot(ctx, x, y, r, color) {
  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  ctx.arc(x, y, r * 1.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** 把已经画上的单色图涂成 color（只留形状）。要在画别的东西之前调：source-in 会清掉画布上其余的地方。 */
function trayTint(ctx, w, h, color) {
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = "source-over";
}

/** macOS：图标高 36 像素（宽按比例），右下角状态点，有字时右边加胶囊。 */
async function trayMacBadge(url, tint, status) {
  const img = await trayBitmap(url);
  const iw = Math.max(1, Math.min(TRAY_MAX_W, Math.round((img.width * TRAY_MAC_H) / img.height)));
  const canvas = document.createElement("canvas");
  let ctx = canvas.getContext("2d");
  ctx.font = TRAY_CAPSULE_FONT;
  const capW = status.text ? Math.ceil(ctx.measureText(status.text).width) + 24 : 0;
  canvas.width = Math.min(TRAY_MAX_W, iw + (capW ? 6 + capW : 0));
  canvas.height = TRAY_MAC_H;
  ctx = canvas.getContext("2d"); // 改了画布大小，状态会重置
  ctx.drawImage(img, 0, 0, iw, TRAY_MAC_H);
  img.close?.();
  if (tint) trayTint(ctx, canvas.width, TRAY_MAC_H, tint);
  trayDot(ctx, iw - 7, TRAY_MAC_H - 7, 5, status.color);
  if (capW && canvas.width > iw + 6 + 24) {
    const h = 32;
    ctx.fillStyle = status.color;
    trayRound(ctx, iw + 6, (TRAY_MAC_H - h) / 2, canvas.width - iw - 6, h, h / 2);
    ctx.fill();
    ctx.font = TRAY_CAPSULE_FONT;
    ctx.fillStyle = "rgba(0, 0, 0, 0.85)";
    ctx.textBaseline = "middle";
    ctx.fillText(status.text, iw + 18, TRAY_MAC_H / 2 + 1, canvas.width - iw - 30);
  }
  return canvas.toDataURL("image/png");
}

/** Windows：size×size 的方块。url 为空时把 text 的头两个字画成图标（只给了 title 的扩展）。 */
async function trayWinSquare(url, size, tint, status, text) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (url) {
    const img = await trayBitmap(url);
    const s = Math.min(img.width, img.height); // 宽图取左边一块、高图取上面一块
    ctx.drawImage(img, 0, 0, s, s, 0, 0, size, size);
    img.close?.();
    if (tint) trayTint(ctx, size, size, tint);
  } else {
    ctx.font = `600 ${Math.round(size * 0.62)}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = tint;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText([...text].slice(0, 2).join(""), size / 2, size / 2, size);
  }
  if (status) trayDot(ctx, size * 0.72, size * 0.72, size * 0.2, status.color);
  return canvas.toDataURL("image/png");
}

/**
 * 扩展交来的内容 → 交给主进程的 { title, tooltip, icon, template }。icon 已换成 PNG 的 data URL 或 { onDark, onLight }，
 * status 已经过 trayStatus；env 是主进程给的 { platform, dark, scale }。其余字段原样交，由主进程校验。
 */
async function trayLook({ title, tooltip, icon, template, status }, env) {
  const url = icon && typeof icon === "object" ? (env.dark ? icon.onDark : icon.onLight) : icon;
  const mono = template !== false;
  const ink = env.dark ? "#ffffff" : "#000000";
  if (env.platform !== "macos") {
    const lead = status?.text || (typeof title === "string" ? title.trim() : "");
    const tip = typeof tooltip === "string" || tooltip === undefined || tooltip === null ? [lead, tooltip].filter(Boolean).join("\n").slice(0, 1000) : tooltip; // 类型不对的原样交，让主进程报错
    const size = Math.min(64, Math.max(16, Math.round(16 * (env.scale || 1)))); // 主进程收图的上限是 64 像素高，再大由 Windows 缩
    const drawn = url || lead ? await trayWinSquare(url, size, url ? (mono ? ink : null) : ink, status, lead) : null;
    return { title, tooltip: tip, icon: drawn, template: false };
  }
  if (!status) return { title, tooltip, icon: url, template };
  return { title, tooltip, icon: await trayMacBadge(url, mono ? ink : null, status), template: false };
}
