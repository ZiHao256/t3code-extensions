/* T3X_UPDATE_MAIN_V1 */
// 追加到 T3 Electron 主进程（main.cjs）末尾，接在 server-main.cjs 后面：宿主自己的更新，走 T3 自己的更新入口。
// Extensions 关掉了 T3 的自动更新（T3CODE_DISABLE_AUTO_UPDATE），这里接管 T3 的更新通道（desktop:update-*），把宿主的新版报成
// T3 的“本机 app 更新”：侧栏的更新按钮、设置里“版本”那一行照常用（查新版、下载和进度、确认后重启安装），界面全是 T3 自己的。
// 下载都在主进程里做（Electron 的 net 走系统代理）：本项目这个 tag 的源码包；「应用程序」里的官方版不是新版针对的 T3 版本时，
// 再要官方安装包（缓存里有就不下，下完整了留一份）。确认安装后用 app 自带的 Electron 当 Node 跑新版的 install.cjs update（脱离本进程），
// 然后退出 app；更新器等 app 完全退出后重装、重新打开，结果写到 update-result.json，下次启动时窗口里的宿主读出来提示（见 self-update.js）。
const t3xUpdateMain = (() => {
  const fs = require("node:fs");
  const path = require("node:path");
  const os = require("node:os");
  const { execFile, execFileSync, spawn } = require("node:child_process");
  const { promisify } = require("node:util");
  const { Readable } = require("node:stream");
  const { pipeline } = require("node:stream/promises");

  // 按仓库 ID 查和下载：仓库或账号改名、旧名字被别人占用时也不会下到别人的代码
  const REPO_ID = 1471226568;
  const GH_API = "https://api.github.com";
  const OFFICIAL_APP = process.platform === "linux" ? "/opt/T3 Code (Beta)" : "/Applications/T3 Code (Beta).app"; // 和 install.cjs 的 DEFAULT_SOURCE 一致
  const TAG_RE = /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/;
  const SHA_RE = /^[0-9a-f]{40}$/;
  const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
  const STALE_MS = 60 * 60 * 1000;
  const PREVIOUS_APP = "T3 Code Extensions.app"; // install.cjs update 换包时把旧版挪到下载目录里的名字
  const MAX = { source: 32 << 20, official: 1 << 30 };
  // T3 0.1.13 的更新通道（preload 里 desktopBridge 的 getUpdateState / checkForUpdate / downloadUpdate / installUpdate / setUpdateChannel / onUpdateState）
  const CH = {
    state: "desktop:update-state",
    get: "desktop:update-get-state",
    check: "desktop:update-check",
    download: "desktop:update-download",
    install: "desktop:update-install",
    channel: "desktop:update-set-channel",
  };
  const cacheDir = (home, platform = process.platform, env = process.env) => platform === "linux"
    ? path.join(env?.XDG_CACHE_HOME?.trim() || path.join(home, ".cache"), "t3code-extensions")
    : path.join(home, "Library", "Caches", "t3code-extensions");
  const officialFile = (version, arch, platform = process.platform) => platform === "linux"
    ? `T3-Code-${version}-${arch === "arm64" ? "arm64" : "amd64"}.deb`
    : `T3-Code-${version}-${arch === "arm64" ? "arm64" : "x64"}.zip`;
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
  function officialVersion(app = OFFICIAL_APP, platform = process.platform) {
    if (platform === "linux") {
      let fd;
      try {
        // Electron 的 fs 会把 asar 当目录；原始 fs 才能按字节读头部。
        const raw = process.versions.electron ? require("original-fs") : fs;
        fd = raw.openSync(path.join(app, "resources", "app.asar"), "r");
        const first = Buffer.alloc(16);
        if (raw.readSync(fd, first, 0, 16, 0) !== 16) return null;
        const headerSize = first.readUInt32LE(4);
        const jsonSize = first.readUInt32LE(12);
        if (headerSize < 8 || jsonSize > headerSize - 8 || headerSize > (16 << 20)) return null;
        const header = Buffer.alloc(jsonSize);
        if (raw.readSync(fd, header, 0, jsonSize, 16) !== jsonSize) return null;
        const entry = JSON.parse(header).files?.["package.json"];
        if (!entry || entry.unpacked || !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > (1 << 20) || !/^\d+$/.test(entry.offset)) return null;
        const pkgBytes = Buffer.alloc(entry.size);
        if (raw.readSync(fd, pkgBytes, 0, entry.size, 8 + headerSize + Number(entry.offset)) !== entry.size) return null;
        const pkg = JSON.parse(pkgBytes);
        return pkg.name === "t3code" ? pkg.version : null;
      } catch { return null; } finally {
        if (fd !== undefined) (process.versions.electron ? require("original-fs") : fs).closeSync(fd);
      }
    }
    const read = (key) => execFileSync("plutil", ["-extract", key, "raw", "-o", "-", path.join(app, "Contents", "Info.plist")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    try {
      return read("CFBundleIdentifier") === "com.t3tools.t3code" ? read("CFBundleShortVersionString") : null;
    } catch {
      return null;
    }
  }

  /** 这次要不要下官方安装包：「应用程序」里不是这个版本、缓存里也没有时要下。 */
  const needsOfficial = (t3Version, { home, arch, official, platform = process.platform, env = process.env }) => official !== t3Version && !fs.existsSync(path.join(cacheDir(home, platform, env), officialFile(t3Version, arch, platform)));

  /**
   * 下载并解开这一版，返回下载目录和更新器的命令行参数。release：{ tag: "vX.Y.Z", sha: tag 指向的提交 }（查新版时读的就是这个提交的 package.json）。
   * deps：fetch、home、arch、official（「应用程序」里官方版的版本号）、progress({ step, got, total })。
   */
  async function prepare(release, { fetch, home, arch, official, progress, platform = process.platform, env = process.env }) {
    const { tag, sha } = release ?? {};
    if (typeof tag !== "string" || !TAG_RE.test(tag)) fail(`版本号无效：${String(tag).slice(0, 40)}`);
    if (typeof sha !== "string" || !SHA_RE.test(sha)) fail("提交号无效");
    const root = cacheDir(home, platform, env);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    // 上次没走完的下载目录：一小时以上没动的才清，免得删到还在跑的更新器手里的；
    // 里面有旧版 app 的是回滚失败时留下的唯一一份（install.cjs update 会报出路径），永远不清
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      if (!name.startsWith("work-") || fs.existsSync(path.join(dir, PREVIOUS_APP)) || fs.existsSync(path.join(dir, "t3code-extensions.previous"))) continue;
      if (Date.now() - fs.statSync(dir).mtimeMs > STALE_MS) fs.rmSync(dir, { recursive: true, force: true });
    }
    const work = fs.mkdtempSync(path.join(root, "work-"));
    const tgz = path.join(work, "source.tar.gz");
    await download(fetch, `${GH_API}/repositories/${REPO_ID}/tarball/${sha}`, tgz, MAX.source, (got, total) => progress({ step: "source", got, total }));
    const src = path.join(work, "source");
    fs.mkdirSync(src);
    await promisify(execFile)("/usr/bin/tar", ["-xzf", tgz, "-C", src, "--strip-components=1"]); // bsdtar 默认拒绝绝对路径和 ..；异步，不卡主进程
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
      const zip = path.join(work, platform === "linux" ? "official.deb" : "official.zip");
      const cached = path.join(root, officialFile(v, arch, platform));
      if (fs.existsSync(cached)) fs.linkSync(cached, zip);
      else {
        const total = await download(fetch, `https://github.com/pingdotgg/t3code/releases/download/v${v}/${officialFile(v, arch, platform)}`, zip, MAX.official, (got, total) => progress({ step: "official", version: v, got, total }));
        // 下完整（大小核对过）的才留：以后针对同一个 T3 版本的更新直接用，「应用程序」里的官方版没换成也不用再下。
        // 先放新的再清旧的（只留一个版本）；留不下来也不影响这次安装。包不对时更新器会把它删掉（install.cjs 的 unpackOfficial）
        if (total) {
          try {
            fs.linkSync(zip, cached);
            for (const name of fs.readdirSync(root)) if (/^T3-Code-.+\.(?:zip|deb)$/.test(name) && name !== path.basename(cached)) fs.rmSync(path.join(root, name), { force: true });
          } catch (error) {
            console.error("t3x: 没能把官方安装包留在缓存里", error);
          }
        }
      }
    }
    return { work, args: [path.join(src, "install.cjs"), "update", work] };
  }

  /** GitHub 接口：不登录时每小时 60 次（按出口 IP 算，共用代理时常被别人用光）。 */
  async function github(fetch, p, accept = "application/vnd.github+json") {
    let res;
    try {
      res = await fetch(`${GH_API}${p}`, { headers: { Accept: accept } });
    } catch {
      fail("连不上 GitHub");
    }
    const hdr = (k) => res.headers.get(k);
    if (res.status === 429 || (res.status === 403 && (hdr("x-ratelimit-remaining") === "0" || Number(hdr("retry-after")) > 0))) fail("GitHub 的访问次数用完了，过一会儿再试");
    if (!res.ok) fail(`GitHub 返回 ${res.status}`);
    return res.text();
  }

  /** 最新 Release 比 current 新时返回 { tag, sha, version, t3Version }（固定到 tag 指向的提交，那个提交的 package.json 要写着版本和 t3Version），否则 null。 */
  async function latestRelease(fetch, current) {
    const release = JSON.parse(await github(fetch, `/repositories/${REPO_ID}/releases/latest`));
    const tag = typeof release?.tag_name === "string" ? release.tag_name : "";
    const version = tag.replace(/^v/, "");
    if (!TAG_RE.test(tag) || !newer(version, current)) return null;
    const sha = (await github(fetch, `/repositories/${REPO_ID}/commits/${encodeURIComponent(tag)}`, "application/vnd.github.sha")).trim();
    if (!SHA_RE.test(sha)) fail("GitHub 没有返回有效的提交");
    const pkg = JSON.parse(await github(fetch, `/repositories/${REPO_ID}/contents/package.json?ref=${sha}`, "application/vnd.github.raw"));
    if (pkg?.version !== version || !VERSION_RE.test(pkg?.t3Version ?? "")) fail(`${tag} 不是能自动更新的版本`);
    return { tag, sha, version, t3Version: pkg.t3Version };
  }

  /** 起更新器（install.cjs update），等它写出 ready（参数校验完、自己的代码加载完）再退出 app：它起不来时用户还在 app 里。 */
  async function launch({ work, args }, deps) {
    const logFile = path.join(cacheDir(deps.home, deps.platform, deps.env), "update.log");
    fs.rmSync(path.join(work, "ready"), { force: true }); // 重试时上一次的更新器留下的报到不算
    const log = fs.openSync(logFile, "w");
    let child;
    try {
      // ELECTRON_RUN_AS_NODE：用 app 自带的 Electron 当 Node（T3 自己的子进程也这样起），不依赖装没装 Node。
      // ELECTRON_NO_ASAR：不然 fs 会把 app.asar 当目录读，更新器要把它当普通文件读写
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1" };
      child = deps.spawn(deps.execPath, args, { detached: true, stdio: ["ignore", log, log], env });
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
   * T3 的更新状态（DesktopUpdateState）和几个动作。deps() 每次现取：fetch、home、arch、official、execPath、spawn、quit、readyTimeout?；
   * emit(state) 推给窗口。多带的 t3x.official 是这次要下的官方 T3 版本（不用下时 null），扩展页标题旁显示。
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
        release = await latestRelease(d.fetch, version);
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
        await launch(prepared, deps());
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
  function takeResult(home, platform = process.platform, env = process.env) {
    const file = path.join(cacheDir(home, platform, env), "update-result.json");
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

  function install(electron, guard, version) {
    const home = os.homedir();
    // 宿主按本进程的架构下官方包，不会顺带换成 Apple Silicon 版：不报 Rosetta，免得 T3 提示“更新后换成原生版”
    const arch = process.arch === "arm64" || process.arch === "x64" ? process.arch : "other";
    const runtime = { hostArch: arch, appArch: arch, runningUnderArm64Translation: false };
    const deps = () => ({
      fetch: (url, init) => electron.net.fetch(url, init),
      home,
      arch: process.arch,
      official: officialVersion(),
      execPath: process.execPath,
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

  return { cacheDir, officialFile, officialVersion, prepare, createUpdater, takeResult, install };
})();
if (process.versions.electron && process.type === "browser") t3xUpdateMain.install(require("electron"), t3xServerMain.guard, t3xHostVersion);
// @node-only
module.exports = t3xUpdateMain;
