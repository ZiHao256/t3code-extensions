"use strict";
// 宿主自己的更新：版本比较、主进程查新版、下载和准备（update-main.cjs，借用 T3 的更新状态）、窗口里的状态行和提示（self-update.js）、更新器替换官方版（install.cjs）。
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const pure = require("../host/pure.js");
const updateMain = require("../host/update-main.cjs");
const { prepare, sourceTarball, withCommit } = require("./fake-source.cjs");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** 官方的 latest*.yml：name 这一项按 bytes 算 sha512 和大小。 */
const latestYml = (name, bytes) => `version: '0'\nfiles:\n  - url: ${name}\n    sha512: ${crypto.createHash("sha512").update(bytes).digest("base64")}\n    size: ${bytes.length}\nreleaseDate: '0'\n`;
const OFFICIAL_DL = "https://github.com/pingdotgg/t3code/releases/download";

/** 按地址返回内容的 fetch（函数现做 Response）；记下请求过的地址。 */
function fakeFetch(routes, seen = []) {
  const fetch = async (url, { signal } = {}) => {
    seen.push(url);
    const body = routes[url];
    if (signal && typeof body === "function") return Promise.race([body(), new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))]);
    if (body === undefined) return new Response("no", { status: 404 });
    if (body instanceof Error) throw body;
    if (typeof body === "function") return body();
    return new Response(body.bytes ?? body, { headers: { "content-length": String(body.length ?? body.bytes.length) } });
  };
  return Object.assign(fetch, { seen });
}

/** 限时都缩到 0.2 秒来跑 run。AbortSignal.timeout 的定时器不撑着进程，另放一个：10 秒还没完就是限时没起作用。 */
async function shortTimeouts(run) {
  const { timeout } = AbortSignal;
  AbortSignal.timeout = () => timeout.call(AbortSignal, 200);
  const alive = setTimeout(() => { throw new Error("限时没起作用"); }, 10_000);
  try {
    await run();
  } finally {
    clearTimeout(alive);
    AbortSignal.timeout = timeout;
  }
}
const SILENT = () => new Promise(() => {}); // 一直没响应
const stalled = (bytes) => () => new Response(new ReadableStream({ start: (c) => c.enqueue(bytes) })); // 收到一半不动了

/** 只有 Info.plist 和主程序文件的假 app。 */
function fakeApp(app, version, id = "com.t3tools.t3code") {
  fs.mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents", "MacOS", "Fake"), "");
  fs.writeFileSync(
    path.join(app, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>Fake</string></dict></plist>`,
  );
  return app;
}

module.exports = (test) => {
  // 更新器的下载、解包和换包只有 macOS 版（tar、plutil、ditto）；Windows 版报不能自动更新，见 win-tests.cjs
  const macTest = process.platform === "darwin" ? test : () => {};

  test("版本比较", () => {
    assert.equal(pure.t3xNewerVersion("0.5.0", "0.4.9"), true);
    assert.equal(pure.t3xNewerVersion("0.10.0", "0.9.0"), true, "按数字比，不按字符串");
    assert.equal(pure.t3xNewerVersion("0.4.0", "0.4.0"), false);
    assert.equal(pure.t3xNewerVersion("0.3.9", "0.4.0"), false);
    for (const bad of ["", "v0.5.0", "0.5", "0.5.0-beta", null, undefined]) assert.equal(pure.t3xNewerVersion(bad, "0.4.0"), false, String(bad));
    assert.equal(pure.t3xNewerVersion("0.5.0", "dev"), false);
  });

  const SHA = "a".repeat(40);
  const REL = { tag: "v0.5.0", sha: SHA, owner: "ZiHao256", repo: "t3code-extensions" };
  const SOURCE = `https://codeload.github.com/ZiHao256/t3code-extensions/tar.gz/${SHA}`;
  const ASSET = "https://github.com/ZiHao256/t3code-extensions/releases/download/v0.5.0/t3code-extensions.tar.gz";
  const RAW = `https://raw.githubusercontent.com/ZiHao256/t3code-extensions/${SHA}/package.json`;
  /** github-main.cjs 的 resolve 读到的最新 Release（改 ref 换版本，改成 Error 就抛出来）。 */
  const latestOf = (state) => async () => {
    if (state.value instanceof Error) throw state.value;
    return { repoId: 1471226568, owner: "ZiHao256", repo: "t3code-extensions", sha: SHA, ...state.value };
  };

  macTest("自动更新：主进程按仓库 ID 和提交下载源码包，官方版不对时再下官方安装包", async () => {
    const dir = tmp("t3x-update-");
    try {
      const home = path.join(dir, "home");
      const tgz = sourceTarball(dir, { version: "0.5.0", t3Version: "0.1.12" });
      const OFFICIAL = "https://github.com/pingdotgg/t3code/releases/download/v0.1.12/T3-Code-0.1.12-arm64.zip";
      const root = updateMain.cacheDir(home);
      const [stale, fresh, rescue] = ["work-old", "work-busy", "work-rescue"].map((n) => path.join(root, n));
      for (const d of [stale, fresh, rescue]) fs.mkdirSync(d, { recursive: true });
      fs.mkdirSync(path.join(rescue, "T3 Code Extensions.app")); // 回滚失败时留下的旧版
      const hoursAgo = new Date(Date.now() - 2 * 3600e3);
      for (const d of [stale, rescue]) fs.utimesSync(d, hoursAgo, hoursAgo);
      fs.writeFileSync(path.join(root, "update-result.json"), "{}");

      const steps = [];
      const YML = `${OFFICIAL_DL}/v0.1.12/latest-mac.yml`;
      const fetch = fakeFetch({ [ASSET]: withCommit(tgz, SHA), [OFFICIAL]: Buffer.from("zip"), [YML]: latestYml("T3-Code-0.1.12-arm64.zip", Buffer.from("zip")) });
      const same = await prepare(REL, { fetch, home, arch: "arm64", official: "0.1.12", progress: (p) => steps.push(p.step) });
      assert.deepEqual(fetch.seen, [ASSET], "源码包下 Release 附件（GitHub 记次数）；官方版已经是 0.1.12 时不下官方包");
      assert.deepEqual(same.args, [path.join(same.work, "source", "install.cjs"), "update", same.work]);
      assert.match(path.basename(same.work), /^work-/);
      assert(fs.existsSync(same.args[0]), "源码包解开时去掉了外壳目录");
      assert(!fs.existsSync(stale), "一小时以上没动的下载目录清掉了");
      assert(fs.existsSync(fresh) && fs.existsSync(path.join(root, "update-result.json")), "可能还在用的下载目录和结果文件不动");
      assert(fs.existsSync(path.join(rescue, "T3 Code Extensions.app")), "放着旧版 app 的下载目录多久都不清");

      const older = path.join(root, "T3-Code-0.1.11-arm64.zip");
      fs.writeFileSync(older, "old");
      const other = await prepare(REL, { fetch, home, arch: "arm64", official: "0.1.11", progress: (p) => steps.push(p.step) });
      // 缓存里的旧版官方包拿来试差量：它的分块索引拿不到，改下整包；下完按官方更新清单的 sha512 核对
      assert.deepEqual(fetch.seen.slice(1), [ASSET, YML, `${OFFICIAL_DL}/v0.1.11/T3-Code-0.1.11-arm64.zip.blockmap`, OFFICIAL]);
      assert.equal(fs.readFileSync(path.join(other.work, "official.zip"), "utf8"), "zip");
      assert(steps.includes("source") && steps.includes("official"));
      // 下完整的官方包留在缓存里（只留最新的一个版本），下次直接用，不管「应用程序」里那份换没换成
      assert.equal(fs.readFileSync(path.join(root, "T3-Code-0.1.12-arm64.zip"), "utf8"), "zip");
      assert(!fs.existsSync(older), "旧版本的官方包删掉了");
      fs.rmSync(other.work, { recursive: true }); // 更新器装完删下载目录：缓存那份还在
      const again = await prepare(REL, { fetch, home, arch: "arm64", official: "0.1.11", progress: (p) => steps.push(p.step) });
      assert.deepEqual(fetch.seen.slice(5), [ASSET, YML], "缓存里有就不再下官方包，只读更新清单核对缓存的那份");
      assert.equal(fs.readFileSync(path.join(again.work, "official.zip"), "utf8"), "zip");
      const x64 = fakeFetch({ [ASSET]: withCommit(tgz, SHA), [YML]: latestYml("T3-Code-0.1.12-x64.zip", Buffer.from("x")) });
      await assert.rejects(prepare(REL, { fetch: x64, home, arch: "x64", official: null, progress() {} }), /HTTP 404/);
      assert.equal(x64.seen.at(-1), OFFICIAL.replace("arm64", "x64"), "Intel Mac 下 x64 包；没装官方版也要下");
      fs.rmSync(path.join(root, "T3-Code-0.1.12-arm64.zip"));
      await assert.rejects(prepare(REL, { fetch: x64, home, arch: "arm64", official: null, progress() {} }), /更新清单里没有 T3-Code-0\.1\.12-arm64\.zip/);
      const bad = fakeFetch({ [ASSET]: withCommit(tgz, SHA), [YML]: latestYml("T3-Code-0.1.12-arm64.zip", Buffer.from("zip")), [OFFICIAL]: Buffer.from("zap") });
      await assert.rejects(prepare(REL, { fetch: bad, home, arch: "arm64", official: null, progress() {} }), /T3-Code-0\.1\.12-arm64\.zip 校验不对/);
      assert(!fs.existsSync(path.join(root, "T3-Code-0.1.12-arm64.zip")), "校验不对的不留在缓存里");

      const quiet = { home, arch: "arm64", official: "0.1.12", progress() {} };
      for (const tag of ["0.5.0", "v0.5", "v0.5.0/../../x", "main", 1]) await assert.rejects(prepare({ tag, sha: SHA }, { ...quiet, fetch }), /版本号无效/, String(tag));
      for (const sha of [undefined, "abc", "A".repeat(40), `${SHA}/x`]) await assert.rejects(prepare({ tag: "v0.5.0", sha }, { ...quiet, fetch }), /提交号无效/, String(sha));
      await assert.rejects(prepare(null, { ...quiet, fetch }), /版本号无效/);
      await assert.rejects(prepare({ ...REL, tag: "v0.6.0" }, { ...quiet, fetch: fakeFetch({ [SOURCE]: tgz }) }), /不是能自动更新/, "包里的版本和 tag 对不上");
      for (const bad of [{ owner: "a/b" }, { repo: "x/../y" }, { owner: undefined }]) await assert.rejects(prepare({ ...REL, ...bad }, { ...quiet, fetch }), /仓库名无效/, JSON.stringify(bad));
      assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith("work-") && !["work-busy", "work-rescue"].includes(n)).length, 2, "没准备好的下载目录删掉了（留下的是前面成功的两次）");
      const noT3 = sourceTarball(path.join(dir, "b"), { version: "0.5.0" });
      await assert.rejects(prepare(REL, { ...quiet, fetch: fakeFetch({ [SOURCE]: noT3 }) }), /不是能自动更新/, "没写 t3Version 的旧版本");
      await assert.rejects(prepare(REL, { ...quiet, fetch: fakeFetch({ [SOURCE]: { bytes: tgz, length: tgz.length + 10 } }) }), /没有下载完整/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  macTest("自动更新：Release 附件没有、下不全、不是这个提交打的，都改按提交号下 GitHub 打的源码包", () => shortTimeouts(async () => {
    const dir = tmp("t3x-update-");
    const quiet = console.error;
    const errors = [];
    console.error = (...a) => errors.push(a.join(" "));
    const { createWriteStream } = fs;
    const files = [];
    fs.createWriteStream = (file, ...rest) => (files.push(file), createWriteStream(file, ...rest));
    try {
      const good = sourceTarball(path.join(dir, "a"), { version: "0.5.0", t3Version: "0.1.12", from: "commit" });
      const other = sourceTarball(path.join(dir, "b"), { version: "0.5.0", t3Version: "0.1.12", from: "asset" });
      let owner = 1471226568;
      const opts = { home: path.join(dir, "home"), arch: "arm64", official: "0.1.12", progress() {}, repoPage: async () => ({ repoId: owner, owner: "ZiHao256", repo: "t3code-extensions" }) };
      const from = async (asset, source = good) => {
        const fetch = fakeFetch({ [ASSET]: asset, [SOURCE]: source });
        files.length = 0;
        const { work } = await prepare(REL, { ...opts, fetch });
        assert.equal(new Set(files).size, files.length, "两次下载各写各的文件：超时停下的那次可能还有没写完的");
        assert(!fs.existsSync(path.join(work, "source", "stale")), "附件里解出来的不留着");
        return [JSON.parse(fs.readFileSync(path.join(work, "source", "package.json"), "utf8")).from, fetch.seen.length];
      };
      assert.deepEqual(await from(withCommit(other, SHA)), ["asset", 1]);
      assert.deepEqual(errors, []);
      const bytes = withCommit(other, SHA);
      for (const [asset, why] of [
        [undefined, /HTTP 404/],
        [new Error("net::ERR_CONNECTION_RESET"), /CONNECTION_RESET/],
        [{ bytes, length: bytes.length + 10 }, /没有下载完整/],
        [withCommit(other, "b".repeat(40)), /不是 v0\.5\.0 的提交打的/],
        [other, /不是 v0\.5\.0 的提交打的/], // 不是 git archive 打的
        [Buffer.from("<html>"), /./],
        [bytes.subarray(0, bytes.length - 8), /Command failed: .*tar -xzf/], // 包头是对的，后面断了
        [withCommit(sourceTarball(path.join(dir, "c"), { version: "0.4.9" }, ["stale"]), SHA), /不是能自动更新的版本/],
        [SILENT, /30 秒没下完/],
        [stalled(bytes.subarray(0, 100)), /30 秒没下完/],
      ]) {
        assert.deepEqual(await from(asset), ["commit", 2], String(why));
        assert.match(errors.pop(), why);
      }
      owner = 2;
      assert.deepEqual(await from(bytes), ["commit", 2], "附件按名字下：下完再看名字还是不是这个仓库的（改名后旧名字被别人占了）");
      assert.match(errors.pop(), /仓库对不上/);
      await assert.rejects(from(undefined, new Error("断网了")), /断网了/, "两个都下不了才算失败");
      for (const stuck of [SILENT, stalled(good.subarray(0, 100))]) await assert.rejects(from(undefined, stuck), /120 秒没下完：.*codeload/, "源码包也不能一直等");
    } finally {
      fs.createWriteStream = createWriteStream;
      console.error = quiet;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

  // T3 的 DesktopUpdateState 要有的字段（0.1.13 的 DesktopUpdateStateSchema）
  const T3_STATE_KEYS = ["enabled", "status", "channel", "currentVersion", "hostArch", "appArch", "runningUnderArm64Translation", "availableVersion", "downloadedVersion", "releaseNotes", "omittedReleaseCount", "downloadPercent", "checkedAt", "message", "errorContext", "canRetry"];
  const RUNTIME = { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false };

  macTest("自动更新：借用 T3 的更新状态，查新版、下载时推进度、确认安装时更新器报到了才退出 app", async () => {
    const dir = tmp("t3x-update-");
    try {
      const home = path.join(dir, "home");
      const tgz = sourceTarball(dir, { version: "0.5.0", t3Version: "0.1.12" });
      const OFFICIAL = "https://github.com/pingdotgg/t3code/releases/download/v0.1.12/T3-Code-0.1.12-arm64.zip";
      const routes = {
        [RAW]: JSON.stringify({ version: "0.5.0", t3Version: "0.1.12" }),
        [ASSET]: withCommit(tgz, SHA),
        [OFFICIAL]: Buffer.alloc(4096, 1),
        [`${OFFICIAL_DL}/v0.1.12/latest-mac.yml`]: latestYml("T3-Code-0.1.12-arm64.zip", Buffer.alloc(4096, 1)),
      };
      const fetch = fakeFetch(routes);
      const spawned = [];
      let quits = 0;
      let mode = "ready";
      const latest = { value: { ref: "v0.4.0" } };
      let pageNow = { repoId: 1471226568, owner: "ZiHao256", repo: "t3code-extensions" };
      const deps = {
        fetch,
        resolveLatest: latestOf(latest),
        repoPage: async () => pageNow,
        home,
        arch: "arm64",
        official: "0.1.11",
        baseDir: path.join(dir, "t3home"),
        execPath: "/fake/electron",
        readyTimeout: 2000,
        spawn: (cmd, args, opts) => {
          spawned.push({ cmd, args, opts });
          assert(!fs.existsSync(path.join(args[2], "ready")), "重试时清掉了上一次的报到");
          const child = Object.assign(new EventEmitter(), { unref() {}, kill() {} });
          process.nextTick(() => {
            child.emit("spawn");
            if (mode !== "die") fs.writeFileSync(path.join(args[2], "ready"), ""); // 像 install.cjs update 那样报到
            if (mode !== "ready") child.emit("exit", 1, null); // die：一启动就出错退出；flake：报到后马上退出
          });
          return child;
        },
        quit: () => (quits += 1),
      };
      const emitted = [];
      const u = updateMain.createUpdater({ version: "0.4.0", runtime: RUNTIME, deps: () => deps, emit: (s) => emitted.push(s) });
      for (const k of T3_STATE_KEYS) assert(Object.hasOwn(u.state(), k), `T3 的更新状态要有 ${k}`);
      assert.deepEqual({ ...u.state(), t3x: undefined }, { ...RUNTIME, enabled: true, status: "idle", channel: "latest", currentVersion: "0.4.0", availableVersion: null, downloadedVersion: null, releaseNotes: [], omittedReleaseCount: 0, downloadPercent: null, checkedAt: null, message: null, errorContext: null, canRetry: false, t3x: undefined });
      assert.deepEqual(await u.download(), { accepted: false, completed: false, state: u.state() }, "没查到新版不能下");

      let r = await u.check();
      assert.equal(r.checked, true);
      assert.equal(r.state.status, "up-to-date");
      assert.deepEqual(fetch.seen, [], "不比现在新就不往下读");
      latest.value = { ref: "v0.5.0", repoId: 1 };
      assert.match((await u.check()).state.message, /仓库对不上/, "仓库页给的仓库 ID 要对得上");
      latest.value = { ref: "v0.5.0" };
      pageNow = { repoId: 2, owner: "ZiHao256", repo: "t3code-extensions" };
      assert.match((await u.check()).state.message, /仓库对不上/, "读完提交号再看一次仓库页：名字这期间换了主人就不认");
      pageNow = { repoId: 1471226568, owner: "ZiHao256", repo: "t3code-extensions" };

      latest.value = { ref: "v0.5.0" };
      r = await u.check();
      assert.equal(r.state.status, "available");
      assert.equal(r.state.availableVersion, "0.5.0");
      assert.deepEqual(r.state.releaseNotes, [], "不给更新说明：T3 会给每条说明配上 T3 官方仓库的链接");
      assert.equal(r.state.t3x.official, "0.1.12", "「应用程序」里不是 0.1.12：要下官方包");
      assert.deepEqual(fetch.seen, [RAW], "不用 GitHub API：package.json 从 raw 读");

      const downloading = u.download();
      assert.equal(u.state().status, "downloading");
      assert.equal((await u.download()).accepted, false, "下载中再点不另开一次");
      const done = await downloading;
      assert.deepEqual([done.accepted, done.completed, done.state.status, done.state.message], [true, true, "downloaded", null], "和 T3 一样下完才返回：多机一起更新时 T3 等本机下好再安装");
      assert.equal(u.state().downloadedVersion, "0.5.0");
      const percents = emitted.filter((s) => s.status === "downloading").map((s) => s.downloadPercent);
      assert.deepEqual(percents, [...percents].sort((a, b) => a - b), "进度只增不减");
      assert(percents.includes(2) && percents.at(-1) > 2, "源码包占前 2%，后面是官方包");
      assert.equal(new Set(percents).size, percents.length, "百分比变了才推");
      assert.equal(emitted.at(-1), u.state(), "每次变化都推给窗口");
      assert.deepEqual(await u.check(), { checked: true, state: u.state() }, "下好了不再查，也不算失败");

      // 缓存里有官方包了：下次查到同一个 T3 版本时不用再下
      const u2 = updateMain.createUpdater({ version: "0.4.0", runtime: RUNTIME, deps: () => deps, emit() {} });
      assert.equal((await u2.check()).state.t3x.official, null);

      assert.equal((await u.install("0.6.0")).accepted, false, "只装确认时看到的那一版");
      for (mode of ["die", "flake"]) {
        r = await u.install(undefined);
        assert.deepEqual([r.accepted, r.completed], [true, false]);
        assert.match(r.state.message, /更新器没有起来（1）/, `${mode}：原因交给 T3 的“没装成”提示`);
        assert.equal(u.state().errorContext, "install", "T3 的按钮显示“安装失败，点一下重试”");
        assert.equal(u.state().message, null);
        assert.equal(quits, 0, `更新器起不来时 app 不退出（${mode}）`);
      }
      const marker = path.join(dir, "t3home", "runtime", "desktop-update-in-progress");
      assert.equal(fs.existsSync(marker), false, "更新器没起来时不留更新重启的标记");
      // 别的机器要的 T3 版本比下好的新时重查（refresh）：GitHub 上还是这一版就照旧，下好的留着
      r = await u.check({ refresh: true });
      assert.deepEqual([r.checked, r.state.status, r.state.downloadedVersion], [true, "downloaded", "0.5.0"]);
      mode = "ready";
      const t0 = Date.now();
      r = await u.install("0.5.0");
      assert.deepEqual([r.accepted, r.completed, r.state.message], [true, false, null]);
      assert.equal(quits, 1);
      // 和 T3 自己装更新时一样留下两个标记（T3 0.1.17 的格式），重开的 T3 起来后自己清掉
      const { startedAt, expiresAt } = JSON.parse(fs.readFileSync(marker, "utf8"));
      assert(startedAt >= t0 && expiresAt === startedAt + 60_000);
      assert.equal(fs.readFileSync(path.join(dir, "t3home", "runtime", "desktop-update-restart"), "utf8"), "");
      assert.equal(fs.existsSync(`${marker}.tmp`), false);
      const { cmd, args, opts } = spawned.at(-1);
      assert.equal(cmd, "/fake/electron");
      assert.deepEqual(args.slice(1), ["update", path.dirname(path.dirname(args[0]))]);
      assert.equal(opts.env.ELECTRON_RUN_AS_NODE, "1");
      assert.equal(opts.env.ELECTRON_NO_ASAR, "1", "更新器要把 app.asar 当普通文件读写");
      assert.equal(opts.detached, true);
      assert(fs.existsSync(path.join(updateMain.cacheDir(home), "update.log")));
      const oldWork = path.dirname(path.dirname(args[0]));
      assert.equal(u.installing(), true, "更新器接手以后（app 正在退出）一直算在装：不再查、下，下载目录归它了");
      assert.equal(fs.existsSync(oldWork), true);

      // 通道照记（T3 自己已经存好，设置页接着切远程机器），宿主查新版不看它
      assert.equal(u.setChannel({ channel: "nightly" }).channel, "nightly");
      assert.equal(u.setChannel({ channel: "bogus" }).channel, "nightly");

      // refresh 时 GitHub 上有更新的了：丢掉下好的那一版（连下载目录），报新的可以下；回退成旧的不换
      const works = () => fs.readdirSync(updateMain.cacheDir(home)).filter((n) => n.startsWith("work-"));
      const before = works();
      assert.equal((await u2.download()).state.status, "downloaded");
      const [work2] = works().filter((n) => !before.includes(n));
      const raw = (sha) => `https://raw.githubusercontent.com/ZiHao256/t3code-extensions/${sha}/package.json`;
      const [SHA2, SHA3] = ["b".repeat(40), "c".repeat(40)];
      routes[raw(SHA3)] = JSON.stringify({ version: "0.4.1", t3Version: "0.1.12" });
      latest.value = { ref: "v0.4.1", sha: SHA3 };
      r = await u2.check({ refresh: true });
      assert.deepEqual([r.state.status, r.state.downloadedVersion], ["downloaded", "0.5.0"], "GitHub 上回退成旧版：下好的留着");
      routes[raw(SHA2)] = JSON.stringify({ version: "0.6.0", t3Version: "0.1.13" });
      latest.value = { ref: "v0.6.0", sha: SHA2 };
      assert.equal((await u2.check()).state.downloadedVersion, "0.5.0", "不带 refresh 时下好了就不再查");
      r = await u2.check({ refresh: true });
      assert.deepEqual([r.state.status, r.state.availableVersion, r.state.downloadedVersion], ["available", "0.6.0", null]);
      assert.equal(u2.release().t3Version, "0.1.13");
      assert.equal(works().includes(work2), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  macTest("自动更新：查不到时状态不变、原因交给 T3；下载失败时可以重试", () => shortTimeouts(async () => {
    const dir = tmp("t3x-update-");
    try {
      const home = path.join(dir, "home");
      const tgz = sourceTarball(dir, { version: "0.5.0", t3Version: "0.1.12" });
      const latest = { value: new Error("t3x: GitHub 暂时不让访问了（429），过一会儿再试") };
      const routes = {};
      const deps = { fetch: fakeFetch(routes), resolveLatest: latestOf(latest), repoPage: async (owner, repo) => ({ repoId: 1471226568, owner, repo }), home, arch: "arm64", official: "0.1.11" };
      const u = updateMain.createUpdater({ version: "0.4.0", runtime: RUNTIME, deps: () => deps, emit() {} });
      let r = await u.check();
      assert.equal(r.checked, false);
      assert.match(r.state.message, /^GitHub 暂时不让访问了/, "不带 t3x: 前缀");
      assert.deepEqual([u.state().status, u.state().message], ["idle", null], "状态回到查之前");
      latest.value = { ref: "v0.5.0" };
      assert.match((await u.check()).state.message, /HTTP 404/, "package.json 读不到");
      for (const [stuck, why] of [[SILENT, /30 秒没下完/], [stalled(Buffer.from("{")), /30 秒没下完/], [new Error("net::ERR_CONNECTION_RESET"), /CONNECTION_RESET/]]) {
        routes[RAW] = stuck;
        const { state } = await u.check();
        assert.equal(state.status, "idle", "不会一直停在“检查中”");
        assert.match(state.message, why);
      }
      routes[RAW] = "not json";
      assert.match((await u.check()).state.message, /不是能自动更新/);
      routes[RAW] = JSON.stringify({ version: "0.5.0" });
      assert.match((await u.check()).state.message, /不是能自动更新/, "没写 t3Version 的版本不提示");
      routes[RAW] = JSON.stringify({ version: "0.5.0", t3Version: "0.1.12" });
      assert.equal((await u.check()).state.status, "available");

      routes[ASSET] = withCommit(tgz, SHA); // 官方包 404
      r = await u.download();
      assert.deepEqual([r.accepted, r.completed], [true, false]);
      assert.match(r.state.message, /HTTP 404.*latest-mac\.yml/, "原因交给 T3 的“没下载成功”提示");
      const s = u.state();
      assert.deepEqual([s.status, s.errorContext, s.downloadPercent], ["available", "download", null], "T3 的按钮显示“下载失败，点一下重试”");
      const retry = u.download();
      assert.deepEqual([u.state().status, u.state().errorContext, u.state().message], ["downloading", null, null], "重试时清掉上次的错误");
      await retry;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

  test("自动更新：更新器只认主进程建的下载目录，别的目录不碰", async () => {
    const { update } = require("../install.cjs");
    const dir = tmp("t3x-work-");
    try {
      fs.writeFileSync(path.join(dir, "keep.txt"), "x");
      await assert.rejects(update(dir), /不是自动更新的下载目录/);
      assert(fs.existsSync(path.join(dir, "keep.txt")));
      // 缓存目录里指向别处的 work-* 链接也不认
      const cache = path.join(os.homedir(), "Library", "Caches", "t3code-extensions");
      const link = path.join(cache, `work-link-${process.pid}`);
      const made = !fs.existsSync(cache);
      fs.mkdirSync(cache, { recursive: true });
      fs.symlinkSync(dir, link);
      try {
        await assert.rejects(update(link), /不是自动更新的下载目录/);
      } finally {
        fs.unlinkSync(link);
        if (made) fs.rmdirSync(cache);
      }
      assert(!fs.existsSync(path.join(dir, "ready")), "没报到：主进程不会退出 app");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("自动更新：上次的结果读一次就删", () => {
    const home = tmp("t3x-update-");
    try {
      assert.equal(updateMain.takeResult(home), null);
      fs.mkdirSync(updateMain.cacheDir(home), { recursive: true });
      const file = path.join(updateMain.cacheDir(home), "update-result.json");
      fs.writeFileSync(file, JSON.stringify({ ok: true, version: "0.5.0" }));
      assert.deepEqual(updateMain.takeResult(home), { ok: true, version: "0.5.0" });
      assert(!fs.existsSync(file));
      fs.writeFileSync(file, "{");
      assert.equal(updateMain.takeResult(home).ok, false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test("自动更新：窗口里跟着 T3 的更新状态显示一行状态（提示都由 T3 弹），启动时报告上次结果", async () => {
    const { hostSource } = require("../lib/build.cjs");
    let push = null;
    let checkResult = null;
    let lastResult = { ok: true, version: "0.5.0", warning: "没能替换「应用程序」里的官方版（EPERM），这次用下载的官方包安装" };
    const desktopBridge = {
      onUpdateState: (fn) => (push = fn),
      getUpdateState: async () => ({ status: "idle" }),
      checkForUpdate: async () => checkResult,
    };
    const bridge = { update: { result: async () => lastResult } };
    const ctx = vm.createContext({
      bind: { React: { Component: class {}, createElement: (type, props, ...children) => ({ type, props, children }), useSyncExternalStore: (_s, get) => get() }, jsx: {}, choices: () => [], version: "0.4.0" },
      window: { t3xServerBridge: { claim: () => bridge }, desktopBridge },
      document: { documentElement: { lang: "zh" } },
      MutationObserver: class {
        observe() {}
      },
      console,
      URL,
      TextDecoder,
      TextEncoder,
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    });
    vm.runInContext(`${hostSource()}\nthis.api = { checkHostUpdate, bootHostUpdate, HostVersion };`, ctx);
    const { api } = ctx;
    const toasts = [];
    ctx.showToast = (t) => toasts.push(t);

    const Button = function Button() {};
    const line = () => {
      const el = api.HostVersion({ ui: { Button } });
      const text = (n) => (n == null ? "" : typeof n === "string" ? n : Array.isArray(n) ? n.map(text).join("") : n.type === Button ? "[按钮]" : text(n.children));
      return { text: text(el.children), title: el.children[0].props.title };
    };
    assert.equal(line().text, "T3 Code Extensions 0.4.0[按钮]", "还没有状态：只有版本和“检查更新”");

    await api.bootHostUpdate();
    assert.deepEqual(toasts.map((t) => ({ ...t })), [{ type: "success", title: "已更新到 T3 Code Extensions 0.5.0" }], "上次更新的结果只说一句，不带细节");
    assert.equal(typeof push, "function", "跟着主进程推的状态");

    push({ status: "available", availableVersion: "0.5.0", errorContext: null, t3x: { official: "0.1.13" } });
    assert.equal(line().text, "T3 Code Extensions 0.4.0 · 有新版 0.5.0，需下载 T3 Code 0.1.13[按钮]", "说清这次要不要下官方包");
    push({ status: "available", availableVersion: "0.5.0", errorContext: null, t3x: { official: null } });
    assert.equal(line().text, "T3 Code Extensions 0.4.0 · 有新版 0.5.0[按钮]");
    push({ status: "downloading", downloadPercent: 42, errorContext: null });
    assert.equal(line().text, "T3 Code Extensions 0.4.0 · 下载中 42%", "下载中不给“检查更新”");
    push({ status: "downloaded", downloadedVersion: "0.5.0", errorContext: null });
    assert.equal(line().text, "T3 Code Extensions 0.4.0 · 0.5.0 已下载");
    push({ status: "available", availableVersion: "0.5.0", errorContext: "download", message: "下载失败（HTTP 404）" });
    assert.deepEqual(line(), { text: "T3 Code Extensions 0.4.0 · 下载失败[按钮]", title: "下载失败（HTTP 404）" }, "原因放在悬停提示里");
    assert.equal(toasts.length, 1, "下载完、下载失败的提示由 T3 自己弹，这里不重复");

    checkResult = { checked: false, state: { status: "idle", errorContext: null, message: "GitHub 的访问次数用完了，过一会儿再试" } };
    await api.checkHostUpdate();
    assert.deepEqual(line(), { text: "T3 Code Extensions 0.4.0 · 检查失败[按钮]", title: "GitHub 的访问次数用完了，过一会儿再试" });
    push({ status: "checking", errorContext: null });
    assert.equal(line().text, "T3 Code Extensions 0.4.0 · 检查中…", "侧栏又查了一次：不再显示上次的失败");
    checkResult = { checked: true, state: { status: "up-to-date", errorContext: null } };
    await api.checkHostUpdate();
    assert.equal(line().text, "T3 Code Extensions 0.4.0 · 已是最新版[按钮]");

    lastResult = { ok: false, error: "官方安装包不是 T3 Code 0.1.13" };
    await api.bootHostUpdate();
    assert.deepEqual({ ...toasts.at(-1) }, { type: "error", title: "T3 Code Extensions 没有更新成功", description: "官方安装包不是 T3 Code 0.1.13" });
  });

  macTest("自动更新：官方安装包不对时，连缓存里的那份一起删掉，下次重新下", () => {
    const { unpackOfficial } = require("../install.cjs");
    const { T3_VERSION } = require("../lib/patch.cjs");
    const dir = tmp("t3x-official-");
    try {
      const cache = path.join(dir, "cache");
      fs.mkdirSync(cache);
      const cached = path.join(cache, `T3-Code-${T3_VERSION}-${process.arch === "arm64" ? "arm64" : "x64"}.zip`);
      fs.writeFileSync(cached, "not a zip");
      const zip = path.join(dir, "official.zip");
      fs.linkSync(cached, zip); // 主进程从缓存硬链接过来的
      fs.writeFileSync(path.join(cache, "update.log"), "x");
      const log = console.log;
      console.log = () => {};
      try {
        assert.throws(() => unpackOfficial(zip, path.join(dir, "out"), cache));
      } finally {
        console.log = log;
      }
      assert(!fs.existsSync(cached), "缓存里的坏包删掉了");
      assert(fs.existsSync(path.join(cache, "update.log")), "别的不动");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  macTest("自动更新：替换官方版，比新版还新或者换不了时不动它", () => {
    const { replaceOfficial } = require("../install.cjs");
    const dir = tmp("t3x-official-");
    try {
      const apps = path.join(dir, "Applications");
      const official = path.join(apps, "T3 Code (Beta).app");
      const fresh = () => fakeApp(path.join(dir, `new-${Math.random()}`, "T3 Code (Beta).app"), "0.1.12");

      fakeApp(official, "0.1.11");
      const a = fresh();
      assert.equal(replaceOfficial(a, official), null);
      assert(!fs.existsSync(a));
      assert.match(fs.readFileSync(path.join(official, "Contents", "Info.plist"), "utf8"), /0\.1\.12/);
      assert.deepEqual(fs.readdirSync(apps), ["T3 Code (Beta).app"], "旧版删掉了");

      fs.rmSync(official, { recursive: true });
      fakeApp(official, "0.1.13");
      const b = fresh();
      assert.match(replaceOfficial(b, official), /已经是 0\.1\.13/);
      assert(fs.existsSync(b));

      fs.rmSync(official, { recursive: true });
      fakeApp(official, "0.1.11", "com.example.other");
      assert.match(replaceOfficial(fresh(), official), /不是官方 T3 Code/, "同名的别的 app 不动");
      assert.match(fs.readFileSync(path.join(official, "Contents", "Info.plist"), "utf8"), /com\.example\.other/);

      fs.rmSync(official, { recursive: true });
      const c = fresh();
      assert.equal(replaceOfficial(c, official), null, "没装官方版就放进去");
      assert(fs.existsSync(official));

      fs.rmSync(official, { recursive: true });
      fakeApp(official, "0.1.11");
      fs.chmodSync(apps, 0o555); // 像 macOS 拦下改动那样：改不了「应用程序」
      try {
        assert.match(replaceOfficial(fresh(), official), /没能替换.*EACCES/);
      } finally {
        fs.chmodSync(apps, 0o755);
      }
      assert.match(fs.readFileSync(path.join(official, "Contents", "Info.plist"), "utf8"), /0\.1\.11/, "官方版原样留着");

      // 旧的挪走了、新的放不进去、旧的也放不回：停下这次更新，报出旧版在哪
      const rename = fs.renameSync;
      let n = 0;
      fs.renameSync = (...args) => (++n === 1 ? rename(...args) : (() => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); })());
      try {
        assert.throws(() => replaceOfficial(fresh(), official), /没能把官方版放回原处，原来的官方版在 .*\.t3x-old/);
      } finally {
        fs.renameSync = rename;
      }
      assert(fs.existsSync(path.join(apps, ".T3 Code (Beta).app.t3x-old")), "旧版留在报出的位置");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
