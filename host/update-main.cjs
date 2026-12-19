/* T3X_UPDATE_MAIN_V1 */
// 追加到 T3 Electron 主进程（main.cjs）末尾，接在 server-main.cjs、update-diff.cjs 后面：宿主自己的更新，走 T3 自己的更新入口。
// Extensions 关掉了 T3 的自动更新（T3CODE_DISABLE_AUTO_UPDATE），这里接管 T3 的更新通道（desktop:update-*），把宿主的新版报成
// T3 的“本机 app 更新”：侧栏的更新按钮、设置里“版本”那一行照常用（查新版、下载和进度、确认后重启安装），界面全是 T3 自己的。
// 下载都在主进程里做（Electron 的 net 走系统代理）：本项目这个 tag 的源码包；官方版不是新版针对的 T3 版本时，再要官方安装包
// （缓存里有就不下；手上有旧版的包时差量下载，见 update-diff.cjs；按官方更新清单的 sha512 核对过的留一份）。确认安装后用 Electron 当 Node
// 跑新版的 install.cjs update（脱离本进程），然后退出 app；更新器等 app 完全退出后重装、重新打开，结果写到 update-result.json，
// 下次启动时窗口里的宿主读出来提示（见 self-update.js）。
// Windows：官方包是安装程序，要换官方版时先跑新版的 install.cjs official 静默装上（在更新器起来之前）；更新器用官方版的 exe 跑，
// 因为要换掉的安装目录里的 exe 开着时目录挪不走（见 lib/install-win.cjs）。
// Linux：官方包用 AppImage（官方更新清单里只有它；没有分块索引，不差量），更新器从它做新版，/opt 里的官方版不动（见 lib/linux.cjs）。
const t3xUpdateMain = (() => {
  const fs = require("node:fs");
  const path = require("node:path");
  const os = require("node:os");
  const { execFile, execFileSync, spawn } = require("node:child_process");
  const { promisify } = require("node:util");
  const { Readable } = require("node:stream");
  const { pipeline } = require("node:stream/promises");
  const D = typeof t3xUpdateDiff === "object" ? t3xUpdateDiff : require("./update-diff.cjs");

  // 查新版不用 GitHub API（不登录时每个出口 IP 每小时 60 次，共用代理时常被别人用光）：仓库页、releases/latest 的跳转和 git refs
  // 由 github-main.cjs 读（deps.resolveLatest），package.json 和源码包从 raw / codeload 拿。仓库页给的仓库 ID 要对得上：
  // 仓库或账号改名、旧名字被别人占用时也不会下到别人的代码
  const REPO_ID = 1471226568;
  const REPO = { owner: "ZiHao256", repo: "t3code-extensions" }; // 找仓库页的起点，改了名 GitHub 会跳到新名字
  const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/; // 和 github-main.cjs 一致
  const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
  const OFFICIAL_APP = "/Applications/T3 Code (Beta).app"; // 和 install.cjs 的 DEFAULT_SOURCE 一致
  const OFFICIAL_EXE = "T3 Code (Beta).exe"; // Windows，和 lib/install-win.cjs 一致
  const OFFICIAL_LINUX = "/opt/T3 Code (Beta)"; // 官方 deb 装的位置，和 lib/linux.cjs 的 DEFAULT_SOURCE 一致
  const OFFICIAL_RELEASES = "https://github.com/pingdotgg/t3code/releases/download";
  const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar"; // bsdtar：默认拒绝绝对路径和 ..
  const TAG_RE = /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/;
  const SHA_RE = /^[0-9a-f]{40}$/;
  const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
  const STALE_MS = 60 * 60 * 1000;
  const PREVIOUS_APP = "T3 Code Extensions.app"; // install.cjs update 换包时把旧版挪到下载目录里的名字
  const MAX = { source: 32 << 20, official: 1 << 30, meta: 4 << 20, blockmap: 64 << 20 }; // blockmap：解压后
  // T3 0.1.17 的更新通道（和 0.1.15、0.1.16 一样）（preload 里 desktopBridge 的 getUpdateState / checkForUpdate / downloadUpdate / installUpdate / setUpdateChannel / onUpdateState）
  const CH = {
    state: "desktop:update-state",
    get: "desktop:update-get-state",
    check: "desktop:update-check",
    download: "desktop:update-download",
    install: "desktop:update-install",
    channel: "desktop:update-set-channel",
  };
  // 和 lib/install-win.cjs 的 CACHE_DIR、lib/linux.cjs 的 paths().cacheDir 一致
  const cacheDir = (home, platform = process.platform) => {
    if (platform === "win32") return path.join(home, "AppData", "Local", "t3code-extensions");
    if (platform !== "linux") return path.join(home, "Library", "Caches", "t3code-extensions");
    const xdg = process.env.XDG_CACHE_HOME?.trim();
    return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".cache"), "t3code-extensions");
  };
  // 官方包（缓存里的名字，带版本）：macOS 是 zip（解开就是 app），Windows 只有安装程序（只支持 x64），Linux 是 AppImage
  const linuxArch = (arch) => (arch === "arm64" ? "arm64" : "x86_64");
  const officialFile = (version, arch, platform = process.platform) =>
    platform === "win32" ? `T3-Code-${version}-x64.exe` : platform === "linux" ? `T3-Code-${version}-${linuxArch(arch)}.AppImage` : `T3-Code-${version}-${arch === "arm64" ? "arm64" : "x64"}.zip`;
  // 官方 Release 里的文件名：Linux 的 AppImage 不带版本
  const officialAsset = (version, arch, platform) => (platform === "linux" ? `T3-Code-${linuxArch(arch)}.AppImage` : officialFile(version, arch, platform));
  const manifestName = (arch, platform) => ({ win32: "latest.yml", linux: arch === "arm64" ? "latest-linux-arm64.yml" : "latest-linux.yml" })[platform] ?? "latest-mac.yml";
  // 官方 T3 自己的更新器（electron-updater）留下的包，差量下载时也能当旧包
  const officialUpdaterCache = (home, platform) => (platform === "win32" ? path.join(home, "AppData", "Local", "t3code-updater", "installer.exe") : path.join(home, "Library", "Caches", "t3code-updater", "update.zip"));
  const fail = (msg) => {
    throw new Error(`t3x: ${msg}`);
  };
  const errorText = (error) => String(error?.message ?? error).replace(/^t3x: /, "");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const newer = (a, b) => {
    const parse = (v) => (VERSION_RE.test(v ?? "") ? v.split(".").map(Number) : null);
    const [x, y] = [parse(a), parse(b)];
    const i = x && y ? x.findIndex((n, k) => n !== y[k]) : -1;
    return i >= 0 && x[i] > y[i];
  };

  /** 下载到文件；超过上限、没下完都报错。onProgress(已下载, 总大小或 0)。返回总大小（服务器没给时 0）。 */
  async function download(fetch, url, file, max, onProgress) {
    const res = await fetch(url);
    if (!res.ok) fail(`下载失败（HTTP ${res.status}）：${url}`);
    const total = Number(res.headers.get("content-length")) || 0;
    if (total > max) fail(`${url} 超过 ${max >> 20} MB`);
    let got = 0;
    onProgress(0, total);
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (src) {
        for await (const chunk of src) {
          got += chunk.length;
          if (got > max) fail(`${url} 超过 ${max >> 20} MB`);
          onProgress(got, total);
          yield chunk;
        }
      },
      fs.createWriteStream(file, { mode: 0o600 }),
    );
    if (total && got !== total) fail(`没有下载完整：${url}`);
    return total;
  }

  /** 官方版的版本号；没装或那里放的不是官方 T3（Bundle ID 不对）返回 null，这时要下官方包。 */
  function officialVersion(app = OFFICIAL_APP) {
    const read = (key) => execFileSync("plutil", ["-extract", key, "raw", "-o", "-", path.join(app, "Contents", "Info.plist")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    try {
      return read("CFBundleIdentifier") === "com.t3tools.t3code" ? read("CFBundleShortVersionString") : null;
    } catch {
      return null;
    }
  }

  /**
   * Windows、Linux 官方版的版本号：读 dir 里 app.asar 的 package.json；没装（没有 exe）、读不了返回 null。
   * 自己解 asar 头（original-fs，读完就关）：主进程的 fs 打开过的 asar 会一直开着，官方安装程序就换不掉那个文件了。
   */
  function officialVersionAsar(dir, exe = OFFICIAL_EXE) {
    const ofs = process.versions.electron ? require("original-fs") : fs;
    let fd;
    try {
      if (!fs.existsSync(path.join(dir, exe))) return null;
      fd = ofs.openSync(path.join(dir, "resources", "app.asar"), "r");
      const size = ofs.fstatSync(fd).size;
      // 先核对长度再分配：文件坏了也不会按头里写的长度要一大块内存
      const read = (len, pos) => {
        if (!Number.isSafeInteger(len) || !Number.isSafeInteger(pos) || len < 0 || pos < 0 || pos + len > size) throw new Error("bad asar");
        const buf = Buffer.alloc(len);
        if (ofs.readSync(fd, buf, 0, len, pos) !== len) throw new Error("short");
        return buf;
      };
      const head = read(16, 0);
      const headerSize = head.readUInt32LE(4);
      const jsonSize = head.readUInt32LE(12);
      if (head.readUInt32LE(0) !== 4 || jsonSize > 64 << 20 || headerSize < 8 + jsonSize) return null; // 和 lib/asar.cjs 的格式一致
      const entry = JSON.parse(read(jsonSize, 16).toString("utf8")).files["package.json"];
      if (!(entry?.size <= MAX.meta)) return null;
      return JSON.parse(read(entry.size, 8 + headerSize + Number(entry.offset)).toString("utf8")).version ?? null;
    } catch {
      return null;
    } finally {
      if (fd !== undefined) ofs.closeSync(fd);
    }
  }

  /** 这次要不要下官方安装包：官方版不是这个版本、缓存里也没有时要下。 */
  const needsOfficial = (t3Version, { home, arch, official, platform }) => official !== t3Version && !fs.existsSync(path.join(cacheDir(home, platform), officialFile(t3Version, arch, platform)));

  /** 下载到内存，边读边数，超过 max 就停。 */
  async function fetchBytes(fetch, url, max) {
    const res = await fetch(url);
    if (!res.ok) fail(`下载失败（HTTP ${res.status}）：${url}`);
    const chunks = [];
    let got = 0;
    for await (const chunk of Readable.fromWeb(res.body)) {
      got += chunk.length;
      if (got > max) fail(`${url} 超过 ${max >> 20} MB`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** 能当差量旧包的：缓存里别的版本的官方包；官方 T3 自己的更新器留下的包（按官方版的版本算，不是那一版时大小核对不上）。没有返回 null。 */
  function oldPackage({ home, platform, arch, official, version, root }) {
    const re = new RegExp(`^${officialFile("V", arch, platform).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("V", "(\\d{1,4}\\.\\d{1,4}\\.\\d{1,4})")}$`);
    for (const name of fs.readdirSync(root)) {
      const m = re.exec(name);
      if (m && m[1] !== version) return { file: path.join(root, name), version: m[1] };
    }
    const theirs = officialUpdaterCache(home, platform);
    return official && official !== version && fs.existsSync(theirs) ? { file: theirs, version: official } : null;
  }

  /**
   * 官方包放到 file，都按官方更新清单（latest*.yml）的 sha512 核对：缓存里那份对得上就直接用；否则有旧包时先差量下载，
   * 下不成、拼出来核对不上再下整包，还不对就删掉报错。核对过的留在缓存里（只留一个版本）：以后针对同一个 T3 版本的更新直接用，
   * 官方版没换成也不用再下；下一个 T3 版本拿它做差量。progress(已下载, 要下载)。
   */
  async function fetchOfficial({ fetch, home, platform, arch, official, version, root, file, progress }) {
    const name = officialFile(version, arch, platform);
    const asset = officialAsset(version, arch, platform);
    const cached = path.join(root, name);
    const dir = `${OFFICIAL_RELEASES}/v${version}`;
    const expected = D.manifestEntry((await fetchBytes(fetch, `${dir}/${manifestName(arch, platform)}`, MAX.meta)).toString("utf8"), asset);
    if (expected.size > MAX.official) fail(`${asset} 超过 ${MAX.official >> 20} MB`);
    if (fs.existsSync(cached)) {
      if ((await D.sha512(cached)) === expected.sha512) return fs.linkSync(cached, file);
      fs.rmSync(cached, { force: true }); // 坏了，或者不是这一版
    }
    await getOfficial({ fetch, home, platform, arch, official, version, root, file, progress, asset, dir, expected });
    // 先放新的再清旧的；留不下来也不影响这次安装
    try {
      fs.linkSync(file, cached);
      const ext = path.extname(cached);
      for (const n of fs.readdirSync(root)) if (n.startsWith("T3-Code-") && n.endsWith(ext) && n !== name) fs.rmSync(path.join(root, n), { force: true });
    } catch (error) {
      console.error("t3x: 没能把官方安装包留在缓存里", error);
    }
  }

  async function getOfficial({ fetch, home, platform, arch, official, version, root, file, progress, asset, dir, expected }) {
    // shortcut: 官方的 Linux 包到 0.1.16 为止没有 .blockmap，不试差量；0.1.17 的 AppImage 开始有了，旧包是 0.1.17 起的版本时（下一个 T3 版本）再去掉这个判断
    const old = platform === "linux" ? null : oldPackage({ home, platform, arch, official, version, root });
    if (old) {
      try {
        const oldMap = D.readBlockmap(await fetchBytes(fetch, `${OFFICIAL_RELEASES}/v${old.version}/${officialAsset(old.version, arch, platform)}.blockmap`, MAX.meta), MAX.blockmap);
        const newMap = D.readBlockmap(await fetchBytes(fetch, `${dir}/${asset}.blockmap`, MAX.meta), MAX.blockmap);
        if (oldMap.total !== fs.statSync(old.file).size || newMap.total !== expected.size) fail("分块索引和包的大小对不上");
        await D.assemble({ fetch, url: `${dir}/${asset}`, file, base: old.file, ops: D.plan(oldMap, newMap), onProgress: progress });
        if ((await D.sha512(file)) === expected.sha512) return;
        fail("拼出来的包校验不对");
      } catch (error) {
        console.error(`t3x: 官方包没能差量下载（${errorText(error)}），改下整包`);
      }
    }
    await download(fetch, `${dir}/${asset}`, file, MAX.official, progress);
    if ((await D.sha512(file)) !== expected.sha512) {
      fs.rmSync(file, { force: true });
      fail(`下载的 ${asset} 校验不对`);
    }
  }

  /**
   * 下载并解开这一版，返回下载目录和更新器的命令行参数。release：{ tag: "vX.Y.Z", sha: tag 指向的提交, owner, repo }（查新版时读的就是这个提交的 package.json）。
   * 没准备好时删掉这次的下载目录。
   * deps：fetch、home、arch、official（官方版的版本号）、progress({ step, got, total })、platform（默认本机）。
   */
  async function prepare(release, { fetch, home, arch, official, progress, platform = process.platform }) {
    const { tag, sha, owner, repo } = release ?? {};
    if (typeof tag !== "string" || !TAG_RE.test(tag)) fail(`版本号无效：${String(tag).slice(0, 40)}`);
    if (typeof sha !== "string" || !SHA_RE.test(sha)) fail("提交号无效");
    if (typeof owner !== "string" || !OWNER_RE.test(owner) || typeof repo !== "string" || !NAME_RE.test(repo)) fail("仓库名无效");
    // Windows 的官方包是安装程序，只能拿来把官方版升上去：官方版得在（更新器也用它的 exe 跑）
    if (platform === "win32" && !official) fail("找不到官方 T3 Code，没法自动更新");
    const root = cacheDir(home, platform);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    // 上次没走完的下载目录：一小时以上没动的才清，免得删到还在跑的更新器手里的；
    // 里面有旧版 app 的是回滚失败时留下的唯一一份（install.cjs update 会报出路径），永远不清
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      if (!name.startsWith("work-") || fs.existsSync(path.join(dir, PREVIOUS_APP))) continue;
      if (Date.now() - fs.statSync(dir).mtimeMs > STALE_MS) fs.rmSync(dir, { recursive: true, force: true });
    }
    const work = fs.mkdtempSync(path.join(root, "work-"));
    try {
      return await fill(work, { tag, sha, owner, repo }, { fetch, home, arch, official, progress, platform, root });
    } catch (error) {
      fs.rmSync(work, { recursive: true, force: true });
      throw error;
    }
  }

  async function fill(work, { tag, sha, owner, repo }, { fetch, home, arch, official, progress, platform, root }) {
    const tgz = path.join(work, "source.tar.gz");
    await download(fetch, `https://codeload.github.com/${owner}/${repo}/tar.gz/${sha}`, tgz, MAX.source, (got, total) => progress({ step: "source", got, total }));
    const src = path.join(work, "source");
    fs.mkdirSync(src);
    await promisify(execFile)(TAR, ["-xzf", tgz, "-C", src, "--strip-components=1"]); // 异步，不卡主进程
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(src, "package.json"), "utf8"));
    } catch {
      fail(`${tag} 里没有可读的 package.json`);
    }
    // 更新器起来以后 app 就退出了：脚本不对就在这里停下，用户还在 app 里
    if (pkg?.version !== tag.slice(1) || !VERSION_RE.test(pkg?.t3Version ?? "") || !fs.existsSync(path.join(src, "install.cjs"))) fail(`${tag} 不是能自动更新的版本`);
    if (official !== pkg.t3Version) {
      const v = pkg.t3Version;
      // Windows 的官方包是安装程序，只能拿来把官方版升上去：官方版比要的还新时用不上
      if (platform === "win32" && official && newer(official, v)) fail(`官方 T3 Code 已经是 ${official}，比这一版针对的 ${v} 新，暂时没法自动更新`);
      const file = path.join(work, `official.${{ win32: "exe", linux: "AppImage" }[platform] ?? "zip"}`);
      await fetchOfficial({ fetch, home, platform, arch, official, version: v, root, file, progress: (got, total) => progress({ step: "official", version: v, got, total }) });
    }
    return { work, args: [path.join(src, "install.cjs"), "update", work] };
  }

  /**
   * 最新 Release 比 current 新时返回 { tag, sha, owner, repo, version, t3Version }（固定到 tag 指向的提交，那个提交的 package.json
   * 要写着版本和 t3Version），否则 null。resolveLatest() 是 github-main.cjs 的 resolve：{ repoId, owner, repo, ref: 最新 Release 的标签, sha }；
   * repoPage(owner, repo) 是它的 page：{ repoId, owner, repo }。
   */
  async function latestRelease({ fetch, resolveLatest, repoPage }, current) {
    const moved = () => fail("GitHub 上的仓库对不上（可能改了名，旧名字被别人用了）");
    const r = await resolveLatest();
    if (r?.repoId !== REPO_ID) moved();
    const tag = r.ref ?? "";
    const version = tag.replace(/^v/, "");
    if (!TAG_RE.test(tag) || !newer(version, current)) return null;
    if (!SHA_RE.test(r.sha ?? "")) fail("GitHub 没有返回有效的提交");
    // 标签和提交号是按名字读的：读完再看一次仓库页，名字这期间没换主人，提交才算这个仓库的（之后按提交号下载，内容就定了）
    const again = await repoPage(r.owner, r.repo);
    if (again.repoId !== REPO_ID || again.owner !== r.owner || again.repo !== r.repo) moved();
    let pkg;
    try {
      pkg = JSON.parse((await fetchBytes(fetch, `https://raw.githubusercontent.com/${r.owner}/${r.repo}/${r.sha}/package.json`, MAX.meta)).toString("utf8"));
    } catch (error) {
      fail(/^t3x: 下载失败/.test(error.message) ? errorText(error) : `${tag} 不是能自动更新的版本`);
    }
    if (pkg?.version !== version || !VERSION_RE.test(pkg?.t3Version ?? "")) fail(`${tag} 不是能自动更新的版本`);
    return { tag, sha: r.sha, owner: r.owner, repo: r.repo, version, t3Version: pkg.t3Version };
  }

  /** 起更新器（install.cjs update），等它写出 ready（参数校验完、自己的代码加载完）再退出 app：它起不来时用户还在 app 里。 */
  async function launch({ work, args }, deps) {
    const logFile = path.join(cacheDir(deps.home, deps.platform), "update.log");
    fs.rmSync(path.join(work, "ready"), { force: true }); // 重试时上一次的更新器留下的报到不算
    const log = fs.openSync(logFile, "w");
    let child;
    try {
      // ELECTRON_RUN_AS_NODE：用 app 自带的 Electron 当 Node（T3 自己的子进程也这样起），不依赖装没装 Node。
      // ELECTRON_NO_ASAR：不然 fs 会把 app.asar 当目录读，更新器要把它当普通文件读写
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1" };
      // cwd：不然继承 app 的（开始菜单快捷方式设成了安装目录），Windows 上进程的当前目录挪不走
      child = deps.spawn(deps.execPath, args, { cwd: path.dirname(work), detached: true, stdio: ["ignore", log, log], env, windowsHide: true });
    } finally {
      fs.closeSync(log);
    }
    let exited = null;
    let spawnError = null;
    child.once("exit", (code, signal) => (exited = code ?? signal));
    child.once("error", (error) => (spawnError = error));
    // 报到以后它只剩等 app 退出这一件事，不会自己退出：报到前后退出了都算没起来
    const alive = () => {
      if (spawnError) fail(`更新器没有起来：${spawnError.message}`);
      if (exited !== null) fail(`更新器没有起来（${exited}），详见 ${logFile}`);
    };
    for (const end = Date.now() + (deps.readyTimeout ?? 20_000); (alive(), !fs.existsSync(path.join(work, "ready"))); await sleep(100)) {
      if (Date.now() > end) {
        child.kill();
        fail(`更新器没有响应，详见 ${logFile}`);
      }
    }
    await sleep(300); // 写完 ready 马上出错退出的，exit 事件这时也到了
    alive();
    child.unref();
    deps.quit();
  }

  /**
   * Windows：下了官方安装程序时，用本 app 的 exe 跑新版的 install.cjs official（核对签名、静默装上官方版），等它装完。
   * 要在更新器起来之前做：更新器用的是官方版的 exe，官方安装程序会结束同名的进程、换掉它的文件。没装成时报错，用户还在 app 里。
   */
  async function installOfficial({ work, args }, deps) {
    if (!fs.existsSync(path.join(work, "official.exe"))) return;
    const logFile = path.join(cacheDir(deps.home, deps.platform), "update.log");
    const log = fs.openSync(logFile, "w");
    let child;
    try {
      child = deps.spawn(deps.selfExec, [args[0], "official", work], { cwd: path.dirname(work), stdio: ["ignore", log, log], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1" }, windowsHide: true });
    } finally {
      fs.closeSync(log);
    }
    const code = await new Promise((resolve) => {
      child.once("exit", (c, signal) => resolve(c ?? signal));
      child.once("error", (error) => resolve(error.message));
    });
    if (code === 0) return;
    const why = fs.readFileSync(logFile, "utf8").split(/\r?\n/).findLast((line) => line.startsWith("错误："));
    fail(why ? why.replace(/^错误：\s*/, "") : `官方 T3 Code 没有装上（${code}），详见 ${logFile}`);
  }

  /**
   * T3 的更新状态（DesktopUpdateState）和几个动作。deps() 每次现取：fetch、home、arch、platform、official、execPath（跑更新器的 exe）、
   * selfExec（本 app 的 exe，Windows 装官方版用）、spawn、quit、readyTimeout?；emit(state) 推给窗口。
   * 多带的 t3x.official 是这次要下的官方 T3 版本（不用下时 null），扩展页标题旁显示。
   */
  function createUpdater({ version, runtime, deps, emit }) {
    let state = {
      ...{ enabled: true, status: "idle", channel: "latest", currentVersion: version, ...runtime },
      ...{ availableVersion: null, downloadedVersion: null, releaseNotes: [], omittedReleaseCount: 0, downloadPercent: null },
      ...{ checkedAt: null, message: null, errorContext: null, canRetry: false, t3x: { official: null } },
    };
    let release = null; // 查到的新版
    let prepared = null; // 下好的 { work, args }
    let installing = false;
    const set = (patch) => {
      state = { ...state, ...patch };
      emit(state);
      return state;
    };
    const busy = () => state.status === "checking" || state.status === "downloading" || state.status === "downloaded";

    // 返回 T3 的 DesktopUpdateCheckResult；查不到时状态不变，原因放在返回的 message 里（T3 用 toast 显示）
    async function check() {
      if (busy()) return { checked: true, state }; // 正在查、在下或已下好：不再查，也不算失败
      const before = state;
      set({ status: "checking", message: null, errorContext: null });
      try {
        const d = deps();
        release = await latestRelease(d, version);
        const checkedAt = new Date().toISOString();
        if (!release) return { checked: true, state: set({ status: "up-to-date", availableVersion: null, checkedAt, canRetry: false, t3x: { official: null } }) };
        const official = needsOfficial(release.t3Version, d) ? release.t3Version : null;
        return { checked: true, state: set({ status: "available", availableVersion: release.version, checkedAt, canRetry: true, t3x: { official } }) };
      } catch (error) {
        set(before);
        return { checked: false, state: { ...state, message: errorText(error) } };
      }
    }

    // 和 T3 一样下完才返回（多机一起更新时 T3 要等本机下好再安装），进度推状态；失败时返回的 message 由 T3 用 toast 显示
    async function startDownload() {
      if (state.status !== "available" || !release) return { accepted: false, completed: false, state };
      const r = release;
      const d = deps();
      const withOfficial = needsOfficial(r.t3Version, d);
      set({ status: "downloading", downloadPercent: 0, message: null, errorContext: null, t3x: { official: withOfficial ? r.t3Version : null } });
      // 源码包不到 1 MB，官方包两百多 MB：要下官方包时源码包只占前 2%
      const progress = ({ step, got, total }) => {
        const part = total ? got / total : 0;
        const percent = Math.floor(step === "official" ? 2 + 98 * part : (withOfficial ? 2 : 100) * part);
        if (percent !== state.downloadPercent) set({ downloadPercent: percent });
      };
      try {
        prepared = await prepare(r, { ...d, progress });
        return { accepted: true, completed: true, state: set({ status: "downloaded", downloadedVersion: r.version, downloadPercent: 100 }) };
      } catch (error) {
        set({ status: "available", downloadPercent: null, errorContext: "download", message: errorText(error) });
        return { accepted: true, completed: false, state };
      }
    }

    // expected：T3 只装确认时看到的那一版。成功时 app 马上退出；失败时返回的 message 由 T3 用 toast 显示
    async function install(expected) {
      if (state.status !== "downloaded" || !prepared || installing || (expected !== undefined && expected !== state.downloadedVersion)) return { accepted: false, completed: false, state };
      installing = true;
      try {
        const d = deps();
        if (d.platform === "win32") {
          try {
            await installOfficial(prepared, d);
          } catch (error) {
            // 官方安装程序可能有问题（签名不对时已从缓存删掉）：重新下载、核对后再装；这次的下载目录不再用（子进程已经退出）
            fs.rmSync(prepared.work, { recursive: true, force: true });
            prepared = null;
            set({ status: "available", downloadedVersion: null, downloadPercent: null });
            throw error;
          }
        }
        await launch(prepared, d);
        return { accepted: true, completed: false, state: set({ message: null, errorContext: null }) };
      } catch (error) {
        set({ errorContext: "install", message: null });
        return { accepted: true, completed: false, state: { ...state, message: errorText(error) } };
      } finally {
        installing = false;
      }
    }

    // 宿主只有正式版，查新版不看通道；通道照记下来给设置页显示（T3 自己的处理已经存好，设置页接着切远程机器）
    const setChannel = (payload) => (payload?.channel === "latest" || payload?.channel === "nightly" ? set({ channel: payload.channel }) : state);

    return { state: () => state, check, download: startDownload, install, setChannel };
  }

  /** 上次更新的结果（更新器写的），读一次就删；没有返回 null。 */
  function takeResult(home) {
    const file = path.join(cacheDir(home, process.platform), "update-result.json");
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    fs.rmSync(file, { force: true });
    try {
      return JSON.parse(text);
    } catch {
      return { ok: false, error: "更新结果文件损坏" };
    }
  }

  /** Windows 官方版在哪：安装时记在安装标记里（lib/install-win.cjs），旧的标记没有时是官方安装程序的默认位置。 */
  function officialDirWin() {
    try {
      const mark = JSON.parse(fs.readFileSync(path.join(path.dirname(process.execPath), "t3-extensions.json"), "utf8"));
      if (typeof mark?.source === "string" && path.isAbsolute(mark.source)) return mark.source;
    } catch {} // 没有标记（0.9.0 装的）或读不了：官方安装程序的默认位置
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "Programs", "t3code");
  }

  function install(electron, guard, version) {
    const home = os.homedir();
    // 宿主按本进程的架构下官方包，不会顺带换成 Apple Silicon 版：不报 Rosetta，免得 T3 提示“更新后换成原生版”
    const arch = process.arch === "arm64" || process.arch === "x64" ? process.arch : "other";
    const runtime = { hostArch: arch, appArch: arch, runningUnderArm64Translation: false };
    const win = process.platform === "win32";
    const deps = () => ({
      fetch: (url, init) => electron.net.fetch(url, init),
      resolveLatest: () => t3xGithubMain.resolve(electron.net, REPO.owner, REPO.repo, null),
      repoPage: (owner, repo) => t3xGithubMain.page(electron.net, owner, repo),
      home,
      arch: process.arch,
      platform: process.platform,
      official: win ? officialVersionAsar(officialDirWin()) : process.platform === "linux" ? officialVersionAsar(OFFICIAL_LINUX, "t3code") : officialVersion(),
      execPath: win ? path.join(officialDirWin(), OFFICIAL_EXE) : process.execPath,
      selfExec: process.execPath,
      spawn,
      quit: () => electron.app.quit(),
    });
    const send = (wc, s) => wc.send(CH.state, s);
    const updater = createUpdater({ version, runtime, deps, emit: (s) => electron.BrowserWindow.getAllWindows().forEach((w) => w.isDestroyed() || send(w.webContents, s)) });
    const ours = {
      [CH.get]: () => updater.state(),
      [CH.check]: () => updater.check(),
      [CH.download]: () => updater.download(),
      [CH.install]: (expected) => updater.install(expected),
      [CH.channel]: (payload) => updater.setChannel(payload),
    };
    // T3 注册这几个通道时（先 removeHandler 再 handle）换成这里的，但 T3 自己的处理先跑一遍：沿用它只认主窗口的校验和参数校验
    // （不通过时报错，到不了这里）。它的更新关着，查、下载、安装都直接拒绝，没有副作用；切换通道照旧存下来、受管理员策略限制。
    // T3 注册之前先用宿主的主窗口校验顶着
    const handle = electron.ipcMain.handle.bind(electron.ipcMain);
    const afterT3 = (theirs, mine) => async (event, ...args) => {
      await theirs(event, ...args);
      return mine(...args);
    };
    electron.ipcMain.handle = (channel, fn) => handle(channel, Object.hasOwn(ours, channel) ? afterT3(fn, ours[channel]) : fn);
    for (const [channel, fn] of Object.entries(ours)) {
      electron.ipcMain.removeHandler(channel);
      handle(channel, guard(fn));
    }
    // T3 自己（关着的）更新服务启动时也推一次状态（disabled）：这个通道上发的一律换成这里的
    electron.app.on("web-contents-created", (_event, wc) => {
      const original = wc.send.bind(wc);
      wc.send = (channel, ...args) => (channel === CH.state ? original(channel, updater.state()) : original(channel, ...args));
    });
    electron.app.whenReady().then(() => setTimeout(() => void updater.check(), 10_000));
    electron.ipcMain.handle("t3x:update:result", guard(() => takeResult(home)));
  }

  return { cacheDir, officialFile, officialVersionAsar, prepare, createUpdater, takeResult, install };
})();
if (process.versions.electron && process.type === "browser") t3xUpdateMain.install(require("electron"), t3xServerMain.guard, t3xHostVersion);
// @node-only
module.exports = t3xUpdateMain;
