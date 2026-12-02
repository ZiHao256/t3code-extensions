"use strict";
// Linux 的安装与更新用最小 Electron 目录；官方包另走 verify 和发布前冒烟。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const zlib = require("node:zlib");
const linux = require("../lib/linux.cjs");
const installer = require("../install.cjs");
const { T3_VERSION } = require("../lib/patch.cjs");
const { readAsar, sha256 } = require("../lib/asar.cjs");
const load = require("./platform-module.cjs");
const updater = load("../host/update-main.cjs", "linux");
const { fakeElectron } = require("./fake-electron.cjs");
const MAIN = 'const input = {}, path = require("node:path"), names = { current: "t3code" };\nconst destinationPath = path.join(input.appDataDirectory, names.current);\n';
const PATCH = { id: "main", label: "主进程", targetRegex: /^main\.cjs$/, originalHash: sha256(Buffer.from(MAIN)), marker: "/* PATCHED */", module: "commonjs", apply: (text) => text + "/* PATCHED */" };
const PROFILE = { ...PATCH, id: "user-data", marker: '"t3-extensions-profile/electron"', apply: (text) => text.replace('"t3code"', '"t3-extensions-profile/electron"') };

function asar(file, pkg = { name: "t3code", version: T3_VERSION }) {
  const contents = { "package.json": JSON.stringify(pkg), "main.cjs": MAIN };
  const files = {};
  let offset = 0;
  for (const [key, text] of Object.entries(contents)) {
    const size = Buffer.byteLength(text);
    files[key] = { size, offset: String(offset) };
    offset += size;
  }
  const json = Buffer.from(JSON.stringify({ files }));
  const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(header.length - 8, 4);
  header.writeUInt32LE(header.length - 12, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, ...Object.values(contents).map((text) => Buffer.from(text))]));
}
function app(root) {
  asar(path.join(root, "resources", "app.asar"));
  fs.writeFileSync(path.join(root, "t3code"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(root, "chrome-sandbox"), "sandbox");
  fs.symlinkSync("t3code", path.join(root, "AppRun"));
  return root;
}
function arMember(name, body) {
  const header = `${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(body.length).padEnd(10)}\x60\n`;
  return Buffer.concat([Buffer.from(header), body, ...(body.length % 2 ? [Buffer.from("\n")] : [])]);
}
function deb(file, tar, name = "data.tar", format = "simple") {
  const members = [arMember("/", Buffer.from("symbols")), arMember("debian-binary/", Buffer.from("2.0\n"))];
  if (format === "bsd") members.push(arMember(`#1/${name.length}`, Buffer.concat([Buffer.from(name), tar])));
  else if (format === "gnu") members.push(arMember("//", Buffer.from(`${name}/\n`)), arMember("/0", tar));
  else members.push(arMember(`${name}/`, tar));
  fs.writeFileSync(file, Buffer.concat([Buffer.from("!<arch>\n"), ...members]));
  return file;
}
function debFixture(dir) {
  const root = path.join(dir, "deb-root");
  app(path.join(root, "opt", "T3 Code (Beta)"));
  const icon = path.join(root, "usr/share/icons/hicolor/512x512/apps/t3code.png");
  fs.mkdirSync(path.dirname(icon), { recursive: true });
  fs.writeFileSync(icon, "icon-512");
  const tar = execFileSync("tar", ["-cf", "-", "-C", root, "."]);
  return deb(path.join(dir, "official.deb"), tar);
}
async function fixture(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-linux-"));
  const p = linux.paths({ home: path.join(dir, "home"), env: {} });
  p.proc = path.join(dir, "proc");
  p.official = path.join(dir, "missing-official");
  fs.mkdirSync(p.proc);
  const patchesFor = installer.patchesFor;
  installer.patchesFor = (isolated) => isolated ? [PATCH, PROFILE] : [PATCH];
  try { await fn(dir, p); } finally {
    installer.patchesFor = patchesFor;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function work(p) {
  fs.mkdirSync(p.cacheDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(p.cacheDir, "work-"));
  fs.mkdirSync(path.join(dir, "source"));
  return dir;
}
const updateOptions = (p, w, extra = {}) => ({ paths: p, sourceDir: path.join(w, "source"), open() {}, ...extra });

module.exports = (test) => {
  if (process.platform !== "linux") return;
  test("Linux 路径：XDG 空值回退，缓存和隔离目录各自独立", () => {
    const p = linux.paths({ home: "/home/a", env: { XDG_DATA_HOME: " /data ", XDG_CONFIG_HOME: "/config", XDG_CACHE_HOME: "/cache" } });
    assert.equal(p.installDir, "/data/t3code-extensions");
    assert.equal(p.profileDir, "/config/t3-extensions-profile");
    assert.equal(p.cacheDir, "/cache/t3code-extensions");
    assert.equal(linux.paths({ home: "/home/a", env: { XDG_DATA_HOME: " " } }).dataHome, "/home/a/.local/share");
    assert.equal(updater.cacheDir("/home/a", "linux", {}), "/home/a/.cache/t3code-extensions");
    assert.equal(updater.cacheDir("/home/a", "linux", { XDG_CACHE_HOME: " /cache " }), p.cacheDir);
    assert.equal(updater.cacheDir("/home/a", "darwin", {}), "/home/a/Library/Caches/t3code-extensions");
    for (const [arch, suffix] of [["arm64", "arm64"], ["x64", "amd64"]]) assert.equal(updater.officialFile(T3_VERSION, arch, "linux"), `T3-Code-${T3_VERSION}-${suffix}.deb`);
    assert.equal(updater.officialFile(T3_VERSION, "x64", "darwin"), `T3-Code-${T3_VERSION}-x64.zip`);
  });

  test("Linux 来源：/opt 优先，只接受唯一 AppImage，支持 squashfs-root", () => fixture((dir, p) => {
    assert.throws(() => linux.resolveSource(undefined, p), /找到 0.*\.deb/);
    const downloads = path.join(p.home, "Downloads");
    fs.mkdirSync(downloads, { recursive: true });
    const image = path.join(downloads, "t3-code-X64.appimage");
    fs.writeFileSync(image, "");
    fs.mkdirSync(path.join(downloads, "T3-Code-directory.AppImage"));
    assert.equal(linux.resolveSource(undefined, p), image);
    fs.writeFileSync(path.join(downloads, "T3-Code-arm64.AppImage"), "");
    assert.throws(() => linux.resolveSource(undefined, p), /找到 2/);
    app(p.official);
    assert.equal(linux.resolveSource(undefined, p), p.official);
    assert.equal(linux.resolveSource(image, p), image);
    const extracted = app(path.join(dir, "unpacked", "squashfs-root"));
    assert.equal(linux.unpackSource(path.dirname(extracted), dir).appRoot, extracted);
  }));

  test("Linux deb：纯 Node 读取 ar，GNU / 与长文件名、BSD #1/、四种 tar 压缩", () => fixture((dir) => {
    const input = path.join(dir, "in");
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, "hello"), "hello");
    const tar = execFileSync("tar", ["-cf", "-", "-C", input, "."]);
    const variants = [["", tar], [".gz", zlib.gzipSync(tar)], [".xz", execFileSync("xz", ["-c"], { input: tar })]];
    // zstd 是系统 tar 的可选解压器；没有时仍测试对应 ar 成员名。
    try { variants.push([".zst", execFileSync("zstd", ["-q", "-c"], { input: tar })]); } catch (error) { if (error.code !== "ENOENT") throw error; }
    for (const [ext, data] of variants) for (const format of ["simple", "bsd", "gnu"]) {
      const staging = path.join(dir, `extract-${ext}-${format}`);
      fs.mkdirSync(staging);
      const file = deb(path.join(staging, "test.deb"), data, `data.tar${ext}`, format);
      assert.equal(linux.debData(file).name, `data.tar${ext}`);
      assert.equal(fs.readFileSync(path.join(linux.unpackDeb(file, staging), "hello"), "utf8"), "hello");
    }
    const broken = path.join(dir, "bad.deb");
    for (const bytes of [Buffer.from("not deb"), Buffer.from("!<arch>\nshort"), Buffer.from("!<arch>\n")]) {
      fs.writeFileSync(broken, bytes);
      assert.throws(() => linux.debData(broken), /deb|ar/);
    }
  }));

  test("Linux deb：拒绝越界与绝对 tar 路径", () => fixture((dir) => {
    fs.writeFileSync(path.join(dir, "hello"), "hello");
    for (const prefix of ["../", "/"]) {
      const tar = execFileSync("tar", ["-cf", "-", "-C", dir, `--transform=s|^|${prefix}|`, "hello"]);
      const staging = fs.mkdtempSync(path.join(dir, "unsafe-"));
      const file = deb(path.join(staging, "test.deb"), tar);
      assert.throws(() => linux.unpackDeb(file, staging), /路径无效|Command failed/);
      assert(!fs.existsSync(path.join(staging, "hello")));
    }
  }));

  for (const format of ["directory", "deb"]) test(`Linux 安装 / 状态 / 卸载：${format}，隔离模式与协议入口`, () => fixture((dir, p) => {
    const source = format === "deb" ? debFixture(dir) : app(path.join(dir, "official"));
    for (const isolated of [false, true]) {
      linux.install(source, isolated, { paths: p });
      assert(linux.isOurs(p));
      assert.equal(fs.readlinkSync(path.join(p.installDir, "app", "AppRun")), "t3code");
      assert(!fs.existsSync(path.join(p.installDir, "app", "chrome-sandbox")));
      assert.equal(fs.statSync(path.join(p.installDir, "launch.sh")).mode & 0o777, 0o755);
      const launch = fs.readFileSync(path.join(p.installDir, "launch.sh"), "utf8");
      assert(launch.includes("T3CODE_DISABLE_AUTO_UPDATE=1"));
      assert.equal(launch.includes("T3CODE_HOME="), isolated);
      const entry = fs.readFileSync(p.desktopFile, "utf8");
      assert.equal(entry.includes("MimeType="), !isolated);
      assert(entry.includes(`Exec="${p.installDir}/launch.sh" %U`));
      if (format === "deb") assert.equal(fs.readFileSync(path.join(p.installDir, "t3code-extensions.png"), "utf8"), "icon-512");
      const main = readAsar(path.join(p.installDir, "app/resources/app.asar")).read("main.cjs").toString();
      assert(main.includes(PATCH.marker));
      if (isolated) assert(main.includes(`const destinationPath = ${JSON.stringify(path.join(p.profileDir, "electron"))};`));
      linux.status({ paths: p });
      linux.install(source, isolated, { paths: p });
      fs.mkdirSync(p.profileDir, { recursive: true });
      fs.writeFileSync(path.join(p.profileDir, "keep"), "data");
      linux.uninstall({ paths: p });
      assert(!fs.existsSync(p.installDir) && !fs.existsSync(p.desktopFile));
      assert(fs.existsSync(path.join(p.profileDir, "keep")));
    }
  }));

  test("Linux 状态：拒绝错误版本、其他应用和缺失的补丁", () => fixture((dir, p) => {
    const source = app(path.join(dir, "official"));
    linux.install(source, false, { paths: p });
    const meta = path.join(p.installDir, ".t3x-install.json");
    const saved = fs.readFileSync(meta);
    fs.writeFileSync(meta, JSON.stringify({ bundleId: "other" }));
    assert.throws(() => linux.status({ paths: p }), /其他应用/);
    assert.throws(() => linux.uninstall({ paths: p }), /无法确认/);
    fs.writeFileSync(meta, JSON.stringify({ bundleId: "local.t3-extensions.app", t3Version: "0.0.0" }));
    assert.throws(() => linux.status({ paths: p }), /0\.1\.13/);
    fs.writeFileSync(meta, saved);
    asar(path.join(p.installDir, "app/resources/app.asar"));
    assert.throws(() => linux.status({ paths: p }), /补丁不完整/);
    asar(path.join(source, "resources/app.asar"), { name: "other", version: T3_VERSION });
    assert.throws(() => linux.verifyOfficial(source), /需要官方/);
  }));

  test("Linux 进程：/proc 排除自身，识别 (deleted)，运行中不卸载", () => fixture((dir, p) => {
    linux.install(app(path.join(dir, "official")), false, { paths: p });
    const exe = path.join(p.installDir, "app/t3code");
    for (const [pid, target] of [[process.pid, exe], [999990, exe], [999991, `${exe} (deleted)`], [999992, "/opt/t3code"]]) {
      fs.mkdirSync(path.join(p.proc, String(pid)));
      fs.symlinkSync(target, path.join(p.proc, String(pid), "exe"));
    }
    fs.mkdirSync(path.join(p.proc, "999993"));
    assert.deepEqual(linux.runningPids(p.installDir, p).sort(), [999990, 999991]);
    assert.throws(() => linux.uninstall({ paths: p }), /先退出/);
    linux.status({ paths: p });
  }));

  test("Linux 启动器：沙箱探测、显式参数、隔离环境与空格引号路径", () => fixture((dir, p) => {
    p.installDir = path.join(dir, "space ' $ folder");
    p.profileDir = path.join(dir, "config ' $ folder");
    fs.mkdirSync(path.join(p.installDir, "app"), { recursive: true });
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "unshare"), '#!/bin/sh\nexit "${USERNS_EXIT:-1}"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(p.installDir, "app/t3code"), '#!/bin/sh\nprintf "%s\\n" "$T3CODE_DISABLE_AUTO_UPDATE" "$T3CODE_HOME" "$T3CODE_PORT" "$@"\n', { mode: 0o755 });
    const launch = path.join(p.installDir, "launch.sh");
    fs.writeFileSync(launch, linux.launcher(p, true), { mode: 0o755 });
    const env = { PATH: `${bin}:/usr/bin:/bin` };
    const run = (args, extra = {}) => execFileSync(launch, args, { env: { ...env, ...extra }, encoding: "utf8" }).trim().split("\n");
    assert.deepEqual(run(["a b"]), ["1", path.join(p.profileDir, "t3-home"), "3775", "--no-sandbox", "a b"]);
    assert.deepEqual(run(["--sandbox", "x"], { T3CODE_PORT: "4555" }).slice(2), ["4555", "--sandbox", "x"]);
    assert.deepEqual(run(["--no-sandbox"]).slice(3), ["--no-sandbox"]);
    assert.deepEqual(run(["x"], { USERNS_EXIT: "0" }).slice(3), ["x"]);
    assert(linux.desktop(p, true).includes('Exec="'));
  }));

  test("Linux 更新器：最小 asar 读取版本，坏头和非 T3 返回 null", () => fixture((dir) => {
    const root = app(path.join(dir, "app"));
    assert.equal(updater.officialVersion(root), T3_VERSION);
    asar(path.join(root, "resources/app.asar"), { name: "other", version: T3_VERSION });
    assert.equal(updater.officialVersion(root), null);
    fs.writeFileSync(path.join(root, "resources/app.asar"), Buffer.alloc(16, 255));
    assert.equal(updater.officialVersion(root), null);
    assert.equal(updater.officialVersion(path.join(dir, "missing")), null);
  }));

  test("Linux 更新器：按架构下载 deb、复用缓存，保留两种平台的回滚目录", () => fixture(async (dir, p) => {
    const top = path.join(dir, "source", "repo");
    fs.mkdirSync(top, { recursive: true });
    fs.writeFileSync(path.join(top, "package.json"), JSON.stringify({ version: "0.8.3", t3Version: T3_VERSION }));
    fs.writeFileSync(path.join(top, "install.cjs"), "");
    const tar = execFileSync("tar", ["-czf", "-", "-C", path.dirname(top), "repo"]);
    const bytes = fs.readFileSync(debFixture(dir));
    const seen = [];
    const fetch = async (url) => {
      seen.push(url);
      const body = url.includes("/tarball/") ? tar : bytes;
      return new Response(body, { headers: { "content-length": String(body.length) } });
    };
    const root = p.cacheDir;
    for (const name of ["T3 Code Extensions.app", "t3code-extensions.previous"]) {
      const rescue = work(p);
      fs.mkdirSync(path.join(rescue, name));
      fs.utimesSync(rescue, new Date(0), new Date(0));
    }
    const stale = work(p);
    fs.utimesSync(stale, new Date(0), new Date(0));
    fs.writeFileSync(path.join(root, "T3-Code-old.zip"), "old");
    fs.writeFileSync(path.join(root, "T3-Code-old.deb"), "old");
    const options = { fetch, home: p.home, arch: "arm64", official: null, env: {}, progress() {} };
    const release = { tag: "v0.8.3", sha: "a".repeat(40) };
    const first = await updater.prepare(release, options);
    assert(seen[1].endsWith(`T3-Code-${T3_VERSION}-arm64.deb`));
    assert(fs.readFileSync(path.join(first.work, "official.deb")).equals(bytes));
    assert(!fs.existsSync(stale));
    assert.equal(fs.readdirSync(root).filter((n) => n.startsWith("work-")).length, 3);
    for (const ext of ["zip", "deb"]) assert(!fs.existsSync(path.join(root, `T3-Code-old.${ext}`)));
    await updater.prepare(release, options);
    assert.equal(seen.length, 3, "第二次只下载源码");
    await updater.prepare(release, { ...options, arch: "x64" });
    assert(seen.at(-1).endsWith(`T3-Code-${T3_VERSION}-amd64.deb`));
  }));

  for (const mode of ["deb", "directory", "cross-device", "rollback", "rescue", "busy", "bad-package"]) test(`Linux 更新替换：${mode}`, () => fixture(async (dir, p) => {
    const source = app(path.join(dir, "official"));
    linux.install(source, true, { paths: p });
    fs.writeFileSync(path.join(p.installDir, "old-only"), "old");
    const w = work(p);
    if (mode === "deb") fs.copyFileSync(debFixture(dir), path.join(w, "official.deb"));
    if (mode === "bad-package") {
      fs.writeFileSync(path.join(w, "official.deb"), "bad");
      fs.writeFileSync(path.join(p.cacheDir, updater.officialFile(T3_VERSION, process.arch)), "bad");
    }
    if (mode === "busy") {
      fs.mkdirSync(path.join(p.proc, "999990"));
      fs.symlinkSync(path.join(p.installDir, "app/t3code"), path.join(p.proc, "999990/exe"));
    }
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (mode === "cross-device" && from === p.installDir && to.startsWith(p.cacheDir + path.sep)) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      if (["rollback", "rescue"].includes(mode) && to === p.installDir && (mode === "rescue" || !from.endsWith(".previous"))) throw new Error("模拟替换失败");
      return rename(from, to);
    };
    const reopened = [];
    let result;
    try { result = await installer.update(w, updateOptions(p, w, { official: source, exitTimeout: 0, open: (target) => reopened.push(target) })); } finally { fs.renameSync = rename; }
    assert.equal(result.ok, ["deb", "directory", "cross-device"].includes(mode));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.cacheDir, "update-result.json"))), result);
    assert.equal(fs.existsSync(w), mode === "rescue");
    if (mode === "rescue") {
      assert(fs.existsSync(path.join(w, "t3code-extensions.previous/old-only")));
      assert.equal(reopened.length, 0);
    } else {
      assert.equal(fs.existsSync(path.join(p.installDir, "old-only")), !result.ok);
      assert.deepEqual(reopened, mode === "busy" ? [] : [p.installDir]);
      linux.status({ paths: p });
    }
    if (mode === "bad-package") assert(!fs.existsSync(path.join(p.cacheDir, updater.officialFile(T3_VERSION, process.arch))));
    assert(fs.existsSync(path.join(source, "chrome-sandbox")), "官方目录不动");
  }));

  test("Linux 更新：已有回滚副本不能覆盖或清掉", () => fixture(async (dir, p) => {
    const source = app(path.join(dir, "official"));
    linux.install(source, false, { paths: p });
    const w = work(p);
    const backup = path.join(p.dataHome, `.${path.basename(w)}.t3code-extensions.previous`);
    fs.mkdirSync(backup);
    fs.writeFileSync(path.join(backup, "keep"), "old");
    const result = await linux.update(w, updateOptions(p, w, { official: source }));
    assert.equal(result.ok, false);
    assert.match(result.error, /回滚目录已存在/);
    assert.equal(fs.readFileSync(path.join(backup, "keep"), "utf8"), "old");
    linux.status({ paths: p });
  }));

  test("Linux 更新：拒绝任意目录和符号链接，重新启动清掉 Electron 变量", () => fixture(async (dir, p) => {
    linux.install(app(path.join(dir, "official")), false, { paths: p });
    const w = work(p);
    await assert.rejects(linux.update(w, { paths: p }), /不是自动更新/);
    const link = path.join(p.cacheDir, "work-link");
    fs.symlinkSync(w, link);
    await assert.rejects(linux.update(link, updateOptions(p, w)), /不是自动更新/);
    const output = path.join(dir, "reopened");
    fs.writeFileSync(path.join(p.installDir, "launch.sh"), `#!/bin/sh\nprintf '%s' "\${ELECTRON_RUN_AS_NODE-unset}:\${ELECTRON_NO_ASAR-unset}:$KEEP" > '${output}'\n`, { mode: 0o755 });
    await linux.reopen(p.installDir, { PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1", KEEP: "yes" });
    for (const end = Date.now() + 2000; !fs.existsSync(output) && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
    assert.equal(fs.readFileSync(output, "utf8"), "unset:unset:yes");
  }));

  test("Linux 托盘：纯文字用有效可见 PNG，可缺 setTitle / setTemplateImage", () => {
    const tray = load("../host/tray-main.cjs", "linux");
    const { electron, trays, sender } = fakeElectron();
    delete electron.Tray.prototype.setTitle;
    const empty = electron.nativeImage.createEmpty;
    electron.nativeImage.createEmpty = () => { const img = empty(); delete img.setTemplateImage; return img; };
    tray.createTrays(electron).set(sender(1), "bar", { title: "test" });
    assert.equal(trays[0].img.reps.length, 1);
    const data = trays[0].img.reps[0].dataURL;
    tray.checkSpec({ icon: data });
    const bytes = Buffer.from(data.split(",")[1], "base64");
    assert(bytes.readUInt32BE(16) <= 64 && bytes.readUInt32BE(20) <= 64);
    const idat = [];
    for (let off = 8; off < bytes.length;) {
      const n = bytes.readUInt32BE(off);
      assert.equal(zlib.crc32(bytes.subarray(off + 4, off + 8 + n)), bytes.readUInt32BE(off + 8 + n));
      if (bytes.toString("ascii", off + 4, off + 8) === "IDAT") idat.push(bytes.subarray(off + 8, off + 8 + n));
      off += n + 12;
    }
    assert(zlib.inflateSync(Buffer.concat(idat)).some((v) => v !== 0), "不能全透明");
  });

  test("Linux 小窗：不用 panel，零边界按鼠标所在屏幕摆放，不越工作区", () => {
    const tray = load("../host/tray-main.cjs", "linux");
    for (const fallback of [false, true]) {
      const { electron, trays, sender, popover } = fakeElectron();
      const wa = { x: -1000, y: 50, width: 900, height: 600 };
      electron.screen.getDisplayNearestPoint = fallback ? undefined : () => ({ workArea: wa });
      electron.screen.getPrimaryDisplay = () => ({ workArea: wa });
      electron.screen.getCursorScreenPoint = fallback ? undefined : () => ({ x: -105, y: 645 });
      const m = tray.createTrays(electron, () => {});
      const wc = sender(1);
      m.intercept(wc);
      const { openToken } = m.set(wc, "bar", { title: "x", popover: { width: 360, height: 300 } });
      trays[0].getBounds = () => fallback ? null : { x: 0, y: 0, width: 0, height: 0 };
      const details = { url: "about:blank", frameName: `t3x-tray:bar:${openToken}` };
      const allowed = wc.handler(details);
      assert.equal(allowed.overrideBrowserWindowOptions.type, undefined);
      const win = popover();
      win.setVisibleOnAllWorkspaces = () => { throw new Error("Wayland 不支持"); };
      wc.emit("did-create-window", win, details);
      m.popover(wc, "bar", true);
      const b = win.bounds;
      assert.equal(b.x, wa.x + wa.width - b.width - 6);
      assert.equal(b.y, fallback ? wa.y + 6 : wa.y + wa.height - b.height - 6);
    }
  });
};
