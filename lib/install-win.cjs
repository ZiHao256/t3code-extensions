"use strict";
// Windows x64：把官方 T3 Code 复制一份到 %LOCALAPPDATA%\Programs\T3 Code Extensions，打上扩展宿主补丁，建开始菜单快捷方式。官方版不动。
// Windows 版 Electron 不校验 asar（EnableEmbeddedAsarIntegrityValidation 关着），只换 resources 里的两个 asar，exe 和它的 Authenticode 签名不动。
// 签名只覆盖 exe：asar 里要改的文件都先核对 T3_VERSION 的原始哈希（patchArchive），其余文件不另外校验。
// 官方安装目录和装好的这份一样是本用户可写的，多校验也挡不住本用户下的篡改；这里只确认拿到的是官方 T3_VERSION。
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { readAsar, findOne } = require("./asar.cjs");
const { T3_VERSION, PROFILE_NAME, userDataPatch } = require("./patch.cjs");
const { APP_NAME, BUNDLE_ID, ISOLATED_PORT, patchArchive, patchesFor } = require("../install.cjs");

if (process.versions.electron) process.noAsar = true; // 用 T3 的 exe 当 Node 跑时（ELECTRON_RUN_AS_NODE），别把 asar 当目录

const env = (name) => {
  assert(process.env[name], `没有环境变量 ${name}`);
  return process.env[name];
};
const PROGRAMS = path.join(env("LOCALAPPDATA"), "Programs");
const DEFAULT_SOURCE = path.join(PROGRAMS, "t3code"); // 官方安装程序（NSIS，按用户安装）的默认位置
const OFFICIAL_EXE = "T3 Code (Beta).exe";
const T3_SIGNER = "CN=T3 Tools Inc, O=T3 Tools Inc,";
const EXE = `${APP_NAME}.exe`; // 改个名：任务管理器里分得清，也好认出是不是在运行
const INSTALL_DIR = path.join(PROGRAMS, APP_NAME);
const MARK_FILE = "t3-extensions.json";
const SHORTCUT = path.join(env("APPDATA"), "Microsoft", "Windows", "Start Menu", "Programs", `${APP_NAME}.lnk`);
const PROFILE_DIR = path.join(env("APPDATA"), PROFILE_NAME); // 和 userDataPatch 一致：Electron 的 appData 在 Windows 上是 %APPDATA%
const ARCHIVES = ["app.asar", "server.asar"]; // 主进程和 preload 在 app.asar，后台和网页在 server.asar
const WIN_MARKER = "/* T3X_WIN_MAIN_V1 */";

/** 拼进 main.cjs 开头：开始菜单快捷方式带上和窗口一样的 AppUserModelID，任务栏固定、系统通知才认得是这个 app（PowerShell 建快捷方式时设不了）。 */
function t3xFixShortcut(lnk, id) {
  const { app, shell } = require("electron");
  app
    .whenReady()
    .then(() => {
      if (!require("node:fs").existsSync(lnk)) return;
      const link = shell.readShortcutLink(lnk);
      if (link.target.toLowerCase() === process.execPath.toLowerCase() && link.appUserModelId !== id) shell.writeShortcutLink(lnk, "update", { appUserModelId: id });
    })
    .catch((error) => console.error("[t3x] 没能给开始菜单快捷方式设上 AppUserModelID", error));
}

/** macOS 写在 Info.plist 的 LSEnvironment 里的，Windows 在主进程最开头设上（T3 启动时读）。 */
const mainPatch = (isolated) => ({
  id: "win-main",
  label: "Windows 启动设置",
  targetRegex: userDataPatch.targetRegex,
  originalHash: userDataPatch.originalHash,
  marker: WIN_MARKER,
  module: "commonjs",
  apply: (text) => {
    const vars = {
      ...(isolated ? { T3CODE_HOME: path.join(PROFILE_DIR, "t3-home"), T3CODE_PORT: ISOLATED_PORT } : {}),
      T3CODE_DISABLE_AUTO_UPDATE: "1", // 自动更新会装成官方版
      T3CODE_DESKTOP_APP_USER_MODEL_ID: BUNDLE_ID, // 不和官方版共用任务栏图标、通知身份
    };
    return [WIN_MARKER, `Object.assign(process.env, ${JSON.stringify(vars)});`, `(${t3xFixShortcut})(${JSON.stringify(SHORTCUT)}, ${JSON.stringify(BUNDLE_ID)});`, text].join("\n");
  },
});
const patchesWin = (isolated) => [...patchesFor(isolated), mainPatch(isolated)];

/** 把补丁分到它的目标文件所在的 asar；每个补丁都得有着落。fn(file, asar, 这个 asar 的补丁)。 */
function byArchive(resources, patches, fn) {
  const left = new Set(patches);
  for (const name of ARCHIVES) {
    const file = path.join(resources, name);
    const asar = readAsar(file);
    const keys = [...asar.files.keys()];
    const list = patches.filter((p) => keys.some((k) => p.targetRegex.test(k)));
    list.forEach((p) => left.delete(p));
    if (list.length) fn(file, asar, list);
  }
  assert(left.size === 0, `T3 Code 里找不到这些补丁的位置：${[...left].map((p) => p.label).join("、")}`);
}

function powershell(script, vars) {
  // 值都走环境变量，不拼进脚本
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`], {
    encoding: "utf8",
    env: { ...process.env, ...vars },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function verifyOfficial(exe) {
  const out = powershell('$s = Get-AuthenticodeSignature -LiteralPath $env:T3X_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"', { T3X_FILE: exe });
  assert(out.startsWith(`Valid|${T3_SIGNER}`), `官方签名校验失败，请重新安装官方 T3 Code ${T3_VERSION}：${out}`);
}

function readMark() {
  try {
    const mark = JSON.parse(fs.readFileSync(path.join(INSTALL_DIR, MARK_FILE), "utf8"));
    return mark?.id === BUNDLE_ID ? mark : null;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

const sameFile = (a, b) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const installedExe = () => path.join(INSTALL_DIR, EXE);

/** 这份安装的 exe 有没有在跑（不算自己）。按完整路径认：别处的同名 exe、别的用户的进程（读不到路径）不算。 */
function isRunning() {
  const out = powershell("Get-CimInstance Win32_Process -Filter \"Name = '$env:T3X_NAME'\" | ForEach-Object { \"$($_.ProcessId)|$($_.ExecutablePath)\" }", { T3X_NAME: EXE });
  return out.split(/\r?\n/).some((line) => {
    const [pid, file] = line.split("|");
    return sameFile(file, installedExe()) && Number(pid) !== process.pid;
  });
}

/** 开始菜单里同名快捷方式指向哪里；没有时 null。只动指向这份安装的。 */
const shortcutTarget = () => (fs.existsSync(SHORTCUT) ? powershell("(New-Object -ComObject WScript.Shell).CreateShortcut($env:T3X_LNK).TargetPath", { T3X_LNK: SHORTCUT }) : null);

function status() {
  if (!fs.existsSync(INSTALL_DIR)) return console.log("尚未安装。");
  const mark = readMark();
  assert(mark, `安装位置被其他应用占用：${INSTALL_DIR}`);
  assert(mark.t3Version === T3_VERSION, `已安装的是基于 T3 Code ${mark.t3Version} 的版本，这一版针对 ${T3_VERSION}：先退出应用，运行 node install.cjs uninstall，再 install`);
  assert(fs.statSync(installedExe(), { throwIfNoEntry: false })?.isFile(), `${EXE} 不见了：先运行 node install.cjs uninstall，再 install`);
  byArchive(path.join(INSTALL_DIR, "resources"), patchesWin(mark.isolated), (_file, asar, list) => {
    for (const p of list) assert(asar.read(findOne(asar, p.targetRegex, p.label)).toString("utf8").includes(p.marker), `${p.label}的补丁不完整，请卸载后重装`);
  });
  console.log(`${APP_NAME}（T3 Code ${T3_VERSION}）已安装，${isRunning() ? "运行中" : "未运行"}。`);
  console.log(`启动：开始菜单里的「${APP_NAME}」`);
  console.log(mark.isolated ? `独立数据：${PROFILE_DIR}（端口 ${ISOLATED_PORT}，可与官方版同时运行）` : "数据：与官方版共用 %USERPROFILE%\\.t3，两者不能同时运行");
  return mark;
}

function makeShortcut() {
  powershell("$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:T3X_LNK); $s.TargetPath = $env:T3X_EXE; $s.WorkingDirectory = $env:T3X_DIR; $s.Save()", {
    T3X_LNK: SHORTCUT,
    T3X_EXE: installedExe(),
    T3X_DIR: INSTALL_DIR,
  });
}

function install(source = DEFAULT_SOURCE, isolated = false) {
  if (fs.existsSync(INSTALL_DIR)) {
    const mark = status();
    const kind = (iso) => (iso ? "独立数据（--isolated）" : "和官方版共用数据");
    assert(mark.isolated === isolated, `已装的是${kind(mark.isolated)}的版本，不是${kind(isolated)}：要换，先退出应用，运行 node install.cjs uninstall，再 install`);
    if (!fs.existsSync(SHORTCUT)) makeShortcut(); // 上次装到这一步失败了，或者被删了
    return;
  }
  const lnk = shortcutTarget();
  assert(lnk === null || sameFile(lnk, installedExe()), `开始菜单里已经有一个指向别处的「${APP_NAME}」快捷方式（${lnk}），没有安装`);
  const from = path.resolve(source);
  assert(fs.existsSync(path.join(from, OFFICIAL_EXE)), `找不到官方 T3 Code：${path.join(from, OFFICIAL_EXE)}`);
  const version = JSON.parse(readAsar(path.join(from, "resources", "app.asar")).read("package.json")).version;
  assert(version === T3_VERSION, `需要官方 T3 Code ${T3_VERSION}`);
  fs.mkdirSync(PROGRAMS, { recursive: true });
  const staging = fs.mkdtempSync(path.join(PROGRAMS, ".t3-extensions-"));
  try {
    console.log("复制官方版…");
    // 不带官方的卸载程序：它卸的是自己所在的目录，还会删掉官方版的注册表项和快捷方式
    fs.cpSync(from, staging, { recursive: true, filter: (src) => path.dirname(src) !== from || !path.basename(src).startsWith("Uninstall ") });
    fs.renameSync(path.join(staging, OFFICIAL_EXE), path.join(staging, EXE));
    console.log("校验官方签名…");
    verifyOfficial(path.join(staging, EXE)); // 校验复制出来的这份
    console.log("打补丁…");
    byArchive(path.join(staging, "resources"), patchesWin(isolated), (file, _asar, list) => {
      patchArchive(file, list, `${file}.patched`);
      fs.renameSync(`${file}.patched`, file);
    });
    fs.writeFileSync(path.join(staging, MARK_FILE), JSON.stringify({ id: BUNDLE_ID, t3Version: T3_VERSION, isolated }));
    fs.renameSync(staging, INSTALL_DIR);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  makeShortcut();
  status();
}

function uninstall() {
  if (!fs.existsSync(INSTALL_DIR)) return status();
  const mark = readMark();
  assert(mark, `无法确认是本工具安装的应用：${INSTALL_DIR}`);
  assert(!isRunning(), `请先退出 ${APP_NAME}`);
  // 先整个挪走再删：删到一半（文件被占用）失败时，安装位置要么原样、要么已经空出来，不会只剩半个
  const trash = fs.mkdtempSync(path.join(PROGRAMS, ".t3-extensions-"));
  try {
    fs.renameSync(INSTALL_DIR, path.join(trash, APP_NAME));
  } catch (error) {
    fs.rmSync(trash, { recursive: true, force: true });
    throw new Error(`没能挪走 ${INSTALL_DIR}（${error.code ?? error.message}），什么都没删：可能还有程序开着里面的文件`);
  }
  if (sameFile(shortcutTarget(), installedExe())) fs.rmSync(SHORTCUT, { force: true });
  try {
    fs.rmSync(trash, { recursive: true });
  } catch (error) {
    console.error(`有文件没删掉（${error.code ?? error.message}），剩下的在 ${trash}，可以手动删除`);
  }
  console.log(mark.isolated ? `已卸载。独立数据保留在 ${PROFILE_DIR}` : "已卸载。会话和项目仍在 %USERPROFILE%\\.t3");
}

module.exports = { DEFAULT_SOURCE, install, status, uninstall, mainPatch, byArchive };
