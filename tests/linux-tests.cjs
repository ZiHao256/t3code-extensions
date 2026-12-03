"use strict";
// Linux 版（lib/linux.cjs）：用最小的假官方目录、假 deb、假 AppImage、假 sudo 在临时目录里跑安装、更新、沙箱配置，macOS 上也能跑。
// 对着官方包实跑（补丁打到真的 asar、真的 AppArmor、启动）见 node tests/verify.cjs "/opt/T3 Code (Beta)" 和发布前的实机检查。
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { readAsar, writeAsar, sha256 } = require("../lib/asar.cjs");
const { T3_VERSION } = require("../lib/patch.cjs");
const updateMain = require("../host/update-main.cjs");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const MAIN_KEY = "apps/desktop/dist-electron/main.cjs";
const ICON_KEY = "apps/desktop/prod-resources/icon.png";
const MAIN = "void 0;\n";
const shq = (s) => `'${s.replaceAll("'", "'\\''")}'`;

/** 写一个只有这些文件的 asar（key 用 / 分隔）。 */
function fakeAsar(file, entries) {
  const header = { files: {} };
  for (const key of Object.keys(entries)) {
    const parts = key.split("/");
    let node = header;
    for (const dir of parts.slice(0, -1)) node = node.files[dir] ??= { files: {} };
    node.files[parts.at(-1)] = { offset: "0", size: 0 };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAsar({ header, files: new Map(), read: (key) => Buffer.from(entries[key]) }, new Map(), file);
}

/** 只有 ELF 头的假程序（e_machine 是 arch 的），测试里不运行。 */
function elf(arch) {
  const head = Buffer.alloc(64);
  head.write("\x7fELF\x02\x01\x01", "latin1");
  head.writeUInt16LE({ x64: 62, arm64: 183 }[arch], 18);
  return head;
}
const otherArch = process.arch === "arm64" ? "x64" : "arm64";

/** 假的官方程序目录：t3code、resources/app.asar、chrome-sandbox 和一个符号链接。 */
function app(root, pkg = { name: "t3code", version: T3_VERSION }, arch = process.arch) {
  fakeAsar(path.join(root, "resources", "app.asar"), { "package.json": JSON.stringify(pkg), [MAIN_KEY]: MAIN, [ICON_KEY]: "icon-png" });
  fs.writeFileSync(path.join(root, "t3code"), elf(arch), { mode: 0o755 });
  fs.writeFileSync(path.join(root, "chrome-sandbox"), "sandbox");
  fs.symlinkSync("t3code", path.join(root, "AppRun"));
  return root;
}

/** 假 AppImage：--appimage-extract 时把 from 复制成 ./squashfs-root。 */
function appImage(file, from) {
  fs.writeFileSync(file, `#!/bin/sh\n[ "$1" = --appimage-extract ] || exit 2\nmkdir squashfs-root && cp -R ${shq(from)}/. squashfs-root/\n`, { mode: 0o755 });
  return file;
}

function arMember(name, body) {
  const header = `${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(body.length).padEnd(10)}\x60\n`;
  return Buffer.concat([Buffer.from(header), body, ...(body.length % 2 ? [Buffer.from("\n")] : [])]);
}
/** ar 包：符号表、debian-binary、data.tar（format：普通名字、GNU 的长文件名表、BSD 的 #1/）。 */
function deb(file, tar, name = "data.tar", format = "simple") {
  const members = [arMember("/", Buffer.from("symbols")), arMember("debian-binary/", Buffer.from("2.0\n"))];
  if (format === "bsd") members.push(arMember(`#1/${name.length}`, Buffer.concat([Buffer.from(name), tar])));
  else if (format === "gnu") members.push(arMember("//", Buffer.from(`${name}/\n`)), arMember("/0", tar));
  else members.push(arMember(`${name}/`, tar));
  fs.writeFileSync(file, Buffer.concat([Buffer.from("!<arch>\n"), ...members]));
  return file;
}
/** 只有一个文件的 tar（名字原样写进去，不经过 tar 命令）。 */
function rawTar(name, body) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write("0", 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512), Buffer.alloc(1024)]);
}

/** 临时目录里的一套位置、假 sudo（记下命令；fail 是要失败的命令前缀；apparmor_parser 在 loaded 登记加载、卸下）、认的官方包摘要（测试把自己做的包加进去）、收起输出。 */
async function fixture(fn) {
  const dir = tmp("t3x-linux-");
  const base = linux.paths({ home: path.join(dir, "home"), env: {}, uid: 4242 });
  const p = { ...base, apparmorFile: path.join(dir, "apparmor.d", "t3code-extensions-4242"), usernsSysctl: path.join(dir, "userns"), proc: path.join(dir, "proc"), apparmorLoaded: path.join(dir, "apparmor-loaded") };
  const loaded = path.join(p.apparmorLoaded, "t3code-extensions-4242.1"); // 内核里那份的样子：名字.序号
  fs.mkdirSync(p.proc);
  fs.mkdirSync(p.apparmorLoaded);
  fs.mkdirSync(path.dirname(p.apparmorFile));
  const calls = [];
  const state = { fail: null };
  const sudo = (args) => {
    calls.push(args.join(" "));
    if (state.fail && args.join(" ").startsWith(state.fail)) throw new Error(`假 sudo 失败：${state.fail}`);
    if (args[0] === "install") fs.copyFileSync(args[3], args[4]);
    if (args[0] === "rm") fs.rmSync(args[2], { force: true });
    if (args[0] === "apparmor_parser") fs.rmSync(loaded, { recursive: true, force: true });
    if (args[0] === "apparmor_parser" && args[1] === "-r") fs.mkdirSync(loaded);
  };
  const patches = (isolated, paths) => [{ ...linux.mainPatch(isolated, paths), originalHash: sha256(Buffer.from(MAIN)) }];
  const out = [];
  const saved = [console.log, console.error];
  console.log = console.error = (...a) => out.push(a.join(" "));
  try {
    await fn({ dir, p, opts: { paths: p, patches, sudo, digests: [] }, calls, state, out, loaded });
  } finally {
    [console.log, console.error] = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
let linux;
/** 把这个包当官方包认。 */
const trust = (opts, file) => (opts.digests.push(sha256(fs.readFileSync(file))), file);
const realExe = (p) => path.join(fs.realpathSync(p.installDir), "app", "t3code");

/** 下载目录：和主进程一样建在缓存目录里，里面放 source/（测试里本脚本不在那，用 sourceDir 指过去）。 */
function work(p) {
  fs.mkdirSync(p.cacheDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(p.cacheDir, "work-"));
  fs.mkdirSync(path.join(dir, "source"));
  return dir;
}

module.exports = (test) => {
  if (process.platform === "win32") return; // 要 sh、符号链接
  linux = require("../lib/linux.cjs");

  test("Linux 位置：按 XDG（空的、相对路径当没设），自动更新的缓存目录和安装的一致", () => {
    const p = linux.paths({ home: "/home/a", env: { XDG_DATA_HOME: " /data ", XDG_CONFIG_HOME: "/config", XDG_CACHE_HOME: "/cache" }, uid: 7 });
    assert.equal(p.installDir, "/data/t3code-extensions");
    assert.equal(p.desktopFile, "/data/applications/t3code-extensions.desktop");
    assert.equal(p.profileDir, "/config/t3-extensions-profile");
    assert.equal(p.cacheDir, "/cache/t3code-extensions");
    assert.equal(p.apparmorFile, "/etc/apparmor.d/t3code-extensions-7", "每个用户一份");
    const d = linux.paths({ home: "/home/a", env: { XDG_DATA_HOME: " ", XDG_CONFIG_HOME: "rel/dir" }, uid: 7 });
    assert.equal(d.installDir, "/home/a/.local/share/t3code-extensions");
    assert.equal(d.profileDir, "/home/a/.config/t3-extensions-profile");
    const saved = process.env.XDG_CACHE_HOME;
    try {
      for (const v of [undefined, "", "rel", " /x/cache "]) {
        if (v === undefined) delete process.env.XDG_CACHE_HOME;
        else process.env.XDG_CACHE_HOME = v;
        assert.equal(updateMain.cacheDir("/home/a", "linux"), linux.paths({ home: "/home/a", env: process.env, uid: 7 }).cacheDir, `XDG_CACHE_HOME=${v}`);
      }
    } finally {
      if (saved === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = saved;
    }
    assert.equal(updateMain.officialFile("0.1.13", "arm64", "linux"), "T3-Code-0.1.13-arm64.AppImage");
    assert.equal(updateMain.officialFile("0.1.13", "x64", "linux"), "T3-Code-0.1.13-x86_64.AppImage");
  });

  test("Linux 主进程开头：设好关自动更新、链接走启动脚本，独立数据时再设 T3CODE_HOME 和端口", () => {
    const p = linux.paths({ home: "/home/a", env: {}, uid: 7 });
    for (const isolated of [false, true]) {
      const text = linux.mainPatch(isolated, p).apply(MAIN);
      assert(text.startsWith("/* T3X_LINUX_MAIN_V1 */\n") && text.endsWith(MAIN));
      const env = { KEEP: "1" };
      vm.runInNewContext(text, { process: { env } });
      assert.deepEqual(env, {
        KEEP: "1",
        ...(isolated ? { T3CODE_HOME: "/home/a/.config/t3-extensions-profile/t3-home", T3CODE_PORT: "3775" } : {}),
        T3CODE_DISABLE_AUTO_UPDATE: "1",
        T3CODE_DESKTOP_LAUNCHER_PATH: "/home/a/.local/share/t3code-extensions/launch.sh",
      });
    }
  });

  test("Linux 应用菜单入口：Exec 按 T3 自己的规则转义（引号、$、反引号、反斜杠、%），路径里有换行不写", () => {
    const p = { ...linux.paths({ home: "/home/a", env: {}, uid: 7 }), installDir: '/home/a/we"ird $x `y` \\z 100% \'q\'' };
    const entry = linux.desktopEntry(p);
    // T3 读回自己写的链接入口用的就是这个规则（DesktopLinuxUrlHandler 的 parseUrlHandlerExecTarget）
    const exec = /^Exec=(.*) %U$/m.exec(entry)[1];
    const unescaped = exec.replace(/\\([\\nrt])/g, (_, c) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);
    const target = /^"(.*)"$/s.exec(unescaped)[1].replace(/\\([\\`$"])/g, (_, c) => c).replaceAll("%%", "%");
    assert.equal(target, `${p.installDir}/launch.sh`);
    assert.match(entry, /^Icon=\/home\/a\/we"ird \$x `y` \\\\z 100% 'q'\/t3code-extensions\.png$/m);
    assert.throws(() => linux.desktopEntry({ ...p, installDir: "/a\nb" }), /换行/);
  });

  test("Linux 启动脚本：用户命名空间用不了、也没有放行这份程序（真实路径）、加载着的 AppArmor 配置时才加 --no-sandbox；参数原样传，从链接打开也找得到程序", () =>
    fixture(({ dir, p, loaded }) => {
      p.installDir = path.join(dir, "space ' $ dir");
      fs.mkdirSync(path.join(p.installDir, "app"), { recursive: true });
      fs.writeFileSync(path.join(p.installDir, "app", "t3code"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
      const launch = path.join(p.installDir, "launch.sh");
      fs.writeFileSync(launch, linux.launcher(p), { mode: 0o755 });
      const bin = path.join(dir, "bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, "unshare"), '#!/bin/sh\nexit "${USERNS_EXIT:-1}"\n', { mode: 0o755 });
      const run = (file, args, extra = {}) => execFileSync(file, args, { env: { PATH: `${bin}:/usr/bin:/bin`, ...extra }, encoding: "utf8" }).trimEnd().split("\n");
      assert.deepEqual(run(launch, ["a b", "--x"]), ["--no-sandbox", "a b", "--x"]);
      assert.deepEqual(run(launch, ["a"], { USERNS_EXIT: "0" }), ["a"], "系统允许：开着沙箱");
      const link = path.join(dir, "link.sh");
      fs.symlinkSync(launch, link);
      assert.deepEqual(run(link, ["a"], { USERNS_EXIT: "0" }), ["a"], "经符号链接打开也找到安装目录");
      fs.writeFileSync(p.apparmorFile, linux.apparmorProfile("x", "/elsewhere/app/t3code"));
      assert.deepEqual(run(launch, ["a"]), ["--no-sandbox", "a"], "放行的是别的路径：不算");
      fs.writeFileSync(p.apparmorFile, linux.apparmorProfile("x", realExe(p)));
      assert.deepEqual(run(launch, ["a"]), ["--no-sandbox", "a"], "配置对，但内核里没加载：不算");
      fs.mkdirSync(loaded);
      assert.deepEqual(run(launch, ["a"]), ["a"], "有放行这份程序、加载着的 AppArmor 配置：开着沙箱");
      assert.deepEqual(run(link, ["a"]), ["a"], "经符号链接打开也按真实路径认");
    }));

  test("Linux deb：自己读 ar（GNU 长文件名、BSD #1/、符号表），几种压缩的 data.tar；坏包、越界路径不解", () =>
    fixture(({ dir }) => {
      const input = path.join(dir, "in");
      fs.mkdirSync(input);
      fs.writeFileSync(path.join(input, "hello"), "hello");
      const tar = execFileSync("tar", ["-cf", "-", "-C", input, "."]);
      const variants = [["", tar], [".gz", zlib.gzipSync(tar)]];
      for (const [ext, cmd] of [[".xz", "xz"], [".zst", "zstd"]]) {
        try {
          variants.push([ext, execFileSync(cmd, ["-q", "-c"], { input: tar })]);
        } catch (error) {
          if (error.code !== "ENOENT") throw error; // 没装这个压缩工具：不测这种
        }
      }
      for (const [ext, data] of variants) {
        for (const format of ["simple", "bsd", "gnu"]) {
          const staging = fs.mkdtempSync(path.join(dir, "x-"));
          const file = deb(path.join(staging, "t.deb"), data, `data.tar${ext}`, format);
          assert.equal(linux.debData(fs.readFileSync(file)).name, `data.tar${ext}`);
          assert.equal(fs.readFileSync(path.join(linux.unpackDeb(fs.readFileSync(file), staging), "hello"), "utf8"), "hello", `${ext} ${format}`);
        }
      }
      for (const bytes of [Buffer.from("not deb"), Buffer.from("!<arch>\nshort"), Buffer.from("!<arch>\n")]) assert.throws(() => linux.debData(bytes), /deb/);
      // 带 .. 的不解；绝对路径的要么不解，要么（GNU tar 列出来时已经去掉开头的 /）解在 deb/ 里面，都不会写到外面
      for (const name of ["../evil", "/t3x-abs-evil"]) {
        const staging = fs.mkdtempSync(path.join(dir, "u-"));
        const file = deb(path.join(staging, "t.deb"), rawTar(name, Buffer.from("x")));
        let threw = null;
        try {
          linux.unpackDeb(fs.readFileSync(file), staging);
        } catch (error) {
          threw = error;
        }
        assert(!fs.existsSync(path.join(staging, "evil")) && !fs.existsSync("/t3x-abs-evil"), name);
        if (name.startsWith("..")) assert.match(String(threw?.message), /路径不对/);
      }
    }));

  for (const kind of ["directory", "deb", "AppImage"]) {
    test(`Linux 安装、状态、卸载（${kind}）：复制、打补丁、去掉 chrome-sandbox，写启动脚本、图标、应用菜单入口；卸载留着数据`, () =>
      fixture(({ dir, p, opts, out }) => {
        const official = app(path.join(dir, "official"));
        let source = official;
        if (kind === "deb") {
          const root = path.join(dir, "deb-root");
          app(path.join(root, "opt", "T3 Code (Beta)"));
          source = trust(opts, deb(path.join(dir, "T3-Code-0.1.13-amd64.deb"), execFileSync("tar", ["-cf", "-", "-C", root, "."])));
        }
        if (kind === "AppImage") source = trust(opts, appImage(path.join(dir, "T3-Code-x86_64.AppImage"), official));
        for (const isolated of [false, true]) {
          linux.install(source, isolated, opts);
          const a = path.join(p.installDir, "app");
          assert(fs.statSync(path.join(a, "t3code")).isFile() && fs.readlinkSync(path.join(a, "AppRun")) === "t3code");
          assert(!fs.existsSync(path.join(a, "chrome-sandbox")), "不是 root 的 SUID 程序：留着 Chromium 会报错退出");
          assert.equal(fs.statSync(path.join(p.installDir, "launch.sh")).mode & 0o777, 0o755);
          assert.equal(fs.readFileSync(path.join(p.installDir, "t3code-extensions.png"), "utf8"), "icon-png", "图标取自 asar");
          assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.installDir, "t3-extensions.json"), "utf8")), { id: "local.t3-extensions.app", t3Version: T3_VERSION, isolated });
          const main = readAsar(path.join(a, "resources", "app.asar")).read(MAIN_KEY).toString();
          assert(main.includes(`"T3CODE_DESKTOP_LAUNCHER_PATH":${JSON.stringify(path.join(p.installDir, "launch.sh"))}`));
          assert.equal(main.includes("T3CODE_HOME"), isolated);
          assert.equal(fs.readFileSync(p.desktopFile, "utf8"), linux.desktopEntry(p));
          assert.match(out.join("\n"), /已安装，未运行/);
          linux.install(source, isolated, opts); // 已经装了：只报状态
          assert.throws(() => linux.install(source, !isolated, opts), /已装的是/);
          fs.rmSync(p.desktopFile);
          linux.install(source, isolated, opts);
          assert(fs.existsSync(p.desktopFile), "应用菜单入口没了：补上");
          fs.mkdirSync(p.profileDir, { recursive: true });
          fs.writeFileSync(path.join(p.profileDir, "keep"), "data");
          linux.uninstall(opts);
          assert(!fs.existsSync(p.installDir) && !fs.existsSync(p.desktopFile));
          assert(fs.existsSync(path.join(p.profileDir, "keep")));
        }
        assert(fs.existsSync(path.join(official, "chrome-sandbox")), "官方目录不动");
        assert.deepEqual(fs.readdirSync(p.dataHome).filter((n) => n.startsWith(".t3-extensions-")), [], "中转目录删掉了");
      }));
  }

  test("Linux 来源、状态：不是官方 T3_VERSION、不是本机架构、包的摘要不对（不解、不运行）、不认的文件、别的应用占着位置、补丁不全时报错", () =>
    fixture(({ dir, p, opts }) => {
      assert.throws(() => linux.install(path.join(dir, "missing"), false, opts), /找不到官方 T3 Code/);
      fs.writeFileSync(path.join(dir, "x.zip"), "");
      assert.throws(() => linux.install(path.join(dir, "x.zip"), false, opts), /要官方的 \.deb、\.AppImage/);
      assert.throws(() => linux.install(app(path.join(dir, "other"), { name: "t3code", version: "0.0.1" }), false, opts), /需要官方 T3 Code/);
      assert.throws(() => linux.install(app(path.join(dir, "fake"), { name: "other", version: T3_VERSION }), false, opts), /需要官方 T3 Code/);
      const notExe = new RegExp(`不是 ${process.arch} 的可执行程序`);
      assert.throws(() => linux.install(app(path.join(dir, "arch"), undefined, otherArch), false, opts), notExe);
      const short = app(path.join(dir, "short"));
      fs.writeFileSync(path.join(short, "t3code"), elf(process.arch).subarray(0, 19)); // e_machine 只剩低字节：不能靠补零凑上
      assert.throws(() => linux.install(short, false, opts), notExe);
      const noexec = app(path.join(dir, "noexec"));
      fs.chmodSync(path.join(noexec, "t3code"), 0o644);
      assert.throws(() => linux.install(noexec, false, opts), notExe);
      const ran = path.join(dir, "ran");
      fs.writeFileSync(path.join(dir, "evil.AppImage"), `#!/bin/sh\ntouch ${shq(ran)}\n`, { mode: 0o755 });
      assert.throws(() => linux.install(path.join(dir, "evil.AppImage"), false, opts), /不是官方 T3 Code .* 的安装包/);
      assert(!fs.existsSync(ran), "摘要不对的 AppImage 不运行");
      const root = path.join(dir, "deb-root");
      app(path.join(root, "opt", "T3 Code (Beta)"));
      assert.throws(() => linux.install(deb(path.join(dir, "x.deb"), execFileSync("tar", ["-cf", "-", "-C", root, "."])), false, opts), /不是官方 T3 Code .* 的安装包/);
      assert(!fs.existsSync(p.installDir));
      linux.install(app(path.join(dir, "official")), false, opts);
      const mark = path.join(p.installDir, "t3-extensions.json");
      const saved = fs.readFileSync(mark);
      fs.writeFileSync(mark, JSON.stringify({ id: "other" }));
      assert.throws(() => linux.status(opts), /其他应用/);
      assert.throws(() => linux.install(path.join(dir, "official"), false, opts), /其他应用/);
      assert.throws(() => linux.uninstall(opts), /无法确认/);
      fs.writeFileSync(mark, JSON.stringify({ id: "local.t3-extensions.app", t3Version: "0.0.1", isolated: false }));
      assert.throws(() => linux.status(opts), /0\.0\.1 的版本/);
      fs.writeFileSync(mark, saved);
      fakeAsar(path.join(p.installDir, "app", "resources", "app.asar"), { "package.json": "{}", [MAIN_KEY]: MAIN });
      assert.throws(() => linux.status(opts), /补丁不完整/);
    }));

  test("Linux 来源是符号链接：复制真实的目录；复制出来的 resources、app.asar、t3code 还是链接（会改到原来的）时不装，同名的输出链接写不穿", () =>
    fixture(({ dir, p, opts }) => {
      const official = app(path.join(dir, "official"));
      const asar = path.join(official, "resources", "app.asar");
      const before = fs.readFileSync(asar);
      fs.symlinkSync(official, path.join(dir, "link"));
      linux.install(path.join(dir, "link"), false, opts);
      assert(!fs.lstatSync(path.join(p.installDir, "app")).isSymbolicLink() && fs.readFileSync(asar).equals(before), "官方的 asar 不动");
      linux.uninstall(opts);
      for (const name of ["resources", "t3code"]) {
        const tricky = path.join(dir, `tricky-${name}`);
        fs.cpSync(official, tricky, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(path.join(tricky, name), { recursive: true });
        fs.symlinkSync(path.join(official, name), path.join(tricky, name));
        assert.throws(() => linux.install(tricky, false, opts), /是符号链接/);
        assert(fs.readFileSync(asar).equals(before) && !fs.existsSync(p.installDir), name);
      }
      // 打补丁的输出不写在复制来的目录里：那里同名的链接不会被写穿
      const victim = path.join(dir, "victim");
      fs.writeFileSync(victim, "keep");
      const planted = path.join(dir, "planted");
      fs.cpSync(official, planted, { recursive: true, verbatimSymlinks: true });
      fs.symlinkSync(victim, path.join(planted, "resources", "app.asar.patched"));
      linux.install(planted, false, opts);
      assert.equal(fs.readFileSync(victim, "utf8"), "keep");
    }));

  test("Linux 位置：数据、缓存目录在安装目录里（按真实路径；卸载、更新会删掉）、安装位置本身是链接时不做", () =>
    fixture(({ dir, p, opts }) => {
      fs.mkdirSync(p.dataHome, { recursive: true });
      const alias = path.join(dir, "alias");
      fs.symlinkSync(p.dataHome, alias);
      for (const bad of [{ profileDir: path.join(p.installDir, "profile") }, { cacheDir: p.installDir }, { profileDir: path.join(alias, "t3code-extensions", "profile") }]) {
        assert.throws(() => linux.status({ ...opts, paths: { ...p, ...bad } }), /在安装目录 .* 里/, JSON.stringify(bad));
      }
      linux.status({ ...opts, paths: { ...p, cacheDir: `${p.installDir}-cache` } }); // 名字前缀一样不算
      fs.symlinkSync(path.join(dir, "elsewhere"), p.installDir);
      assert.throws(() => linux.status(opts), /安装位置是符号链接/);
    }));

  test("Linux 卸载：T3 登记的 t3code:// 链接指向这份安装时删掉（不然打不开），指向官方版的不动", () =>
    fixture(({ dir, p, opts }) => {
      const official = app(path.join(dir, "official"));
      const handler = path.join(p.dataHome, "applications", "com.t3tools.T3Code.desktop");
      const launch = path.join(p.installDir, "launch.sh");
      // T3 写的样子：简单路径不加引号；带空格等的加引号转义（和 desktopEntry 的规则一样）
      const quoted = linux.desktopEntry(p).match(/^Exec=.*$/m)[0];
      for (const [exec, removed] of [[`Exec=${launch} %U`, true], [quoted, true], ["Exec=/opt/T3\\s Code\\s(Beta)/t3code %U", false]]) {
        linux.install(official, false, opts);
        fs.writeFileSync(handler, `[Desktop Entry]\nType=Application\n${exec}\nMimeType=x-scheme-handler/t3code;\n`);
        linux.uninstall(opts);
        assert.equal(!fs.existsSync(handler), removed, exec);
      }
    }));

  test("Linux 进程：读 /proc 找跑着这份安装程序的（按真实路径；不算自己，程序文件换掉了也算），开着时不卸载", () =>
    fixture(({ dir, p, opts }) => {
      assert.deepEqual(linux.runningPids(p), [], "没装");
      linux.install(app(path.join(dir, "official")), false, opts);
      const exe = realExe(p); // /proc 里是真实路径
      for (const [pid, target] of [[process.pid, exe], [999990, exe], [999991, `${exe} (deleted)`], [999992, "/opt/T3 Code (Beta)/t3code"]]) {
        fs.mkdirSync(path.join(p.proc, String(pid)));
        fs.symlinkSync(target, path.join(p.proc, String(pid), "exe"));
      }
      fs.mkdirSync(path.join(p.proc, "999993")); // 读不到程序路径（别的用户的进程）
      fs.mkdirSync(path.join(p.proc, "self"));
      assert.deepEqual(linux.runningPids(p).sort(), [999990, 999991]);
      fs.symlinkSync(p.dataHome, path.join(dir, "alias"));
      assert.deepEqual(linux.runningPids({ ...p, installDir: path.join(dir, "alias", "t3code-extensions") }).sort(), [999990, 999991], "经符号链接的位置");
      assert.throws(() => linux.uninstall(opts), /请先退出/);
    }));

  test("Linux 沙箱：系统限制用户命名空间时用 sudo 加 AppArmor 配置（已经有了、加载着不再要），加不上照常装好并提示；卸载先删掉自己的，删不掉不卸", () =>
    fixture(({ dir, p, opts, calls, state, out, loaded }) => {
      const official = app(path.join(dir, "official"));
      linux.install(official, false, opts);
      assert.deepEqual(calls, [], "系统不限制：不用 sudo");
      linux.uninstall(opts);

      fs.writeFileSync(p.usernsSysctl, "1\n");
      linux.install(official, false, opts);
      assert.deepEqual(calls.map((c) => c.split(" ")[0]), ["install", "apparmor_parser"]);
      assert.equal(calls[1], `apparmor_parser -r ${p.apparmorFile}`);
      const profile = fs.readFileSync(p.apparmorFile, "utf8");
      assert.equal(profile, linux.apparmorProfile("t3code-extensions-4242", realExe(p)));
      assert.match(profile, new RegExp(`^profile t3code-extensions-4242 "${realExe(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" flags=\\(unconfined\\) \\{\\n  userns,\\n\\}$`, "m"));
      calls.length = 0;
      linux.install(official, false, opts);
      assert.deepEqual(calls, [], "已经是这份配置：不再要 sudo");

      // 卸不下：应用、配置都留着（程序还占着放行的路径），可以重试
      state.fail = "apparmor_parser -R";
      assert.throws(() => linux.uninstall(opts), /没能删掉 AppArmor 配置.*没有卸载/);
      assert.deepEqual(calls, [`apparmor_parser -R ${p.apparmorFile}`]);
      assert(fs.existsSync(p.installDir) && fs.existsSync(p.apparmorFile) && fs.existsSync(loaded));
      state.fail = null;
      calls.length = 0;
      linux.uninstall(opts);
      assert.deepEqual(calls, [`apparmor_parser -R ${p.apparmorFile}`, `rm -f ${p.apparmorFile}`]);
      assert(!fs.existsSync(p.apparmorFile) && !fs.existsSync(p.installDir));

      // 配置文件在、内核里没加载（比如被手动卸下）：status 提示，再 install 重新加载；卸载时不用卸下，直接删文件
      linux.install(official, false, opts);
      fs.rmSync(loaded, { recursive: true });
      out.length = 0;
      linux.status(opts);
      if (spawnSync("unshare", ["-Ur", "true"], { stdio: "ignore" }).status !== 0) assert.match(out.join("\n"), /沙箱没开/);
      calls.length = 0;
      linux.install(official, false, opts);
      assert.deepEqual(calls.map((c) => c.split(" ")[0]), ["install", "apparmor_parser"]);
      fs.rmSync(loaded, { recursive: true });
      calls.length = 0;
      linux.uninstall(opts);
      assert.deepEqual(calls, [`rm -f ${p.apparmorFile}`]);

      // 路径上有别人能改的目录：不放行（别人能把程序换到这个路径上）。组可写的只认只有自己的私有组（getent 查）
      const bin = path.join(dir, "bin");
      fs.mkdirSync(bin);
      const me = os.userInfo().username;
      const gid = process.getgid();
      const savedPath = process.env.PATH;
      process.env.PATH = `${bin}:${savedPath}`;
      try {
        for (const [mode, group, ok] of [[0o777, `${me}:x:${gid}:`, false], [0o775, `${me}:x:${gid}:`, true], [0o775, `${me}:x:${gid}:${me}`, true], [0o775, `${me}:x:${gid}:bob`, false], [0o775, `staff:x:${gid}:`, false]]) {
          fs.writeFileSync(path.join(bin, "getent"), `#!/bin/sh\necho ${shq(group)}\n`, { mode: 0o755 });
          fs.chmodSync(p.dataHome, mode);
          calls.length = 0;
          out.length = 0;
          linux.install(official, false, opts);
          assert.equal(calls.length > 0, ok, `${mode.toString(8)} ${group}`);
          if (!ok) assert.match(out.join("\n"), /不只是你和 root 能改/); // 报的是往上找到的第一个（umask 0002 时是 app）
          linux.uninstall(opts);
        }
      } finally {
        process.env.PATH = savedPath;
        fs.chmodSync(p.dataHome, 0o755);
      }

      // 加载失败：删掉文件（启动脚本只看文件在不在），照常装好，提示
      calls.length = 0;
      state.fail = "apparmor_parser -r";
      linux.install(official, false, opts);
      assert.deepEqual(calls.map((c) => c.split(" ")[0]), ["install", "apparmor_parser", "rm"]);
      assert(!fs.existsSync(p.apparmorFile) && fs.existsSync(p.installDir));
      assert.match(out.join("\n"), /没能加上 AppArmor 配置（假 sudo 失败/);
      // 没给 sudo 密码：照常装好；再 install 一次重试
      state.fail = "install";
      linux.install(official, false, opts);
      assert(!fs.existsSync(p.apparmorFile));
      state.fail = null;
      linux.install(official, false, opts);
      assert(fs.existsSync(p.apparmorFile));

      // 别的安装（路径不一样）的配置：卸载时不动
      fs.writeFileSync(p.apparmorFile, 'profile x "/elsewhere/app/t3code" {}\n');
      calls.length = 0;
      linux.uninstall(opts);
      assert.deepEqual(calls, []);
      assert(fs.existsSync(p.apparmorFile));
      assert.equal(linux.apparmorProfile("x", "/home/a/[x]/app/t3code"), null, "AppArmor 的通配符不能原样写进去");
    }));

  // 更新：rollback 换上新版失败（放回旧版）；rescue 连旧版都放不回去；busy app 没退出；bad-package 下的包不对；wrong-source /opt 里的版本不对
  for (const mode of ["directory", "AppImage", "rollback", "rescue", "busy", "bad-package", "wrong-source"]) {
    test(`Linux 自动更新（更新器）：${mode}`, () =>
      fixture(async ({ dir, p, opts }) => {
        const official = app(path.join(dir, "official"));
        linux.install(official, true, opts);
        fs.writeFileSync(path.join(p.installDir, "old-only"), "old");
        const w = work(p);
        const cached = path.join(p.cacheDir, updateMain.officialFile(T3_VERSION, process.arch, "linux"));
        fs.writeFileSync(cached, "cached");
        if (mode === "AppImage") trust(opts, appImage(path.join(w, "official.AppImage"), official));
        const ran = path.join(dir, "ran");
        if (mode === "bad-package") fs.writeFileSync(path.join(w, "official.AppImage"), `#!/bin/sh\ntouch ${shq(ran)}\n`, { mode: 0o755 });
        if (mode === "busy") {
          fs.mkdirSync(path.join(p.proc, "999990"));
          fs.symlinkSync(realExe(p), path.join(p.proc, "999990", "exe"));
        }
        const source = mode === "wrong-source" ? app(path.join(dir, "old"), { name: "t3code", version: "0.0.1" }) : official;
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          if ((mode === "rollback" || mode === "rescue") && to === p.installDir && (mode === "rescue" || from.endsWith("next"))) throw new Error("模拟换不上");
          return rename(from, to);
        };
        const reopened = [];
        let result;
        try {
          result = await linux.update(w, { ...opts, source, exitTimeout: 0, sourceDir: path.join(w, "source"), open: async () => reopened.push(1) });
        } finally {
          fs.renameSync = rename;
        }
        const ok = ["directory", "AppImage"].includes(mode);
        assert.equal(result.ok, ok, result.error);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.cacheDir, "update-result.json"), "utf8")), result);
        assert(!fs.existsSync(w), "下载目录删掉");
        const left = fs.readdirSync(p.dataHome).filter((n) => n.startsWith(".t3-extensions-"));
        if (mode === "rescue") {
          assert.match(result.error, /原来的应用在 .*previous/);
          assert.equal(left.length, 1, "旧版只剩中转目录里这一份：留着");
          assert(fs.existsSync(path.join(p.dataHome, left[0], "previous", "old-only")));
          assert.deepEqual(reopened, [], "没有 app 可开");
          return;
        }
        assert.deepEqual(left, [], "中转目录删掉");
        assert.equal(fs.existsSync(path.join(p.installDir, "old-only")), !ok, ok ? "换成了新做的" : "没做成：原来的不动");
        assert.deepEqual(reopened, mode === "busy" ? [] : [1], "app 还开着就不再开");
        assert.equal(fs.existsSync(cached), mode !== "bad-package", "包不对：缓存里的一起删掉，下次重新下");
        if (mode === "busy") assert.match(result.error, /没有退出/);
        if (mode === "wrong-source") assert.match(result.error, /需要官方 T3 Code/);
        if (mode === "bad-package") assert(/不是官方 T3 Code/.test(result.error) && !fs.existsSync(ran), "摘要不对：不运行");
        fs.rmSync(path.join(p.proc, "999990"), { recursive: true, force: true });
        linux.status(opts);
      }));
  }

  test("Linux 自动更新（更新器）：只认缓存目录里主进程建的 work-*，链接、别处的目录、脚本不在它 source/ 里的都不碰；重新打开时去掉 Electron 变量", () =>
    fixture(async ({ dir, p, opts }) => {
      linux.install(app(path.join(dir, "official")), false, opts);
      const w = work(p);
      await assert.rejects(linux.update(w, opts), /不是自动更新的下载目录/, "本脚本不在它的 source/ 里");
      const link = path.join(p.cacheDir, "work-link");
      fs.symlinkSync(w, link);
      await assert.rejects(linux.update(link, { ...opts, sourceDir: path.join(w, "source") }), /不是自动更新的下载目录/);
      const elsewhere = fs.mkdtempSync(path.join(dir, "work-"));
      fs.mkdirSync(path.join(elsewhere, "source"));
      await assert.rejects(linux.update(elsewhere, { ...opts, sourceDir: path.join(elsewhere, "source") }), /不是自动更新的下载目录/);
      assert(fs.existsSync(w) && fs.existsSync(elsewhere) && !fs.existsSync(path.join(w, "ready")), "什么都没动");

      const output = path.join(dir, "reopened");
      fs.writeFileSync(path.join(p.installDir, "launch.sh"), `#!/bin/sh\nprintf '%s' "\${ELECTRON_RUN_AS_NODE-unset}:\${ELECTRON_NO_ASAR-unset}:$KEEP" > ${shq(output)}\n`, { mode: 0o755 });
      await linux.reopen(p, { PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1", KEEP: "yes" });
      for (const end = Date.now() + 3000; !fs.existsSync(output) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
      assert.equal(fs.readFileSync(output, "utf8"), "unset:unset:yes");
    }));

  test("Linux 自动更新（主进程）：读 /opt 里官方版的版本（自己解 asar 头）", () =>
    fixture(({ dir }) => {
      const root = app(path.join(dir, "opt"));
      assert.equal(updateMain.officialVersionAsar(root, "t3code"), T3_VERSION);
      assert.equal(updateMain.officialVersionAsar(path.join(dir, "missing"), "t3code"), null, "没装");
      fs.writeFileSync(path.join(root, "resources", "app.asar"), Buffer.alloc(16, 255));
      assert.equal(updateMain.officialVersionAsar(root, "t3code"), null, "读不了当没装");
    }));
};
