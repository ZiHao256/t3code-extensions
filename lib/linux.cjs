"use strict";
// Linux 安装入口：只写用户目录，官方包和 /opt 里的应用不动。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { readAsar, findOne } = require("./asar.cjs");
const { T3_VERSION } = require("./patch.cjs");
const BUNDLE_ID = "local.t3-extensions.app";
const DEFAULT_SOURCE = "/opt/T3 Code (Beta)";
const ASAR = path.join("resources", "app.asar");
const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

function paths({ home = os.homedir(), env = process.env } = {}) {
  const dataHome = env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config");
  const cacheHome = env.XDG_CACHE_HOME?.trim() || path.join(home, ".cache");
  return { home, dataHome, configHome, cacheDir: path.join(cacheHome, "t3code-extensions"), installDir: path.join(dataHome, "t3code-extensions"), profileDir: path.join(configHome, "t3-extensions-profile"), desktopFile: path.join(dataHome, "applications", "t3code-extensions.desktop"), official: DEFAULT_SOURCE, proc: "/proc" };
}
const getPaths = (opts = {}) => opts.paths ?? paths(opts);

function resolveSource(source, p = paths()) {
  if (source) return path.resolve(source);
  if (fs.existsSync(path.join(p.official, ASAR))) return p.official;
  const found = ["Applications", ".local/bin", "Downloads"].flatMap((dir) => {
    const root = path.join(p.home, dir);
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root).filter((name) => /^T3-Code.*\.AppImage$/i.test(name) && fs.statSync(path.join(root, name)).isFile()).map((name) => path.join(root, name));
  });
  assert.equal(found.length, 1, `找到 ${found.length} 个 AppImage；请传入官方 .AppImage、.deb 或 /opt/T3 Code (Beta) 路径`);
  return found[0];
}

/** ar 只取 data.tar；跳过符号表，识别 GNU 字符串表和 BSD 长文件名。 */
function debData(file) {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.toString("ascii", 0, 8), "!<arch>\n", "不是 deb/ar 安装包");
  let names = Buffer.alloc(0);
  let data;
  for (let off = 8; off < bytes.length;) {
    assert(off + 60 <= bytes.length && bytes.toString("ascii", off + 58, off + 60) === "`\n", "ar 头损坏");
    let name = bytes.toString("ascii", off, off + 16).trim();
    const sizeText = bytes.toString("ascii", off + 48, off + 58).trim();
    const size = Number(sizeText);
    assert(/^\d+$/.test(sizeText) && Number.isSafeInteger(size) && off + 60 + size <= bytes.length, "ar 长度无效");
    let body = bytes.subarray(off + 60, off + 60 + size);
    off += 60 + size + size % 2;
    if (name === "//") { names = body; continue; }
    if (name === "/" || name === "/SYM64/") continue;
    if (name.startsWith("#1/")) {
      const n = Number(name.slice(3));
      assert(Number.isSafeInteger(n) && n > 0 && n <= body.length, "BSD ar 文件名无效");
      name = body.toString("utf8", 0, n).replace(/\0+$/, "");
      body = body.subarray(n);
    } else if (/^\/\d+$/.test(name)) {
      const n = Number(name.slice(1));
      assert(n < names.length && names.indexOf(10, n) >= n, "GNU ar 文件名无效");
      name = names.toString("utf8", n, names.indexOf(10, n)).replace(/\/$/, "");
    } else name = name.replace(/\/$/, "");
    if (/^data\.tar(?:\.(?:xz|gz|zst))?$/.test(name)) {
      assert(!data, "deb 里有多个 data.tar");
      data = { name, bytes: body };
    }
  }
  assert(data, "deb 里没有 data.tar（支持 xz、gz、zst 和未压缩）");
  return data;
}

function unpackDeb(file, staging) {
  const data = debData(file);
  const tar = path.join(staging, data.name);
  const out = path.join(staging, "deb");
  fs.writeFileSync(tar, data.bytes);
  fs.mkdirSync(out);
  // GNU tar 会去掉绝对路径的 /；先检查列表，绝不靠它改名后继续解包。
  const entries = execFileSync("tar", ["-tf", tar], { encoding: "utf8", maxBuffer: 32 << 20 });
  for (const entry of entries.split("\n").filter(Boolean)) assert(!entry.startsWith("/") && !entry.split("/").includes(".."), `安装包路径无效：${entry}`);
  execFileSync("tar", ["-xf", tar, "-C", out], { stdio: "pipe" });
  return out;
}

function verifyOfficial(appRoot) {
  assert(fs.statSync(path.join(appRoot, "t3code")).isFile(), `找不到 t3code：${appRoot}`);
  const pkg = JSON.parse(readAsar(path.join(appRoot, ASAR)).read("package.json"));
  assert(pkg.name === "t3code" && pkg.version === T3_VERSION, `需要官方 T3 Code ${T3_VERSION}`);
  return appRoot;
}

function unpackSource(source, staging) {
  let root = source;
  if (fs.statSync(source).isFile()) {
    if (/\.deb$/i.test(source)) root = unpackDeb(source, staging);
    else {
      assert(/\.AppImage$/i.test(source), "请传入 .AppImage、.deb 或解开的 Electron 目录");
      const image = path.join(staging, "official.AppImage");
      fs.copyFileSync(source, image);
      fs.chmodSync(image, 0o700);
      execFileSync(image, ["--appimage-extract"], { cwd: staging, stdio: "ignore" });
      root = path.join(staging, "squashfs-root");
    }
  }
  const appRoot = [root, path.join(root, "squashfs-root"), path.join(root, "opt", "T3 Code (Beta)")].find((dir) => fs.existsSync(path.join(dir, ASAR)));
  assert(appRoot, `找不到 resources/app.asar：${source}`);
  verifyOfficial(appRoot);
  const icons = [512, 256].map((n) => path.join(root, "usr", "share", "icons", "hicolor", `${n}x${n}`, "apps", "t3code.png"));
  icons.push(path.join(appRoot, "t3code.png"), path.join(appRoot, ".DirIcon"));
  return { appRoot, icon: icons.find((f) => fs.existsSync(f)) };
}

function runningPids(installDir = paths().installDir, { proc = "/proc" } = {}) {
  const exe = path.join(installDir, "app", "t3code");
  if (fs.existsSync(proc)) return fs.readdirSync(proc).filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid).filter((pid) => {
    try { return fs.readlinkSync(path.join(proc, pid, "exe")).replace(/ \(deleted\)$/, "") === exe; } catch { return false; }
  }).map(Number);
  try {
    return execFileSync("lsof", ["-t", exe], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean).map(Number).filter((pid) => pid !== process.pid);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}
const isRunning = (p) => runningPids(p.installDir, p).length > 0;
function metadata(p) {
  try { return JSON.parse(fs.readFileSync(path.join(p.installDir, ".t3x-install.json"), "utf8")); } catch { return null; }
}
const isOurs = (p = paths()) => metadata(p)?.bundleId === BUNDLE_ID;

function launcher(p, isolated) {
  return `#!/bin/sh\nbase=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1\nexport T3CODE_DISABLE_AUTO_UPDATE=1\n${isolated ? `export T3CODE_HOME=${shellQuote(path.join(p.profileDir, "t3-home"))}\nexport T3CODE_PORT="\${T3CODE_PORT:-3775}"\n` : ""}sandbox=auto\nfor arg do\n  case "$arg" in --no-sandbox|--sandbox) sandbox=explicit ;; esac\ndone\nif [ "$sandbox" = auto ]; then\n  unshare -Ur true >/dev/null 2>&1 || set -- --no-sandbox "$@"\nfi\nexec "$base/app/t3code" "$@"\n`;
}

function desktop(p, isolated) {
  // Exec 的双引号和 desktop entry 的反斜杠各解一次；% 只用于字段码。
  const exec = path.join(p.installDir, "launch.sh").replace(/[\\"`$]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%");
  const icon = path.join(p.installDir, "t3code-extensions.png").replaceAll("\\", "\\\\");
  assert(!/[\r\n]/.test(exec + icon), "安装路径不能含换行");
  return `[Desktop Entry]\nName=T3 Code Extensions\nExec="${exec}" %U\nIcon=${icon}\nType=Application\nTerminal=false\nStartupWMClass=com.t3tools.T3Code\nCategories=Development;\n${isolated ? "" : "MimeType=x-scheme-handler/t3code;x-scheme-handler/t3code-dev;\n"}`;
}

function withBuild(source, isolated, place, opts = {}) {
  const p = getPaths(opts);
  const { patchArchive, patchesFor } = require("../install.cjs");
  fs.mkdirSync(p.dataHome, { recursive: true });
  const staging = fs.mkdtempSync(path.join(p.dataHome, ".t3x-build-"));
  try {
    const { appRoot, icon } = unpackSource(resolveSource(source, p), staging);
    const bundle = path.join(staging, "t3code-extensions");
    const app = path.join(bundle, "app");
    fs.cpSync(appRoot, app, { verbatimSymlinks: true, recursive: true });
    fs.rmSync(path.join(app, "chrome-sandbox"), { force: true });
    const target = path.join(app, ASAR);
    const patches = patchesFor(isolated).map((patch) => patch.id !== "user-data" ? patch : {
      ...patch,
      // 沿用 userDataPatch 的定位与原始哈希；绝对路径跟安装时的 XDG_CONFIG_HOME 一致。
      apply: (text) => {
        const original = "const destinationPath = path.join(input.appDataDirectory, names.current);";
        const patched = patch.apply(text);
        assert.equal(patched.split(original).length, 2, "找不到唯一的 Linux userData 目录位置");
        return patched.replace(original, `const destinationPath = ${JSON.stringify(path.join(p.profileDir, "electron"))};`);
      },
    });
    patchArchive(target, patches, `${target}.patched`);
    fs.chmodSync(`${target}.patched`, fs.statSync(target).mode & 0o777);
    fs.renameSync(`${target}.patched`, target);
    fs.writeFileSync(path.join(bundle, "launch.sh"), launcher(p, isolated), { mode: 0o755 });
    fs.copyFileSync(icon ?? path.join(__dirname, "..", "docs", "logo.svg"), path.join(bundle, "t3code-extensions.png"));
    fs.writeFileSync(path.join(bundle, ".t3x-install.json"), JSON.stringify({ bundleId: BUNDLE_ID, t3Version: T3_VERSION, isolated }));
    place(bundle);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function status(opts = {}) {
  const p = getPaths(opts);
  if (!fs.existsSync(p.installDir)) return console.log("尚未安装。");
  assert(isOurs(p), `安装位置被其他应用占用：${p.installDir}`);
  const info = metadata(p);
  assert.equal(info.t3Version, T3_VERSION, `需要基于 T3 Code ${T3_VERSION} 的版本，请卸载后重装`);
  const asar = readAsar(path.join(p.installDir, "app", ASAR));
  for (const patch of require("../install.cjs").patchesFor(info.isolated)) {
    const marker = patch.marker;
    assert(asar.read(findOne(asar, patch.targetRegex, patch.label)).toString("utf8").includes(marker), `${patch.label}的补丁不完整，请卸载后重装`);
  }
  console.log(`T3 Code Extensions（T3 Code ${T3_VERSION}）已安装，${isRunning(p) ? "运行中" : "未运行"}。`);
  console.log(`启动：${shellQuote(path.join(p.installDir, "launch.sh"))}`);
  console.log(info.isolated ? `独立数据：${p.profileDir}（端口 3775，可与官方版同时运行）` : "数据：与官方版共用 ~/.t3，两者不能同时运行");
}

function install(source, isolated = false, opts = {}) {
  const p = getPaths(opts);
  if (fs.existsSync(p.installDir)) return status(opts);
  const entry = desktop(p, isolated);
  fs.mkdirSync(path.dirname(p.desktopFile), { recursive: true });
  withBuild(source, isolated, (bundle) => {
    fs.renameSync(bundle, p.installDir);
    try { fs.writeFileSync(p.desktopFile, entry); } catch (error) {
      fs.rmSync(p.installDir, { recursive: true, force: true });
      throw error;
    }
  }, opts);
  status(opts);
}

function uninstall(opts = {}) {
  const p = getPaths(opts);
  if (!fs.existsSync(p.installDir)) return status(opts);
  assert(isOurs(p), `无法确认是本工具安装的应用：${p.installDir}`);
  assert(!isRunning(p), "请先退出 T3 Code Extensions");
  const isolated = metadata(p).isolated;
  fs.rmSync(p.installDir, { recursive: true });
  fs.rmSync(p.desktopFile, { force: true });
  console.log(`已卸载。用户数据保留${isolated ? `在 ${p.profileDir}` : ""}。`);
}

function reopen(app, env = process.env) {
  const clean = { ...env };
  delete clean.ELECTRON_RUN_AS_NODE;
  delete clean.ELECTRON_NO_ASAR;
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(app, "launch.sh"), [], { detached: true, stdio: "ignore", env: clean });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

async function update(work, opts = {}) {
  const p = getPaths(opts);
  const { official = p.official, open = (app) => reopen(app, opts.env), exitTimeout = 10 * 60_000, sourceDir = path.join(__dirname, "..") } = opts;
  const realWork = fs.realpathSync(work);
  assert(!fs.lstatSync(work).isSymbolicLink() && /^work-[\w-]+$/.test(path.basename(realWork)) && path.dirname(realWork) === fs.realpathSync(p.cacheDir) && fs.realpathSync(sourceDir) === path.join(realWork, "source"), `不是自动更新的下载目录：${work}`);
  assert(isOurs(p), `无法确认是本工具安装的应用：${p.installDir}`);
  fs.writeFileSync(path.join(work, "ready"), "");
  const result = { version: require("../package.json").version, t3Version: T3_VERSION };
  let keepWork = false;
  let moved = false;
  const backup = path.join(p.dataHome, `.${path.basename(work)}.t3code-extensions.previous`);
  try {
    for (const end = Date.now() + exitTimeout; isRunning(p); await new Promise((r) => setTimeout(r, 100))) assert(Date.now() < end, "T3 Code Extensions 没有退出，没有更新");
    const deb = path.join(work, "official.deb");
    const isolated = metadata(p).isolated;
    const previous = path.join(work, "t3code-extensions.previous");
    withBuild(fs.existsSync(deb) ? deb : official, isolated, (bundle) => {
      assert(!isRunning(p), "T3 Code Extensions 又被打开了，这次没有替换");
      // data 和 cache 可以在不同文件系统；真正的交换都在 data 内，work 留恢复入口。
      assert(!fs.existsSync(backup), `回滚目录已存在：${backup}`);
      fs.symlinkSync(backup, previous, "dir");
      fs.renameSync(p.installDir, backup);
      moved = true;
      try {
        fs.renameSync(bundle, p.installDir);
      } catch (error) {
        try { fs.renameSync(backup, p.installDir); } catch {
          keepWork = true;
          throw new Error(`${error.message}；原来的应用在 ${previous}`);
        }
        throw error;
      }
    }, opts);
    result.ok = true;
    console.log(`已更新到 ${result.version}`);
  } catch (error) {
    result.ok = false;
    result.error = error.message;
    console.error("错误：", error.message);
    // 坏包不留缓存；替换失败时也允许下次重新下载。
    try { fs.rmSync(path.join(p.cacheDir, `T3-Code-${T3_VERSION}-${process.arch === "arm64" ? "arm64" : "amd64"}.deb`), { force: true }); } catch (cacheError) { console.error("没能清掉官方包缓存：", cacheError.message); }
  }
  try { fs.writeFileSync(path.join(p.cacheDir, "update-result.json"), JSON.stringify(result)); } catch (error) { console.error("没能写下更新结果：", error.message); }
  if (isOurs(p) && !isRunning(p)) {
    try { await open(p.installDir); } catch (error) { console.error("没能重新打开：", error.message); }
  }
  if (!keepWork) {
    if (moved) fs.rmSync(backup, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
  return result;
}

module.exports = { paths, resolveSource, debData, unpackDeb, unpackSource, verifyOfficial, runningPids, isRunning, isOurs, launcher, desktop, withBuild, status, install, uninstall, reopen, update };
