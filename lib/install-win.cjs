"use strict";
// Windows x64：把官方 T3 Code 复制一份到 %LOCALAPPDATA%\Programs\T3 Code Extensions，打上扩展宿主补丁，建开始菜单快捷方式。官方版不动。
// Windows 版 Electron 不校验 asar（EnableEmbeddedAsarIntegrityValidation 关着），只换 resources 里的两个 asar，exe 和它的 Authenticode 签名不动。
// 签名只覆盖 exe：asar 里要改的文件都先核对 T3_VERSION 的原始哈希（patchArchive），其余文件不另外校验。
// 官方安装目录和装好的这份一样是本用户可写的，多校验也挡不住本用户下的篡改；这里只确认拿到的是官方 T3_VERSION。
// 自动更新（host/update-main.cjs 起）：official 用下载的官方安装程序把官方版静默升到 T3_VERSION；update 等 app 退出后照 install 做一份新的，
// 和安装目录对调。更新器用官方版的 exe 跑：安装目录里的 exe 开着时，这个目录挪不走。
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readAsar, findOne } = require("./asar.cjs");
const { T3_VERSION, PROFILE_NAME, userDataPatch } = require("./patch.cjs");
const { APP_NAME, BUNDLE_ID, ISOLATED_PORT, patchArchive, patchesFor } = require("../install.cjs");
const { t3xNewerVersion } = require("../host/pure.js");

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
const CACHE_DIR = path.join(os.homedir(), "AppData", "Local", "t3code-extensions"); // 和 host/update-main.cjs 的 cacheDir 一致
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
  // 安装器只用系统自带的模块，避免 Windows PowerShell 误加载父进程的 PowerShell 7 模块。
  const setup = '$env:PSModulePath = "$PSHOME\\Modules"; [Console]::OutputEncoding = [Text.Encoding]::UTF8';
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `${setup}; ${script}`], {
    encoding: "utf8",
    env: { ...process.env, ...vars },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function verifyOfficial(exe) {
  let out;
  try {
    out = powershell('$s = Get-AuthenticodeSignature -LiteralPath $env:T3X_FILE -ErrorAction Stop; "$($s.Status)|$($s.SignerCertificate.Subject)"', { T3X_FILE: exe });
  } catch (error) {
    throw new Error(`Windows 无法读取官方签名：${error.stderr?.trim() || error.message}`, { cause: error });
  }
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

/** 正在跑的程序（不算自己）：{ file: 小写的完整路径, child: Electron 的子进程（命令行带 --type=）}。别的用户的进程读不到路径，不算。 */
function processes() {
  const out = powershell("Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { $c = [int]($_.CommandLine -match ' --type='); \"$($_.ProcessId)|$c|$($_.ExecutablePath)\" }");
  return out
    .split(/\r?\n/)
    .map((line) => line.split("|"))
    .filter(([pid, , file]) => typeof file === "string" && Number(pid) !== process.pid)
    .map(([, child, file]) => ({ file: file.toLowerCase(), child: child === "1" }));
}
/** 有没有程序从 dir 里跑着：主程序、它的子进程和带的 t3-resource-monitor 等都算，开着时目录挪不走。 */
const dirRunning = (dir) => processes().some((p) => p.file.startsWith(path.join(dir, path.sep).toLowerCase()));
const isRunning = () => dirRunning(INSTALL_DIR);
/** app 的主进程（有窗口的那个）在不在：只剩卡住的子进程、附带程序时算不在。 */
const appOpen = () => processes().some((p) => p.file === installedExe().toLowerCase() && !p.child);

/** 官方安装程序会装到哪：它按用户安装时在注册表里登记的位置；找不到或不止一个时 null。 */
function registeredOfficial() {
  const out = powershell("Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -like 'T3 Code (Beta)*' } | ForEach-Object { (Get-ItemProperty ('HKCU:\\Software\\' + $_.PSChildName) -ErrorAction SilentlyContinue).InstallLocation }");
  const dirs = out.split(/\r?\n/).filter(Boolean);
  return dirs.length === 1 ? dirs[0] : null;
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
  assert.equal(officialVersion(from), T3_VERSION, `需要官方 T3 Code ${T3_VERSION}：${path.join(from, OFFICIAL_EXE)}`);
  fs.mkdirSync(PROGRAMS, { recursive: true });
  const staging = fs.mkdtempSync(path.join(PROGRAMS, ".t3-extensions-"));
  try {
    build(from, isolated, path.join(staging, APP_NAME));
    fs.renameSync(path.join(staging, APP_NAME), INSTALL_DIR);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  makeShortcut();
  status();
}

/** 官方版的版本号（读 app.asar 里的 package.json）；没装返回 null。 */
function officialVersion(dir) {
  if (!fs.existsSync(path.join(dir, OFFICIAL_EXE))) return null;
  return JSON.parse(readAsar(path.join(dir, "resources", "app.asar")).read("package.json")).version;
}

/** 把官方版 from 复制到 dir（还不存在）、校验签名、打补丁：做好的就是一份完整的安装，等着挪到位。 */
function build(from, isolated, dir) {
  console.log("复制官方版…");
  // 不带官方的卸载程序：它卸的是自己所在的目录，还会删掉官方版的注册表项和快捷方式
  fs.cpSync(from, dir, { recursive: true, filter: (src) => path.dirname(src) !== from || !path.basename(src).startsWith("Uninstall ") });
  fs.renameSync(path.join(dir, OFFICIAL_EXE), path.join(dir, EXE));
  console.log("校验官方签名…");
  verifyOfficial(path.join(dir, EXE)); // 校验复制出来的这份
  console.log("打补丁…");
  byArchive(path.join(dir, "resources"), patchesWin(isolated), (file, _asar, list) => {
    patchArchive(file, list, `${file}.patched`);
    fs.renameSync(`${file}.patched`, file);
  });
  // source：官方版在哪，自动更新从那里重做（host/update-main.cjs 也读）
  fs.writeFileSync(path.join(dir, MARK_FILE), JSON.stringify({ id: BUNDLE_ID, t3Version: T3_VERSION, isolated, source: from }));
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 自动更新的下载目录：只认主进程在缓存目录里直接建的 work-*（不是链接），而且本文件就在它的 source/lib 里。不对就什么都不动。 */
function checkWork(work) {
  const real = fs.realpathSync(work);
  assert(
    !fs.lstatSync(work).isSymbolicLink() && /^work-[\w-]+$/.test(path.basename(real)) && path.dirname(real) === fs.realpathSync(CACHE_DIR) && fs.realpathSync(__dirname) === path.join(real, "source", "lib"),
    `不是自动更新的下载目录：${work}`,
  );
}

/**
 * 自动更新的第一步（主进程等它跑完才起更新器）：用下载目录里的官方安装程序 official.exe 把官方版静默升到 T3_VERSION。
 * 签名不对时连缓存里的那份（主进程留的同一个文件）一起删掉，下次重新下。官方版已经是这一版就不装；找不到、比它新、正在运行时不装，报错。
 */
function official(work, { source = officialSource(), run = (exe, args) => execFileSync(exe, args, { stdio: "ignore", timeout: 15 * 60_000, windowsHide: true }) } = {}) {
  checkWork(work);
  const exe = path.join(work, "official.exe");
  try {
    verifyOfficial(exe);
  } catch (error) {
    fs.rmSync(path.join(CACHE_DIR, `T3-Code-${T3_VERSION}-x64.exe`), { force: true }); // 文件名和 host/update-main.cjs 的 officialFile 一致
    throw error;
  }
  const current = officialVersion(source);
  // 官方安装程序按注册表里登记的位置装：登记的就是 source、那里找得到官方版才装，免得改到别处
  assert(current, `找不到官方 T3 Code：${path.join(source, OFFICIAL_EXE)}`);
  const target = registeredOfficial();
  assert(target && sameFile(path.resolve(target), path.resolve(source)), `官方安装程序会装到 ${target ?? "（没找到登记的位置）"}，不是 ${source}，没有自动升级`);
  if (current === T3_VERSION) return console.log(`官方 T3 Code 已经是 ${T3_VERSION}`);
  assert(!t3xNewerVersion(current, T3_VERSION), `官方 T3 Code 已经是 ${current}，比这一版针对的 ${T3_VERSION} 新，没有更新`);
  assert(!dirRunning(source), "官方 T3 Code 正在运行：先退出它，再更新"); // 官方安装程序会结束它、换掉它的文件
  console.log(`安装官方 T3 Code ${T3_VERSION}…`);
  run(exe, ["/S", "--updated"]); // 和官方自己的更新器一样：静默、按更新装，装完不自动打开
  assert.equal(officialVersion(source), T3_VERSION, `官方 T3 Code 没有更新到 ${T3_VERSION}`);
}

/** 挪目录：刚退出的进程、杀毒软件可能还短暂占着里面的文件，被占用时等一会儿再试（最多约 10 秒）。 */
async function moveRetrying(from, to) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      await sleep(500);
    }
  }
}

/** 官方版在哪：安装标记里记的（0.9.1 起），没有时是默认位置。 */
const officialSource = () => readMark()?.source ?? DEFAULT_SOURCE;

/** 重新打开 app，等它起来或者报错：去掉更新器自己用的 Electron 变量，免得传给 app。 */
function reopen() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ASAR;
  return new Promise((resolve, reject) => {
    const child = spawn(installedExe(), [], { cwd: INSTALL_DIR, env, detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * 自动更新（主进程用官方版的 exe 起，见 host/update-main.cjs）：等 app 完全退出，照 install 做一份新的，和安装目录对调，重新打开。
 * work 是主进程的下载目录：source/ 是这一版的源码（本文件在 source/lib 里）。结果写到 update-result.json，app 下次启动时提示。
 * 没做成时原来的 app 不动；对调到一半出错、又放不回去时，原来的 app 留在报出的位置。
 */
async function update(work, { source = officialSource(), open = reopen, exitTimeout = 10 * 60_000, running = isRunning } = {}) {
  checkWork(work);
  const mark = readMark();
  assert(mark, `无法确认是本工具安装的应用：${INSTALL_DIR}`);
  // 报到：主进程等到它才退出 app。之后只剩等 app 退出，出什么错都会写结果、重新打开 app
  fs.writeFileSync(path.join(work, "ready"), "");
  const result = { version: require("../package.json").version, t3Version: T3_VERSION };
  let staging = null;
  let keep = false;
  try {
    // T3 退出前要等后台关完，卡住时它自己会强制退出
    for (const end = Date.now() + exitTimeout; running(); await sleep(500)) assert(Date.now() < end, `${APP_NAME} 没有退出，没有更新`);
    assert.equal(officialVersion(source), T3_VERSION, `需要官方 T3 Code ${T3_VERSION}`);
    staging = fs.mkdtempSync(path.join(PROGRAMS, ".t3-extensions-"));
    const next = path.join(staging, "next");
    const previous = path.join(staging, "previous");
    build(source, mark.isolated, next);
    assert(!running(), `${APP_NAME} 又被打开了，这次没有替换`); // 做新版的这一会儿里
    await moveRetrying(INSTALL_DIR, previous);
    try {
      fs.renameSync(next, INSTALL_DIR);
    } catch (error) {
      try {
        fs.renameSync(previous, INSTALL_DIR);
      } catch {
        keep = true; // 原来的 app 只剩这一份，留着
        throw new Error(`${error.message}；原来的应用在 ${previous}`);
      }
      throw error;
    }
    console.log(`已更新到 ${result.version}`);
    result.ok = true;
  } catch (error) {
    result.ok = false;
    result.error = error.message;
    console.error("错误：", error.message);
  }
  if (staging && !keep) {
    try {
      fs.rmSync(staging, { recursive: true });
    } catch (error) {
      console.error(`有文件没删掉（${error.code ?? error.message}），剩下的在 ${staging}，可以手动删除`);
    }
  }
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CACHE_DIR, "update-result.json"), JSON.stringify(result));
  } catch (error) {
    console.error("没能写下更新结果：", error.message); // 照样重新打开 app
  }
  // 主进程没在跑就打开：只剩卡住的子进程、附带程序（等超时了）时也打开，不然用户手上没有 app
  if (readMark() && !appOpen()) {
    try {
      await open();
    } catch (error) {
      console.error("没能重新打开：", error.message);
    }
  }
  fs.rmSync(work, { recursive: true, force: true }); // 本进程的代码已经读进来了，删了不影响
  return result;
}

module.exports = { DEFAULT_SOURCE, CACHE_DIR, install, status, uninstall, update, official, verifyOfficial, mainPatch, byArchive };
