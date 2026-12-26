/* T3X_UPDATE_MAIN_V1 */
// 追加到 T3 Electron 主进程（main.cjs）末尾，接在 server-main.cjs、update-diff.cjs 后面：宿主自己的更新，走 T3 自己的更新入口。
// Extensions 关掉了 T3 的自动更新（T3CODE_DISABLE_AUTO_UPDATE），这里接管 T3 的更新通道（desktop:update-*），把宿主的新版报成
// T3 的“本机 app 更新”：侧栏的更新按钮、设置里“版本”那一行照常用（查新版、下载和进度、确认后重启安装），界面全是 T3 自己的。
// 别的机器在 T3 的“更新 N 台机器”里更新这台时，T3 主进程的远程更新流程也接到这个更新器上（见 remoteUpdates）。
// 下载都在主进程里做（Electron 的 net 走系统代理）：本项目这个 tag 的源码包（Release 附件，下不了时用 GitHub 按提交打的）；官方版不是新版针对的 T3 版本时，再要官方安装包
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
  const zlib = require("node:zlib");
  const D = typeof t3xUpdateDiff === "object" ? t3xUpdateDiff : require("./update-diff.cjs");

  // 查新版不用 GitHub API（不登录时每个出口 IP 每小时 60 次，共用代理时常被别人用光）：仓库页、releases/latest 的跳转和 git refs
  // 由 github-main.cjs 读（deps.resolveLatest），package.json 从 raw 拿，源码包从 Release 附件或 codeload 拿。仓库页给的仓库 ID 要对得上：
  // 仓库或账号改名、旧名字被别人占用时也不会下到别人的代码
  const REPO_ID = 1471226568;
  const REPO = { owner: "ZiHao256", repo: "t3code-extensions" }; // 找仓库页的起点，改了名 GitHub 会跳到新名字
  const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/; // 和 github-main.cjs 一致
  const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
  const MOVED = "GitHub 上的仓库对不上（可能改了名，旧名字被别人用了）";
  const PACKAGE = "t3code-extensions.tar.gz"; // Release 附件：发版时用 git archive 打的源码包（见 docs/development.md），下载次数 GitHub 会记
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
  const TIMEOUT = { meta: 30_000, asset: 30_000, source: 120_000 }; // 毫秒，从请求到收完；附件短一些，它太慢时还有源码包
  // T3 的更新通道（0.1.15 到 0.1.18 都一样）（preload 里 desktopBridge 的 getUpdateState / checkForUpdate / downloadUpdate / installUpdate / setUpdateChannel / onUpdateState）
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

  /** run(signal) 最多跑 ms 毫秒：网络中途卡住时停下报错，不然更新会一直停在“检查中”“下载中”。 */
  async function within(ms, url, run) {
    const signal = AbortSignal.timeout(ms);
    try {
      return await run(signal);
    } catch (error) {
      if (signal.aborted) fail(`${ms / 1000} 秒没下完：${url}`);
      throw error;
    }
  }

  /** 下载到文件；超过上限、没下完都报错。onProgress(已下载, 总大小或 0)。signal 可以中途停下。返回总大小（服务器没给时 0）。 */
  async function download(fetch, url, file, max, onProgress, signal) {
    const res = await fetch(url, { signal });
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
      { signal },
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
  const fetchBytes = (fetch, url, max) =>
    within(TIMEOUT.meta, url, async (signal) => {
      const res = await fetch(url, { signal });
      if (!res.ok) fail(`下载失败（HTTP ${res.status}）：${url}`);
      const chunks = [];
      let got = 0;
      for await (const chunk of Readable.fromWeb(res.body, { signal })) {
        got += chunk.length;
        if (got > max) fail(`${url} 超过 ${max >> 20} MB`);
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    });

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
    // shortcut: Linux 不试差量：官方没有单独的 .blockmap（0.1.18 也是 404），AppImage 的分块索引在包的末尾（latest-linux*.yml 的 blockMapSize）；要省流量时再写从包尾读索引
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
   * deps：fetch、repoPage（同 latestRelease）、home、arch、official（官方版的版本号）、progress({ step, got, total })、platform（默认本机）。
   */
  async function prepare(release, { fetch, repoPage, home, arch, official, progress, platform = process.platform }) {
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
      return await fill(work, { tag, sha, owner, repo }, { fetch, repoPage, home, arch, official, progress, platform, root });
    } catch (error) {
      fs.rmSync(work, { recursive: true, force: true });
      throw error;
    }
  }

  /** 按名字从 GitHub 拿的东西，拿完再看一次仓库页：名字这期间没换主人，才算这个仓库的（改名后旧名字可能被别人占用）。 */
  async function assertRepo(repoPage, { owner, repo }) {
    const now = await repoPage(owner, repo);
    if (now.repoId !== REPO_ID || now.owner !== owner || now.repo !== repo) fail(MOVED);
  }

  /** git archive 写在包头里的提交号（pax 全局头，在最前面 1 KB 里）；不是它打的包返回 null。 */
  function archiveCommit(file) {
    const head = zlib.gunzipSync(fs.readFileSync(file).subarray(0, 4096), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    return /^pax_global_header\0[^]*\d comment=([0-9a-f]{40})\n/.exec(head.toString("latin1", 0, 1024))?.[1] ?? null;
  }

  async function fill(work, { tag, sha, owner, repo }, { fetch, repoPage, home, arch, official, progress, platform, root }) {
    const src = path.join(work, "source");
    // 每次下载各用各的文件名：超时停下的那次可能还有没写完的，写到同一个文件会弄坏后下的
    const get = async (name, url, ms, check) => {
      const tgz = path.join(work, name);
      fs.rmSync(src, { recursive: true, force: true }); // 上一次解了一半的
      await within(ms, url, (signal) => download(fetch, url, tgz, MAX.source, (got, total) => progress({ step: "source", got, total }), signal));
      await check?.(tgz);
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
      return pkg;
    };
    // 先用 Release 附件；没传、下不了、太慢、包不对都不影响更新：改下 GitHub 按提交号打的。
    // 包头里的提交号是打包时写的，只防传错包，防不了有人换附件；能换附件的人也能直接发新版，这里不另外防
    let pkg;
    try {
      pkg = await get(PACKAGE, `https://github.com/${owner}/${repo}/releases/download/${tag}/${PACKAGE}`, TIMEOUT.asset, async (tgz) => {
        if (archiveCommit(tgz) !== sha) fail(`${PACKAGE} 不是 ${tag} 的提交打的`);
        await assertRepo(repoPage, { owner, repo });
      });
    } catch (error) {
      console.error(`t3x: 没用上 Release 附件（${errorText(error)}），改下源码包`);
      pkg = await get("source.tar.gz", `https://codeload.github.com/${owner}/${repo}/tar.gz/${sha}`, TIMEOUT.source);
    }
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
    const r = await resolveLatest();
    if (r?.repoId !== REPO_ID) fail(MOVED);
    const tag = r.ref ?? "";
    const version = tag.replace(/^v/, "");
    if (!TAG_RE.test(tag) || !newer(version, current)) return null;
    if (!SHA_RE.test(r.sha ?? "")) fail("GitHub 没有返回有效的提交");
    await assertRepo(repoPage, r); // 标签和提交号是按名字读的
    const text = (await fetchBytes(fetch, `https://raw.githubusercontent.com/${r.owner}/${r.repo}/${r.sha}/package.json`, MAX.meta)).toString("utf8");
    let pkg;
    try {
      pkg = JSON.parse(text);
    } catch {
      fail(`${tag} 不是能自动更新的版本`);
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
    if (deps.baseDir) writeRestartMarkers(deps.baseDir);
    deps.quit();
  }

  /**
   * 和 T3 自己装更新时一样（0.1.18 的 DesktopUpdates：writeUpdateRestartMarker / writeUpdateInProgressMarker），退出前在 <T3 数据目录>/runtime 留两个标记：
   * desktop-update-restart：后台关闭时当作更新重启（不释放托管的隧道）；desktop-update-in-progress：别的机器经 SSH 连过来时先等桌面版回来
   * （T3 最多等 60 秒），不自己起一个服务器占住数据目录、让重开的桌面版起不来。重开的 T3 起来后自己清掉。写不了不影响更新。
   */
  function writeRestartMarkers(baseDir, now = Date.now()) {
    try {
      const dir = path.join(baseDir, "runtime");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "desktop-update-restart"), "");
      const marker = path.join(dir, "desktop-update-in-progress");
      fs.writeFileSync(`${marker}.tmp`, JSON.stringify({ startedAt: now, expiresAt: now + 60_000 }));
      fs.renameSync(`${marker}.tmp`, marker);
    } catch (error) {
      console.error("t3x: 没能留下更新重启的标记", error);
    }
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
    // 返回 T3 的 DesktopUpdateCheckResult；查不到时状态不变，原因放在返回的 message 里（T3 用 toast 显示）。
    // 正在查、在下、在装：不再查，也不算失败。已下好的不再查，除非 refresh（别的机器要的 T3 版本比下好的新，见 remoteUpdates）：
    // 查到比下好的更新的才丢掉下好的，还是这一版、GitHub 上回退成旧的都照旧
    async function check({ refresh = false } = {}) {
      if (state.status === "checking" || state.status === "downloading" || installing || (state.status === "downloaded" && !refresh)) return { checked: true, state };
      const before = state;
      set({ status: "checking", message: null, errorContext: null });
      try {
        const d = deps();
        const found = await latestRelease(d, version);
        const checkedAt = new Date().toISOString();
        if (prepared && (!found || !newer(found.version, release.version))) return { checked: true, state: set({ ...before, checkedAt }) };
        if (prepared) fs.rmSync(prepared.work, { recursive: true, force: true });
        prepared = null;
        release = found;
        if (!release) return { checked: true, state: set({ status: "up-to-date", availableVersion: null, downloadedVersion: null, checkedAt, canRetry: false, t3x: { official: null } }) };
        const official = needsOfficial(release.t3Version, d) ? release.t3Version : null;
        return { checked: true, state: set({ status: "available", availableVersion: release.version, downloadedVersion: null, downloadPercent: null, checkedAt, canRetry: true, t3x: { official } }) };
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
        // 先停一下：马上失败时（比如 Windows 上找不到官方版）“在下”一闪而过，T3 的远程流程处理排着的变化时还看到 available，会多起下载、把一次失败数成两次
        await sleep(100);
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
        // 更新器接手了（下载目录归它）：app 退出前一直算“在装”，不再查、下，免得重查时删掉这个目录。
        // shortcut: 退出被拦下没退成、更新器自己退了时锁不放（要重开 app 才能再更新）；T3 拦下退出后总会再退，真遇到了再按更新器退出恢复
        return { accepted: true, completed: false, state: set({ message: null, errorContext: null }) };
      } catch (error) {
        installing = false;
        set({ errorContext: "install", message: null });
        return { accepted: true, completed: false, state: { ...state, message: errorText(error) } };
      }
    }

    // 宿主只有正式版，查新版不看通道；通道照记下来给设置页显示（T3 自己的处理已经存好，设置页接着切远程机器）
    const setChannel = (payload) => (payload?.channel === "latest" || payload?.channel === "nightly" ? set({ channel: payload.channel }) : state);

    // release、installing 给别的机器发起的更新用（remoteUpdates）：查到的新版针对哪个 T3 版本、是不是正在装
    return { state: () => state, release: () => release, installing: () => installing, check, download: startDownload, install, setChannel };
  }

  /**
   * 别的机器在 T3 的“更新 N 台机器”里更新这台时，T3 主进程的远程更新流程（0.1.18 的 DesktopRemoteUpdates：查新版、下载、报“准备好了”，
   * 发起的机器确认后再装）用的 updates（T3 的 DesktopUpdates 服务，关着自动更新时什么都不做）换成这里返回的：
   * 用本机更新按钮的同一个更新器（不会两边各下一份），版本号按 T3 的报：currentVersion 是本机的 T3 版本，
   * 查到的新宿主针对更新的 T3 时 availableVersion / downloadedVersion 是那个 T3 版本。发起的机器按 T3 版本比，装完等这台以那个版本重新连上。
   * 只换宿主、T3 版本不变的新版，和低于这次要的 T3 版本的，对远程报“已是最新”（前者在本机的更新按钮里装）。没换的成员照用 T3 的。
   * E：main.cjs 里 Effect 的几个函数（lib/patch-server.cjs 的 MAIN_EFFECT）。listeners：更新器每次变化都调一遍的回调。
   */
  function remoteUpdates(t3, updater, { t3Version, runtime, listeners }, E) {
    let checkError = null; // 查新版失败的原因：T3 的远程流程只认状态里的 error，查失败（checked: false）时它每 250 毫秒重查一次，直到 20 分钟超时
    // 这里发起的查还没返回：更新器查失败时先把状态恢复成查之前的（idle）再返回，T3 看到 idle 会再查一次
    let checking = 0;
    // 这次要的 T3 版本（每个请求开头由 t3xTarget 交过来，普通的批量更新不带 channel，不能靠 setChannel）：低于它的新版不报，免得下完才说“没有这一版”
    let floor = null;
    let seq = 0; // 推过几次变化（更新器的和这里补推的）
    let lastPushed = null; // 最近一次推的状态
    let ticking = false;
    listeners.add(() => {
      seq += 1;
      if (!ticking && checking === 0) checkError = null; // 本机又查、下或装了：远程上次查失败的原因作废
      lastPushed = JSON.stringify(view());
    });
    const target = () => {
      const v = updater.release()?.t3Version;
      return typeof v === "string" && newer(v, t3Version) && (floor === null || !newer(floor, v)) ? v : null;
    };
    const view = () => {
      const s = updater.state();
      const v = target();
      const pending = s.status === "available" || s.status === "downloading" || s.status === "downloaded";
      // 低于要的版本的新版：还在下就照报“在下”（版本号空着），T3 等它下完；下完报“已是最新”，T3 再查时重查（check 的 refresh）
      const status = checkError !== null ? "error" : checking > 0 && (s.status === "idle" || s.status === "up-to-date") ? "checking" : pending && v === null ? (s.status === "downloading" ? "downloading" : "up-to-date") : s.status;
      return {
        ...{ enabled: true, status, channel: "latest", currentVersion: t3Version, ...runtime },
        ...{ availableVersion: pending ? v : null, downloadedVersion: s.status === "downloaded" ? v : null, releaseNotes: [], omittedReleaseCount: 0 },
        ...{ downloadPercent: pending && v !== null ? s.downloadPercent : null, checkedAt: s.checkedAt },
        ...{ message: checkError ?? s.message, errorContext: checkError !== null ? "check" : s.errorContext, canRetry: checkError !== null || s.canRetry },
      };
    };
    const tick = () => {
      ticking = true;
      try {
        [...listeners].forEach((f) => f(true));
      } finally {
        ticking = false;
      }
    };
    return {
      ...t3,
      getState: E.sync(view),
      isActionActive: E.sync(() => updater.state().status === "checking" || updater.state().status === "downloading" || updater.installing()),
      isInstallActive: E.sync(() => updater.installing()),
      disabledReason: E.sync(() => E.fromNullishOr(null)),
      // T3 取 latest 和订阅是原子的：流跑起来时，订阅以后推过变化就先推一次（T3 每收到一次都重读 getState）
      subscribe: E.sync(() => {
        const at = seq;
        const latest = view();
        const changes = E.callback((queue) =>
          E.promise(
            (signal) =>
              new Promise((resolve) => {
                // 和上次给 T3 的一样就不推（本机换通道这类不影响远程状态的变化）：T3 每收到一次都再走一步，同样的 available 会多起下载、多数下载次数。
                // 这里补推的（tick 带 force）照推：T3 查完在等它
                let last = JSON.stringify(latest);
                const push = (force = false) => {
                  const v = view();
                  const text = JSON.stringify(v);
                  if (!force && text === last) return;
                  last = text;
                  E.offerUnsafe(queue, v);
                };
                if (seq !== at) push();
                listeners.add(push);
                signal.addEventListener("abort", () => (listeners.delete(push), resolve()), { once: true });
              }),
          ),
        );
        return { latest, changes };
      }),
      // 打过补丁的 handleRequest 每个请求开头调（不是 Effect）；不带版本的请求不设下限
      t3xTarget: (version) => {
        floor = VERSION_RE.test(version ?? "") ? version : null;
      },
      setChannel: (channel) =>
        E.tryPromise({
          try: async () => {
            if (channel !== "latest") throw new Error("T3 Code Extensions 只有正式版，没法远程换到 nightly");
            return view();
          },
          catch: (error) => error,
        }),
      check: () =>
        E.promise(async () => {
          checkError = null;
          const before = seq;
          // 下好的那一版不是这次要的（只换宿主，或低于要的 T3 版本）：让更新器重查，GitHub 上有更新的才换掉
          const refresh = updater.state().status === "downloaded" && target() === null;
          checking += 1;
          let r;
          try {
            r = await updater.check({ refresh });
          } finally {
            checking -= 1;
          }
          if (!r.checked) checkError = r.state.message || "查新版失败";
          // T3 收到变化才往下走：更新器没推过（比如已经下好了），或推完以后这里报的又变了（查失败、“正在查”结束）时补推一次；
          // 更新器刚推过同样的状态时不重复推（T3 会为两次 available 各起一次下载，打乱它数的下载次数）
          if (seq === before || JSON.stringify(view()) !== lastPushed) tick();
          return { checked: true, state: view() };
        }),
      download: E.promise(async () => {
        const r = await updater.download();
        return { accepted: r.accepted, completed: r.completed, state: view() };
      }),
      // shortcut: Windows 要先静默装上官方版（实测约 40 秒）才起更新器、退出 app，T3 的后台确认安装后只等 2 分钟：
      // 慢的机器上发起的机器会先报“没按时报告安装结果”，这台照样装完重开。真遇到了再把官方版提前到下载阶段装
      installPrepared: (version) =>
        E.promise(async () => {
          if (version !== view().downloadedVersion) return { accepted: false, completed: false, state: view() };
          const r = await updater.install(updater.state().downloadedVersion);
          // 更新器起不来时 app 不退出，原因交给发起的机器显示
          if (r.accepted && r.state.message) return { accepted: true, completed: false, failed: true, state: { ...view(), errorContext: "install", message: r.state.message } };
          return { accepted: r.accepted, completed: r.completed, state: view() };
        }),
    };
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

  // 远程更新的入口（install 里设好）：main.cjs 打过补丁的三处调用，见 lib/patch-server.cjs 的 REMOTE_UPDATES
  const EFFECT_KEYS = ["sync", "promise", "tryPromise", "fromNullishOr", "callback", "offerUnsafe"];
  // T3 0.1.18 关着自动更新的原因（getAutoUpdateDisabledReason）里只有这一条是宿主造成的；管理员关掉更新、没有更新源等照 T3 的
  const ENV_DISABLED = "Automatic updates are disabled by the T3CODE_DISABLE_AUTO_UPDATE setting.";
  let remote = null;
  let remoteAllowed = false;
  /**
   * T3 启动时问“这台能不能远程更新桌面版”（canInstallUpdates，后台据此报给别的机器）。reason 是 T3 关着自动更新的原因（没关是 null），
   * feedUrl 是管理员指定的更新源（策略里的 feedUrl，没有是 undefined）：更新器装好了、Effect 的函数都在、
   * 只是被宿主关掉（或没关）、管理员也没指定更新源时才能。T3 的远程更新流程在这之后才开始，见 remoteFor。
   */
  const remoteReady = (reason = null, feedUrl = undefined) => (remoteAllowed = remote !== null && feedUrl === undefined && (reason === null || reason === ENV_DISABLED));
  /** T3 远程更新流程里的 updates：能远程更新时换成接到宿主更新器上的那份，否则照用 T3 的（关着自动更新，会报原因）。 */
  const remoteFor = (t3) => (remoteAllowed ? remote(t3) : t3);

  function install(electron, guard, version, effect) {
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
      baseDir: process.env.T3CODE_HOME?.trim() || path.join(home, ".t3"), // T3 的数据目录（resolveDesktopBaseDir），更新重启的标记放这里
      arch: process.arch,
      platform: process.platform,
      official: win ? officialVersionAsar(officialDirWin()) : process.platform === "linux" ? officialVersionAsar(OFFICIAL_LINUX, "t3code") : officialVersion(),
      execPath: win ? path.join(officialDirWin(), OFFICIAL_EXE) : process.execPath,
      selfExec: process.execPath,
      spawn,
      quit: () => electron.app.quit(),
    });
    const send = (wc, s) => wc.send(CH.state, s);
    const listeners = new Set();
    const emit = (s) => {
      electron.BrowserWindow.getAllWindows().forEach((w) => w.isDestroyed() || send(w.webContents, s));
      [...listeners].forEach((f) => f());
    };
    const updater = createUpdater({ version, runtime, deps, emit });
    if (EFFECT_KEYS.every((k) => typeof effect?.[k] === "function")) remote = (t3) => remoteUpdates(t3, updater, { t3Version: electron.app.getVersion(), runtime, listeners }, effect);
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

  return { cacheDir, officialFile, officialVersionAsar, prepare, createUpdater, remoteUpdates, takeResult, install, remoteReady, remote: remoteFor, EFFECT_KEYS, ENV_DISABLED };
})();
if (process.versions.electron && process.type === "browser") t3xUpdateMain.install(require("electron"), t3xServerMain.guard, t3xHostVersion, t3xMainEffect);
// @node-only
module.exports = t3xUpdateMain;
