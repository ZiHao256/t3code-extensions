"use strict";
// Linux（x64、arm64）：把官方 T3 Code 复制一份到 $XDG_DATA_HOME/t3code-extensions（默认 ~/.local/share），打上扩展宿主补丁，建应用菜单入口。
// 来源默认是官方 deb 装在 /opt 的目录，也可以是官方 .deb、.AppImage 或解开的目录；官方版和 /opt 都不动。
// Linux 版 Electron 不校验 asar，官方包也没有能在本机核对的签名：.deb、.AppImage 解开、运行之前按 lib/patch.cjs 固定的 sha256 核对，
// 程序要是本机架构的，asar 里要改的文件再核对 T3_VERSION 的原始哈希（patchArchive）。
// 沙箱：Ubuntu 23.10 起普通程序不能建用户命名空间（Chromium 沙箱要用），官方 deb 给 /opt 里的程序装了一份放行的 AppArmor 配置；
// 复制出来的这份不在那个路径上，install 用 sudo 给它加一份同样的（uninstall 删掉）。没加上时启动脚本只能带 --no-sandbox 启动，install、status 会提示。
// 自动更新（host/update-main.cjs 起，用本 app 的程序当 Node 跑）：update 等 app 退出后照 install 做一份新的，和安装目录对调。
const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readAsar, findOne, sha256 } = require("./asar.cjs");
const { T3_VERSION, PROFILE_NAME, LINUX_PACKAGES, userDataPatch } = require("./patch.cjs");
const { APP_NAME, BUNDLE_ID, ISOLATED_PORT, patchArchive, patchesFor } = require("../install.cjs");

if (process.versions.electron) process.noAsar = true; // 用 app 的程序当 Node 跑时（ELECTRON_RUN_AS_NODE），别把 asar 当目录

const DEFAULT_SOURCE = "/opt/T3 Code (Beta)"; // 官方 deb 装的位置
const EXE = "t3code";
const ASAR = path.join("resources", "app.asar");
const ICON = "t3code-extensions.png";
const MARK_FILE = "t3-extensions.json";
const MAIN_MARKER = "/* T3X_LINUX_MAIN_V1 */";
const ELF_MACHINE = { x64: 62, arm64: 183 }; // ELF 头里的 e_machine：x86-64、AArch64
const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

/** 各个位置，按 XDG（空的、不是绝对路径的当没设）。测试里换成临时目录。 */
function paths({ home = os.homedir(), env = process.env, uid = process.getuid() } = {}) {
  const xdg = (name, fallback) => {
    const v = env[name]?.trim();
    return v && path.isAbsolute(v) ? v : path.join(home, fallback);
  };
  const dataHome = xdg("XDG_DATA_HOME", ".local/share");
  return {
    dataHome,
    installDir: path.join(dataHome, "t3code-extensions"),
    desktopFile: path.join(dataHome, "applications", "t3code-extensions.desktop"),
    profileDir: path.join(xdg("XDG_CONFIG_HOME", ".config"), PROFILE_NAME), // 和 userDataPatch 一致：Electron 的 appData 在 Linux 上是 XDG_CONFIG_HOME
    cacheDir: path.join(xdg("XDG_CACHE_HOME", ".cache"), "t3code-extensions"), // 和 host/update-main.cjs 的 cacheDir 一致
    apparmorFile: `/etc/apparmor.d/t3code-extensions-${uid}`, // 每个用户一份：装的路径不一样
    usernsSysctl: "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
    apparmorLoaded: "/sys/kernel/security/apparmor/policy/profiles", // 内核里加载着的配置（名字.序号），普通用户也能列
    proc: "/proc",
  };
}
/** 真实路径；还不存在的部分照原样接在最近的、存在的上级后面。 */
function resolveReal(f) {
  try {
    return fs.realpathSync(f);
  } catch (error) {
    if (error.code !== "ENOENT" || f === path.dirname(f)) throw error;
    return path.join(resolveReal(path.dirname(f)), path.basename(f));
  }
}
/** 数据、缓存不能在安装目录里（按真实路径比）：卸载、更新会整个删掉、换掉安装目录。安装目录本身是链接时，删、换的只是链接。 */
function checkLayout(p) {
  assert(!fs.lstatSync(p.installDir, { throwIfNoEntry: false })?.isSymbolicLink(), `安装位置是符号链接，不能这样用：${p.installDir}`);
  const installDir = resolveReal(p.installDir);
  for (const dir of [p.profileDir, p.cacheDir]) {
    const rel = path.relative(installDir, resolveReal(dir));
    assert(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel), `${dir} 在安装目录 ${p.installDir} 里，卸载、更新时会被删掉：换一个 XDG_CONFIG_HOME、XDG_CACHE_HOME`);
  }
  return p;
}
const getPaths = (opts) => checkLayout(opts.paths ?? paths());
/** 这份安装的程序的真实路径：/proc 里的进程、AppArmor 都按真实路径认。 */
const realExe = (p) => path.join(fs.realpathSync(p.installDir), "app", EXE);
const sudo = (args) => execFileSync("sudo", args, { stdio: "inherit" }); // 要密码时在终端里问

/** macOS 写在 Info.plist 的 LSEnvironment 里的，这里在主进程最开头设上：从应用菜单、链接、T3 自己重启等哪条路打开都生效。 */
const mainPatch = (isolated, p) => ({
  id: "linux-main",
  label: "Linux 启动设置",
  targetRegex: userDataPatch.targetRegex,
  originalHash: userDataPatch.originalHash,
  marker: MAIN_MARKER,
  module: "commonjs",
  apply: (text) => {
    const vars = {
      ...(isolated ? { T3CODE_HOME: path.join(p.profileDir, "t3-home"), T3CODE_PORT: ISOLATED_PORT } : {}),
      T3CODE_DISABLE_AUTO_UPDATE: "1", // 自动更新会装成官方版
      // T3 每次启动把 t3code:// 链接登记给自己（~/.local/share/applications/com.t3tools.T3Code.desktop），程序用这个：链接打开时也走启动脚本的沙箱判断
      T3CODE_DESKTOP_LAUNCHER_PATH: path.join(p.installDir, "launch.sh"),
    };
    return [MAIN_MARKER, `Object.assign(process.env, ${JSON.stringify(vars)});`, text].join("\n");
  },
});
const patchesLinux = (isolated, p) => [...patchesFor(isolated), mainPatch(isolated, p)];

/**
 * 启动脚本：Chromium 沙箱要用用户命名空间。系统不让用时，要有放行这份程序（真实路径，和 apparmorProfile 写的一样）、而且内核里加载着的 AppArmor 配置，
 * 不然只能关掉沙箱（不然直接报错退出）。和 sandboxOn 的判断一样。
 */
const launcher = (p) =>
  [
    "#!/bin/sh",
    "# T3 Code Extensions 的启动脚本（node install.cjs install 写的）",
    'dir=$(dirname -- "$(readlink -f -- "$0")")',
    "if ! unshare -Ur true 2>/dev/null; then",
    `  grep -qsF -- "\\"$dir/app/${EXE}\\"" ${shellQuote(p.apparmorFile)} && ls -d -- ${shellQuote(path.join(p.apparmorLoaded, path.basename(p.apparmorFile)))}.* >/dev/null 2>&1 || set -- --no-sandbox "$@"`,
    "fi",
    `exec "$dir/app/${EXE}" "$@"`,
    "",
  ].join("\n");

/** 应用菜单入口。Exec 的参数在双引号里：先按引号规则转义 " ` $ \，整行再按字符串规则转义 \；% 是字段码，写成 %%（和 T3 自己写的链接入口一样）。 */
function desktopEntry(p) {
  assert(!/[\r\n]/.test(p.installDir), "安装路径里不能有换行");
  const exec = path.join(p.installDir, "launch.sh").replace(/[\\"`$]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%");
  const icon = path.join(p.installDir, ICON).replaceAll("\\", "\\\\");
  // StartupWMClass：T3 把窗口登记成 com.t3tools.T3Code（app.setDesktopName）
  return ["[Desktop Entry]", "Type=Application", `Name=${APP_NAME}`, `Exec="${exec}" %U`, `Icon=${icon}`, "Terminal=false", "StartupWMClass=com.t3tools.T3Code", "Categories=Development;", ""].join("\n");
}

/** 放行 exe（真实路径）建用户命名空间的 AppArmor 配置，和官方 deb 给 /opt 里的 T3 Code 装的一样；路径带 AppArmor 不认的字符时 null。 */
function apparmorProfile(name, exe) {
  if (/["\\\r\n*?[\]{}^]/.test(exe)) return null; // 引号、通配符：原样写进配置会变成别的意思
  return [
    "# Added by T3 Code Extensions (node install.cjs install), removed by node install.cjs uninstall.",
    "# Same as the profile the official T3 Code deb installs for /opt: lets this copy use user namespaces for the Chromium sandbox.",
    "abi <abi/4.0>,",
    "include <tunables/global>",
    "",
    `profile ${name} "${exe}" flags=(unconfined) {`,
    "  userns,",
    "}",
    "",
  ].join("\n");
}

/** 系统是不是不让普通程序建用户命名空间（Ubuntu 23.10 起默认如此）。 */
const usernsRestricted = (p) => {
  try {
    return fs.readFileSync(p.usernsSysctl, "utf8").trim() === "1";
  } catch {
    return false;
  }
};
const profileCovers = (p, exe) => {
  try {
    return fs.readFileSync(p.apparmorFile, "utf8").includes(`"${exe}"`);
  } catch {
    return false;
  }
};
const profileLoaded = (p) => {
  try {
    return fs.readdirSync(p.apparmorLoaded).some((n) => n.startsWith(`${path.basename(p.apparmorFile)}.`));
  } catch {
    return false;
  }
};
/** 启动脚本会不会开着沙箱启动（和 launcher 的判断一样）。 */
const sandboxOn = (p) => (profileCovers(p, realExe(p)) && profileLoaded(p)) || spawnSync("unshare", ["-Ur", "true"], { stdio: "ignore" }).status === 0;

/**
 * 自己的主组是不是只有自己（Ubuntu 默认每人一个同名的私有组）：是的话组可写的等于只有自己能写。查不了（没有 getent 等）时当不是。
 * shortcut: 不查别的用户是不是把这个组当主组（/etc/passwd 的第四列），私有组照约定不会这样；要更严再查。
 */
function privateGroup() {
  try {
    const [name, , , members] = execFileSync("getent", ["group", String(process.getgid())], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(":");
    const me = os.userInfo().username;
    return name === me && members.split(",").every((m) => m === "" || m === me);
  } catch {
    return false;
  }
}

/**
 * 路径上第一个别人也能改的（文件或目录），没有时 null：放行是按路径给的，别人能把自己的程序换到这个路径上就拿到了。
 * 只能是自己或 root 的；别人可写的（其他人可写，组可写而组不是只有自己的私有组）只认 root 的粘滞目录（/tmp 这种）。
 */
function unsafeAncestor(file) {
  let mine;
  for (let f = file; ; f = path.dirname(f)) {
    const st = fs.lstatSync(f);
    const sticky = st.isDirectory() && st.uid === 0 && Boolean(st.mode & 0o1000); // 谁都能在里面建，但别人的删不了、改不了名
    const writable = st.mode & 0o002 || (st.mode & 0o020 && !(st.gid === process.getgid() && (mine ??= privateGroup())));
    if (!(st.uid === process.getuid() || st.uid === 0) || (writable && !sticky)) return f;
    if (f === path.dirname(f)) return null;
  }
}

/** 需要时用 sudo 加上 AppArmor 配置；已经是这份、也加载着就不动。加不上只提示，照常装好（启动时关掉沙箱）。 */
function addSandbox(p, run = sudo) {
  if (!usernsRestricted(p)) return;
  const exe = realExe(p);
  const unsafe = unsafeAncestor(exe);
  if (unsafe) return console.error(`${unsafe} 不只是你和 root 能改（别人能把程序换到放行的路径上），没有放行沙箱，应用会关掉沙箱启动`);
  const text = apparmorProfile(path.basename(p.apparmorFile), exe);
  if (text === null) return console.error(`安装路径里有 AppArmor 不认的字符，没法放行沙箱，应用会关掉沙箱启动：${exe}`);
  try {
    if (fs.readFileSync(p.apparmorFile, "utf8") === text && profileLoaded(p)) return;
  } catch {}
  console.log("这个系统不让普通程序建用户命名空间（Chromium 沙箱要用）：用 sudo 加一份只放行这份安装的 AppArmor 配置，和官方 deb 给 /opt 里的 T3 Code 装的一样…");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-apparmor-"));
  try {
    const tmp = path.join(dir, "profile");
    fs.writeFileSync(tmp, text);
    run(["install", "-m", "0644", tmp, p.apparmorFile]);
    try {
      run(["apparmor_parser", "-r", p.apparmorFile]);
    } catch (error) {
      run(["rm", "-f", p.apparmorFile]); // 启动脚本只看文件：没加载上的不能留
      throw error;
    }
    console.log(`已加上 ${p.apparmorFile}`);
  } catch (error) {
    console.error(`没能加上 AppArmor 配置（${error.message}），应用会关掉沙箱启动；可以再运行一次 node install.cjs install 重试`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 卸载前删掉放行 exe 的 AppArmor 配置（不是它的不动）：先从内核卸下（加载着的话）再删文件。
 * 删不掉时报错，卸载不做：程序还占着那个路径，不然别人能在腾出来的路径上放自己的程序拿到放行。
 */
function removeSandbox(p, exe, run = sudo) {
  if (!profileCovers(p, exe)) return;
  try {
    if (profileLoaded(p)) run(["apparmor_parser", "-R", p.apparmorFile]);
    run(["rm", "-f", p.apparmorFile]);
  } catch (error) {
    throw new Error(`没能删掉 AppArmor 配置 ${p.apparmorFile}（${error.message}），没有卸载：可以再运行一次 node install.cjs uninstall`);
  }
}

/** deb（ar 包，整个读进内存的）里的 data.tar：跳过符号表，认 GNU 的长文件名表和 BSD 的 #1/ 文件名。 */
function debData(bytes) {
  assert.equal(bytes.toString("ascii", 0, 8), "!<arch>\n", "不是 deb 安装包");
  let names = Buffer.alloc(0);
  let data;
  for (let off = 8; off < bytes.length; ) {
    assert(off + 60 <= bytes.length && bytes.toString("ascii", off + 58, off + 60) === "`\n", "deb 安装包的 ar 头坏了");
    let name = bytes.toString("ascii", off, off + 16).trim();
    const sizeText = bytes.toString("ascii", off + 48, off + 58).trim();
    const size = Number(sizeText);
    assert(/^\d+$/.test(sizeText) && off + 60 + size <= bytes.length, "deb 安装包的 ar 长度不对");
    let body = bytes.subarray(off + 60, off + 60 + size);
    off += 60 + size + (size % 2);
    if (name === "//") {
      names = body;
      continue;
    }
    if (name === "/" || name === "/SYM64/") continue;
    if (name.startsWith("#1/")) {
      const n = Number(name.slice(3));
      assert(Number.isSafeInteger(n) && n > 0 && n <= body.length, "deb 安装包里的文件名不对");
      name = body.toString("utf8", 0, n).replace(/\0+$/, "");
      body = body.subarray(n);
    } else if (/^\/\d+$/.test(name)) {
      const n = Number(name.slice(1));
      assert(n < names.length && names.indexOf(10, n) >= n, "deb 安装包里的文件名不对");
      name = names.toString("utf8", n, names.indexOf(10, n)).replace(/\/$/, "");
    } else name = name.replace(/\/$/, "");
    if (/^data\.tar(?:\.(?:xz|gz|zst))?$/.test(name)) {
      assert(!data, "deb 安装包里有多个 data.tar");
      data = { name, bytes: body };
    }
  }
  assert(data, "deb 安装包里没有 data.tar");
  return data;
}

/** 解开 deb（核对过的内容）的 data.tar 到 staging/deb：先看一遍列表，有绝对路径、.. 的不解（GNU tar 会改名后照解）。 */
function unpackDeb(bytes, staging) {
  const data = debData(bytes);
  const tar = path.join(staging, data.name);
  const out = path.join(staging, "deb");
  fs.writeFileSync(tar, data.bytes);
  fs.mkdirSync(out);
  const entries = execFileSync("tar", ["-tf", tar], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] }); // 出错时 tar 的输出跟着异常走
  for (const entry of entries.split("\n").filter(Boolean)) assert(!entry.startsWith("/") && !entry.split("/").includes(".."), `deb 安装包里的路径不对：${entry}`);
  execFileSync("tar", ["-xf", tar, "-C", out], { stdio: "pipe" });
  fs.rmSync(tar);
  return out;
}

/** AppImage 用它自己的 --appimage-extract 解开（不用 FUSE），解到 staging/squashfs-root。核对（check）复制出来的那份再运行它，核对完不会再被换掉。 */
function extractAppImage(file, staging, check) {
  const image = path.join(staging, "official.AppImage");
  fs.copyFileSync(file, image);
  check(fs.readFileSync(image));
  fs.chmodSync(image, 0o700);
  execFileSync(image, ["--appimage-extract"], { cwd: staging, stdio: "ignore" });
  fs.rmSync(image);
  return path.join(staging, "squashfs-root");
}

function verifyOfficial(appRoot) {
  const exe = path.join(appRoot, EXE);
  assert(fs.statSync(exe, { throwIfNoEntry: false })?.isFile(), `找不到 ${EXE}：${appRoot}`);
  const head = Buffer.alloc(20);
  const fd = fs.openSync(exe, "r");
  let got;
  try {
    got = fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  // 64 位、小端的 ELF，e_machine 是本机架构
  const elf = got === head.length && head.toString("latin1", 0, 6) === "\x7fELF\x02\x01" && head.readUInt16LE(18) === ELF_MACHINE[process.arch];
  assert(elf && fs.statSync(exe).mode & 0o100, `${EXE} 不是 ${process.arch} 的可执行程序：${appRoot}`);
  const pkg = JSON.parse(readAsar(path.join(appRoot, ASAR)).read("package.json"));
  assert(pkg.name === "t3code" && pkg.version === T3_VERSION, `需要官方 T3 Code ${T3_VERSION}：${appRoot}`);
}

/**
 * 来源（目录、.deb、.AppImage）→ 解开、核对过的官方程序目录（有 t3code 和 resources/app.asar 的那层，真实路径）。解开的放在 staging 里。
 * 包按 digests（官方 T3_VERSION 本机架构的 sha256）核对过才解开、运行；目录没有可核对的，靠 verifyOfficial 和补丁的原始哈希。
 * shortcut: 包整个读进内存算哈希（两三百 MB），要省内存再改成流式。
 */
function unpackSource(source, staging, digests = LINUX_PACKAGES[process.arch] ?? []) {
  assert(fs.existsSync(source), `找不到官方 T3 Code：${source}`);
  const real = fs.realpathSync(source); // 来源是链接时复制真实的目录：复制一个链接出来，打补丁会改到原来的
  const official = (bytes) => assert(digests.includes(sha256(bytes)), `不是官方 T3 Code ${T3_VERSION} 的安装包（${process.arch} 的 .deb 或 .AppImage）：${source}`);
  let root = real;
  if (fs.statSync(real).isFile()) {
    if (/\.deb$/i.test(source)) {
      const bytes = fs.readFileSync(real);
      official(bytes);
      root = unpackDeb(bytes, staging);
    } else {
      assert(/\.AppImage$/i.test(source), `要官方的 .deb、.AppImage，或者装好的目录（默认 ${DEFAULT_SOURCE}）：${source}`);
      root = extractAppImage(real, staging, official);
    }
  }
  const appRoot = [root, path.join(root, "opt", "T3 Code (Beta)")].find((dir) => fs.existsSync(path.join(dir, ASAR)));
  assert(appRoot, `找不到 resources/app.asar：${source}`);
  verifyOfficial(appRoot);
  return fs.realpathSync(appRoot);
}

/** 正在跑本安装程序的进程（不算自己：自动更新时本脚本就是用它跑的）。程序文件被换掉后 /proc 里会带 (deleted)。 */
function runningPids(p) {
  let exe;
  try {
    exe = realExe(p);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return fs
    .readdirSync(p.proc)
    .filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)
    .filter((pid) => {
      try {
        return fs.readlinkSync(path.join(p.proc, pid, "exe")).replace(/ \(deleted\)$/, "") === exe;
      } catch {
        return false; // 别的用户的进程读不到
      }
    })
    .map(Number);
}
const isRunning = (p) => runningPids(p).length > 0;

function readMark(p) {
  try {
    const mark = JSON.parse(fs.readFileSync(path.join(p.installDir, MARK_FILE), "utf8"));
    return mark?.id === BUNDLE_ID ? mark : null;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** 把解开的官方程序目录复制到 dir（还不存在）、打补丁，写启动脚本、图标和安装标记：做好的就是一份完整的安装，等着挪到位。 */
function build(appRoot, isolated, dir, p, patches = patchesLinux) {
  console.log("复制官方版…");
  fs.mkdirSync(dir);
  const app = path.join(dir, "app");
  fs.cpSync(appRoot, app, { recursive: true, verbatimSymlinks: true });
  // 复制出来的还是链接的话，打补丁、AppArmor 放行就落到链接指向的地方去了
  for (const rel of ["", EXE, "resources", ASAR]) assert(!fs.lstatSync(path.join(app, rel)).isSymbolicLink(), `官方程序里的 ${path.join(appRoot, rel)} 是符号链接，不能这样装`);
  // 复制出来的不是 root 的 SUID 程序：Chromium 找到它会报错退出，不会退回用户命名空间
  fs.rmSync(path.join(app, "chrome-sandbox"), { force: true });
  console.log("打补丁…");
  const target = path.join(app, ASAR);
  const patched = path.join(dir, "app.asar.patched"); // 写在自己新建的目录里：复制来的目录里可能有同名的链接
  patchArchive(target, patches(isolated, p), patched);
  fs.renameSync(patched, target);
  fs.writeFileSync(path.join(dir, "launch.sh"), launcher(p), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, ICON), readAsar(target).read("apps/desktop/prod-resources/icon.png"));
  fs.writeFileSync(path.join(dir, MARK_FILE), JSON.stringify({ id: BUNDLE_ID, t3Version: T3_VERSION, isolated }));
}

/** T3 每次启动把 t3code:// 链接登记在这个文件里，程序写的是启动脚本（主进程补丁设的 T3CODE_DESKTOP_LAUNCHER_PATH）。按 T3 自己的转义规则读出程序；没有、读不了时 null。 */
function urlHandlerTarget(p) {
  let text;
  try {
    text = fs.readFileSync(path.join(p.dataHome, "applications", "com.t3tools.T3Code.desktop"), "utf8");
  } catch {
    return null;
  }
  const exec = /^Exec=(.*) %U$/m.exec(text)?.[1];
  if (exec === undefined) return null;
  const s = exec.replace(/\\([\\nrt])/g, (_, c) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);
  const quoted = /^"(.*)"$/s.exec(s)?.[1];
  return (quoted === undefined ? s : quoted.replace(/\\([\\`$"])/g, (_, c) => c)).replaceAll("%%", "%");
}

function writeDesktop(p) {
  fs.mkdirSync(path.dirname(p.desktopFile), { recursive: true });
  fs.writeFileSync(p.desktopFile, desktopEntry(p));
}

/** opts：paths、patches(isolated, paths)、sudo(args)、digests（认的官方包 sha256），测试里换掉。 */
function status(opts = {}) {
  const p = getPaths(opts);
  if (!fs.existsSync(p.installDir)) return console.log("尚未安装。");
  const mark = readMark(p);
  assert(mark, `安装位置被其他应用占用：${p.installDir}`);
  assert(mark.t3Version === T3_VERSION, `已安装的是基于 T3 Code ${mark.t3Version} 的版本，这一版针对 ${T3_VERSION}：先退出应用，运行 node install.cjs uninstall，再 install`);
  const asar = readAsar(path.join(p.installDir, "app", ASAR));
  for (const x of (opts.patches ?? patchesLinux)(mark.isolated, p)) assert(asar.read(findOne(asar, x.targetRegex, x.label)).toString("utf8").includes(x.marker), `${x.label}的补丁不完整，请卸载后重装`);
  console.log(`${APP_NAME}（T3 Code ${T3_VERSION}）已安装，${isRunning(p) ? "运行中" : "未运行"}。`);
  console.log(`启动：应用菜单里的「${APP_NAME}」，或者运行 ${shellQuote(path.join(p.installDir, "launch.sh"))}`);
  console.log(mark.isolated ? `独立数据：${p.profileDir}（端口 ${ISOLATED_PORT}，可与官方版同时运行）` : "数据：与官方版共用 ~/.t3，两者不能同时运行");
  if (!sandboxOn(p)) console.log("注意：沙箱没开。这个系统不让普通程序建用户命名空间，也没有放行这份安装、内核里加载着的 AppArmor 配置；再运行一次 node install.cjs install 可以用 sudo 加上");
  return mark;
}

function install(source = DEFAULT_SOURCE, isolated = false, opts = {}) {
  const p = getPaths(opts);
  if (fs.existsSync(p.installDir)) {
    const mark = readMark(p);
    assert(mark, `安装位置被其他应用占用：${p.installDir}`);
    const kind = (iso) => (iso ? "独立数据（--isolated）" : "和官方版共用数据");
    assert(mark.isolated === isolated, `已装的是${kind(mark.isolated)}的版本，不是${kind(isolated)}：要换，先退出应用，运行 node install.cjs uninstall，再 install`);
    if (!fs.existsSync(p.desktopFile)) writeDesktop(p); // 上次装到这一步失败了，或者被删了
    addSandbox(p, opts.sudo); // 上次没加上的，再试一次
    return status(opts);
  }
  fs.mkdirSync(p.dataHome, { recursive: true });
  const staging = fs.mkdtempSync(path.join(p.dataHome, ".t3-extensions-")); // 和安装位置同一个文件系统，挪过去只是改名
  try {
    build(unpackSource(path.resolve(source), staging, opts.digests), isolated, path.join(staging, "next"), p, opts.patches);
    fs.renameSync(path.join(staging, "next"), p.installDir);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  writeDesktop(p);
  addSandbox(p, opts.sudo);
  return status(opts);
}

function uninstall(opts = {}) {
  const p = getPaths(opts);
  if (!fs.existsSync(p.installDir)) return status(opts);
  const mark = readMark(p);
  assert(mark, `无法确认是本工具安装的应用：${p.installDir}`);
  assert(!isRunning(p), `请先退出 ${APP_NAME}`);
  removeSandbox(p, realExe(p), opts.sudo);
  fs.rmSync(p.installDir, { recursive: true });
  fs.rmSync(p.desktopFile, { force: true });
  // t3code:// 链接还登记在这份上：删掉，不然链接打不开（官方版下次启动会登记回去）
  if (urlHandlerTarget(p) === path.join(p.installDir, "launch.sh")) fs.rmSync(path.join(p.dataHome, "applications", "com.t3tools.T3Code.desktop"));
  console.log(mark.isolated ? `已卸载。独立数据保留在 ${p.profileDir}` : "已卸载。会话和项目仍在 ~/.t3");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 自动更新的下载目录：只认主进程在缓存目录里直接建的 work-*（不是链接），而且本脚本就在它的 source/ 里。不对就什么都不动。 */
function checkWork(work, p, sourceDir) {
  const real = fs.realpathSync(work);
  assert(
    !fs.lstatSync(work).isSymbolicLink() && /^work-[\w-]+$/.test(path.basename(real)) && path.dirname(real) === fs.realpathSync(p.cacheDir) && fs.realpathSync(sourceDir) === path.join(real, "source"),
    `不是自动更新的下载目录：${work}`,
  );
}

/** 重新打开 app，等它起来或者报错：去掉更新器自己用的 Electron 变量，免得传给 app。 */
function reopen(p, env = process.env) {
  const clean = { ...env };
  delete clean.ELECTRON_RUN_AS_NODE;
  delete clean.ELECTRON_NO_ASAR;
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(p.installDir, "launch.sh"), [], { cwd: os.homedir(), env: clean, detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * 自动更新（主进程用本 app 的程序起，见 host/update-main.cjs）：等 app 完全退出，照 install 做一份新的，和安装目录对调，重新打开。
 * work 是主进程的下载目录：source/ 是这一版的源码（本文件在 source/lib 里）；有 official.AppImage 时从它做（主进程按官方清单、这里按固定的 sha256 核对），
 * 否则从 source（默认 /opt 里的官方版，得是 T3_VERSION）做。结果写到 update-result.json，app 下次启动时提示。
 * 没做成时原来的 app 不动；对调到一半出错、又放不回去时，原来的 app 留在报出的位置。opts 里的 sourceDir 只给测试用。
 */
async function update(work, opts = {}) {
  const p = getPaths(opts);
  const { source = DEFAULT_SOURCE, open = () => reopen(p), exitTimeout = 10 * 60_000, sourceDir = path.join(__dirname, "..") } = opts;
  checkWork(work, p, sourceDir);
  const mark = readMark(p);
  assert(mark, `无法确认是本工具安装的应用：${p.installDir}`);
  // 报到：主进程等到它才退出 app。之后只剩等 app 退出，出什么错都会写结果、重新打开 app
  fs.writeFileSync(path.join(work, "ready"), "");
  const result = { version: require("../package.json").version, t3Version: T3_VERSION };
  let staging = null;
  let keep = false;
  try {
    // T3 退出前要等后台关完，卡住时它自己会强制退出
    for (const end = Date.now() + exitTimeout; isRunning(p); await sleep(500)) assert(Date.now() < end, `${APP_NAME} 没有退出，没有更新`);
    staging = fs.mkdtempSync(path.join(p.dataHome, ".t3-extensions-"));
    const image = path.join(work, "official.AppImage");
    let appRoot;
    try {
      appRoot = unpackSource(fs.existsSync(image) ? image : source, staging, opts.digests);
    } catch (error) {
      // 包不对：连缓存里的那份（主进程留的同一个文件，名字和 host/update-main.cjs 的 officialFile 一致）一起删掉，下次重新下
      if (fs.existsSync(image)) fs.rmSync(path.join(p.cacheDir, `T3-Code-${T3_VERSION}-${process.arch === "arm64" ? "arm64" : "x86_64"}.AppImage`), { force: true });
      throw error;
    }
    const next = path.join(staging, "next");
    const previous = path.join(staging, "previous");
    build(appRoot, mark.isolated, next, p, opts.patches);
    assert(!isRunning(p), `${APP_NAME} 又被打开了，这次没有替换`); // 做新版的这一会儿里
    fs.renameSync(p.installDir, previous);
    try {
      fs.renameSync(next, p.installDir);
    } catch (error) {
      try {
        fs.renameSync(previous, p.installDir);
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
  if (staging && !keep) fs.rmSync(staging, { recursive: true, force: true });
  try {
    fs.mkdirSync(p.cacheDir, { recursive: true });
    fs.writeFileSync(path.join(p.cacheDir, "update-result.json"), JSON.stringify(result));
  } catch (error) {
    console.error("没能写下更新结果：", error.message); // 照样重新打开 app
  }
  // app 还开着（没等到它退出）就不用再开
  if (readMark(p) && !isRunning(p)) {
    try {
      await open();
    } catch (error) {
      console.error("没能重新打开：", error.message);
    }
  }
  fs.rmSync(work, { recursive: true, force: true }); // 本进程的代码已经读进来了，删了不影响
  return result;
}

module.exports = { DEFAULT_SOURCE, paths, mainPatch, launcher, desktopEntry, apparmorProfile, addSandbox, removeSandbox, debData, unpackDeb, unpackSource, runningPids, install, status, uninstall, update, reopen };
