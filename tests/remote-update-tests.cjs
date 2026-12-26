"use strict";
// 别的机器发起的更新（T3 的“更新 N 台机器”）：update-main.cjs 的 remoteUpdates 接到 T3 主进程的远程更新流程上。
// 适配层的约定用假的 Effect 和假的更新器测；有官方 app 时（mainSource 是它的 main.cjs）再核对补丁位置、Effect 的名字，
// 并用 T3 真的步骤函数（remoteUpdateFlow.ts）把几种情况走一遍：要能走完，不能卡到 T3 的 20 分钟超时，也不能反复查。
const assert = require("node:assert/strict");

const T3 = "0.1.17"; // 测试里这台机器当前的 T3 版本，和补丁针对的版本无关
const HOST_RELEASE = { version: "0.15.0", t3Version: "0.1.18" }; // 针对更新的 T3
const HOST_ONLY = { version: "0.14.1", t3Version: T3 }; // 只换宿主

// 假的 Effect：effect 是 { run(signal) }，流是 { start(onItem) → stop }，只够跑适配层
const E = {
  sync: (f) => ({ run: async () => f() }),
  promise: (f) => ({ run: (signal = new AbortController().signal) => f(signal) }),
  tryPromise: ({ try: t, catch: c }) => ({ run: () => t().catch((error) => Promise.reject({ failure: c(error) })) }),
  fromNullishOr: (v) => (v == null ? { _tag: "None" } : { _tag: "Some", value: v }),
  callback: (f) => ({
    start(onItem) {
      const ac = new AbortController();
      f({ push: onItem }).run(ac.signal);
      return () => ac.abort();
    },
  }),
  offerUnsafe: (queue, v) => (queue.push(v), true),
};
const run = (effect) => effect.run();
const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * 和 createUpdater 一样的约定：查失败时状态回到查之前、checked: false；正在查、在下时不再查，已下好的只有 refresh 时再查
 * （GitHub 上还是这一版就照旧）；下载失败回到 available。o 里的 latest（GitHub 上的最新版）、checkFails 随时可改，downloadMs 是每次下载要多久。
 */
function fakeUpdater(o = {}) {
  const listeners = new Set();
  let state = { status: "idle", channel: "latest", currentVersion: "0.14.0", availableVersion: null, downloadedVersion: null, downloadPercent: null, checkedAt: null, message: null, errorContext: null, canRetry: false, ...o.state };
  let release = o.release ?? null;
  const calls = { check: 0, download: 0, install: [] };
  const set = (patch) => {
    state = { ...state, ...patch };
    [...listeners].forEach((f) => f());
    return state;
  };
  return {
    o,
    listeners,
    calls,
    state: () => state,
    release: () => release,
    installing: () => false,
    async check({ refresh = false } = {}) {
      calls.check += 1;
      if (state.status === "checking" || state.status === "downloading" || (state.status === "downloaded" && !refresh)) return { checked: true, state };
      const before = state;
      set({ status: "checking" });
      await tick();
      if (o.checkFails) {
        set(before);
        return { checked: false, state: { ...state, message: o.checkFails } };
      }
      if (before.status === "downloaded" && (!o.latest || o.latest.version === release?.version)) return { checked: true, state: set(before) };
      release = o.latest ?? null;
      return { checked: true, state: set(release ? { status: "available", availableVersion: release.version, downloadedVersion: null, canRetry: true } : { status: "up-to-date" }) };
    },
    async download() {
      calls.download += 1;
      if (state.status !== "available") return { accepted: false, completed: false, state };
      set({ status: "downloading", downloadPercent: 0, errorContext: null, message: null });
      await (o.downloadMs ? new Promise((resolve) => setTimeout(resolve, o.downloadMs)) : tick());
      set({ downloadPercent: 40 });
      if (calls.download <= (o.downloadFails ?? 0)) return { accepted: true, completed: false, state: set({ status: "available", downloadPercent: null, errorContext: "download", message: "下载失败（HTTP 404）" }) };
      return { accepted: true, completed: true, state: set({ status: "downloaded", downloadedVersion: release.version, downloadPercent: 100 }) };
    },
    async install(expected) {
      calls.install.push(expected);
      if (state.status !== "downloaded" || expected !== state.downloadedVersion) return { accepted: false, completed: false, state };
      if (o.installFails) return { accepted: true, completed: false, state: { ...set({ errorContext: "install", message: null }), message: o.installFails } };
      return { accepted: true, completed: false, state: set({ message: null, errorContext: null }) };
    },
  };
}

const RUNTIME = { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false };
const updateMain = require("../host/update-main.cjs");
const adapt = (updater, t3 = { configure: "T3 自己的" }) => updateMain.remoteUpdates(t3, updater, { t3Version: T3, runtime: RUNTIME, listeners: updater.listeners }, E);

/**
 * T3 0.1.18 的远程更新流程（main.cjs 里 DesktopRemoteUpdates 的 handleRequest）的简化版：步骤由 flow.nextRemoteDesktopUpdateStep 定（官方 app 里真的），
 * 查、下载另起（晚一拍才开始），没被接受时 250 毫秒后再看，收到变化就重读 getState 再走一步。返回 T3 报给发起机器的结果；2 秒没结果算卡住（实际是等到 20 分钟超时）。
 */
function request(updates, flow, req) {
  const compare = (a, b) => {
    const [x, y] = [a, b].map((v) => v.split(".").map(Number));
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  };
  const behind = (v) => req.targetVersion !== undefined && v !== null && compare(v, req.targetVersion) < 0;
  const result = (async () => {
    updates.t3xTarget?.(req.targetVersion);
    if (req.channel !== undefined) {
      try {
        await run(updates.setChannel(req.channel, { minimumVersion: req.targetVersion }));
      } catch (error) {
        return { outcome: "failed", reason: error.failure.message };
      }
      if (req.targetVersion === (await run(updates.getState)).currentVersion) return { outcome: "up-to-date" };
    }
    const { latest, changes } = await run(updates.subscribe);
    const reason = await run(updates.disabledReason);
    const disabledReason = reason._tag === "Some" ? reason.value : null;
    const attempts = { checks: 0, downloads: 0 };
    return new Promise((resolve) => {
      let done = false;
      let chain = Promise.resolve();
      let stop = () => {};
      const finish = (r) => {
        done = true;
        stop();
        resolve(r);
      };
      const later = () => setTimeout(() => evaluate(), 5);
      const fork = (f) => setImmediate(f); // T3 用 forkScoped 起查、下载：晚一拍才开始，这期间排着的变化照样各走一步
      const step = async (state) => {
        if (done) return;
        let next = flow.nextRemoteDesktopUpdateStep(state, attempts, disabledReason);
        if (next.action === "install" && (await run(updates.isActionActive))) return later();
        if (next.action === "install" && behind(state.downloadedVersion)) next = attempts.checks === 0 ? { action: "check" } : { action: "done", outcome: "failed", reason: `no build of ${req.targetVersion}` };
        if (next.action === "check") {
          attempts.checks += 1;
          fork(() =>
            run(updates.check("remote-update", { allowDowngrade: false })).then((r) => {
              if (!r.checked) (attempts.checks -= 1), later();
              else if (flow.offersNotAppliedVersion(r.state) || behind(r.state.downloadedVersion)) later();
            }),
          );
        } else if (next.action === "download") {
          attempts.downloads += 1;
          fork(() => run(updates.download).then((r) => r.accepted || ((attempts.downloads -= 1), later())));
        } else if (next.action === "install") finish({ outcome: "ready-to-install", version: state.downloadedVersion });
        else if (next.action === "done") finish(req.targetVersion !== undefined && next.outcome === "up-to-date" && behind(state.currentVersion) ? { outcome: "failed", reason: `no build of ${req.targetVersion}` } : { outcome: next.outcome, reason: next.reason });
      };
      const evaluate = () => (chain = chain.then(async () => step(await run(updates.getState))));
      chain = chain.then(() => step(latest));
      stop = changes.start(() => evaluate());
    });
  })();
  return Promise.race([result, new Promise((resolve) => setTimeout(() => resolve({ outcome: "hang" }), 2000).unref())]);
}

/** 新鲜的 update-main.cjs（install 只能调一次），用假的 Electron 调 install。 */
function freshInstall(effect) {
  delete require.cache[require.resolve("../host/update-main.cjs")];
  const updateMain = require("../host/update-main.cjs");
  const electron = {
    ipcMain: { handle() {}, removeHandler() {} },
    app: { on() {}, whenReady: () => new Promise(() => {}), getVersion: () => T3, quit() {} },
    BrowserWindow: { getAllWindows: () => [] },
    net: {},
  };
  updateMain.install(electron, (fn) => fn, "0.14.0", effect);
  delete require.cache[require.resolve("../host/update-main.cjs")];
  return updateMain;
}

module.exports = (test, mainSource) => {
  test("远程更新：按 T3 版本报，只换宿主的、低于要的 T3 版本的新版报“已是最新”", async () => {
    const u = fakeUpdater({ latest: HOST_RELEASE });
    const r = adapt(u);
    let s = await run(r.getState);
    assert.deepEqual([s.status, s.currentVersion, s.channel, s.availableVersion, s.enabled], ["idle", T3, "latest", null, true]);
    assert.deepEqual([s.hostArch, s.releaseNotes, s.omittedReleaseCount], ["arm64", [], 0], "字段要齐（T3 按 DesktopUpdateStateSchema 发出去）");
    assert.equal("t3x" in s, false);
    assert.deepEqual(await run(r.disabledReason), { _tag: "None" }, "不报“已关闭”");
    assert.equal(r.configure, "T3 自己的", "没换的成员照用 T3 的");
    assert.equal((await run(r.check())).state.availableVersion, "0.1.18", "可用版本是新宿主针对的 T3 版本");
    r.t3xTarget("0.1.19"); // 这次要的 T3 版本，T3 每个请求开头交过来（lib/patch-server.cjs 的 REMOTE_UPDATES）
    s = await run(r.getState);
    assert.deepEqual([s.status, s.availableVersion], ["up-to-date", null], "低于这次要的 T3 版本：不报，免得下完才说没有");
    r.t3xTarget("0.1.18");
    await run(r.download);
    s = await run(r.getState);
    assert.deepEqual([s.status, s.downloadedVersion, s.downloadPercent], ["downloaded", "0.1.18", 100]);

    const only = fakeUpdater({ state: { status: "downloaded", downloadedVersion: "0.14.1", availableVersion: "0.14.1" }, release: HOST_ONLY });
    s = await run(adapt(only).getState);
    assert.deepEqual([s.status, s.availableVersion, s.downloadedVersion], ["up-to-date", null, null], "只换宿主的新版在本机的更新按钮里装");
  });

  test("远程更新：查失败报 error（不让 T3 反复重查），本机再有动作时作废；该推时才补推", async () => {
    const u = fakeUpdater({ checkFails: "GitHub 暂时不让访问了（429）" });
    const r = adapt(u);
    let c = await run(r.check());
    assert.deepEqual([c.checked, c.state.status, c.state.errorContext, c.state.message], [true, "error", "check", "GitHub 暂时不让访问了（429）"]);
    assert.equal(u.state().status, "idle", "本机的更新按钮不受影响");
    u.o.checkFails = null;
    u.o.latest = HOST_RELEASE;
    await u.check(); // 本机查到了
    assert.deepEqual([(await run(r.getState)).status, (await run(r.getState)).errorContext], ["available", null], "远程上次查失败的原因作废");

    // 更新器不查（正在下载）、什么都没推：补推一次，不然 T3 一直等
    const busy = fakeUpdater({ state: { status: "downloading", downloadPercent: 10 }, release: HOST_RELEASE });
    const r2 = adapt(busy);
    let { changes } = await run(r2.subscribe);
    let seen = [];
    let stop = changes.start((v) => seen.push(v));
    await run(r2.check());
    assert.equal(seen.length, 1);
    stop();
    assert.equal(busy.listeners.size, 1, "流停了就摘掉回调（剩适配层自己的一个）");

    // 更新器推过 available：不再补推同样的（T3 会为两次 available 各起一次下载）；查到“已是最新”时“正在查”要收尾
    const fresh = fakeUpdater({ latest: HOST_RELEASE });
    const r3 = adapt(fresh);
    ({ changes } = await run(r3.subscribe));
    seen = [];
    stop = changes.start((v) => seen.push(v.status));
    await run(r3.check());
    assert.deepEqual(seen, ["checking", "available"]);
    const none = fakeUpdater();
    const r4 = adapt(none);
    ({ changes } = await run(r4.subscribe));
    seen = [];
    stop = changes.start((v) => seen.push(v.status));
    await run(r4.check());
    assert.equal(seen.at(-1), "up-to-date");
    stop();
  });

  test("远程更新：订阅和流开始之间的变化不丢，没跑的流不留回调", async () => {
    const u = fakeUpdater({ latest: HOST_RELEASE });
    const r = adapt(u);
    const { latest, changes } = await run(r.subscribe);
    assert.equal(latest.status, "idle");
    await u.check(); // 订阅后、流开始前变了
    const seen = [];
    const stop = changes.start((v) => seen.push(v));
    assert.equal(seen.length, 1, "流一开始就推一次");
    assert.equal(seen[0].availableVersion, "0.1.18");
    stop();
    await run(r.subscribe); // 流没被跑（T3 第一步就走完了）
    assert.equal(u.listeners.size, 1, "只剩适配层自己的一个");

    // 更新器推了、远程状态没变（比如本机换通道）：不推，T3 每收到一次都再走一步，同样的 available 会多起下载
    const same = fakeUpdater({ latest: HOST_RELEASE });
    const sub = await run(adapt(same).subscribe);
    const got = [];
    const stop2 = sub.changes.start((v) => got.push(v.status));
    [...same.listeners].forEach((f) => f());
    assert.deepEqual(got, []);
    await same.check();
    assert.deepEqual(got, ["checking", "available"]);
    stop2();
  });

  test("远程更新：只有正式版、只装下好的那一版、装不上时报原因", async () => {
    const u = fakeUpdater({ latest: HOST_RELEASE, installFails: "更新器没有起来（1）" });
    const r = adapt(u);
    await assert.rejects(run(r.setChannel("nightly", {})), (e) => /只有正式版/.test(e.failure.message));
    assert.equal((await run(r.setChannel("latest", {}))).currentVersion, T3);
    await run(r.check());
    await run(r.download);
    assert.equal((await run(r.installPrepared("0.1.19"))).accepted, false);
    assert.deepEqual(u.calls.install, [], "版本对不上不装");
    const i = await run(r.installPrepared("0.1.18"));
    assert.deepEqual(u.calls.install, ["0.15.0"], "按宿主的版本号装");
    assert.deepEqual([i.accepted, i.failed, i.state.errorContext, i.state.message], [true, true, "install", "更新器没有起来（1）"]);
  });

  test("远程更新：只在被宿主关掉自动更新时放开；Effect 的函数不全、管理员关掉更新或指定了更新源时照 T3 的", () => {
    const t3 = { getState: "T3 的" };
    const missing = freshInstall({ ...E, callback: undefined });
    assert.equal(missing.remoteReady(missing.ENV_DISABLED), false);
    assert.equal(missing.remote(t3), t3);
    const ok = freshInstall(E);
    assert.equal(ok.remote(t3), t3, "T3 问过能不能之前不接");
    assert.equal(ok.remoteReady("Updates are turned off on this machine."), false, "管理员关掉的");
    assert.equal(ok.remote(t3), t3);
    assert.equal(ok.remoteReady(ok.ENV_DISABLED, "https://updates.example.com/t3"), false, "管理员指定了更新源");
    assert.equal(ok.remote(t3), t3);
    assert.equal(ok.remoteReady(ok.ENV_DISABLED, undefined), true);
    assert.notEqual(ok.remote(t3).getState, "T3 的");
    assert.equal(ok.remoteReady(null), true);
  });

  if (!mainSource) return;

  test(`远程更新：${T3} 的 main.cjs 里补丁位置、Effect 的名字、远程流程用到的成员都对得上`, () => {
    const { mainServerPatch, REMOTE_UPDATES, MAIN_EFFECT } = require("../lib/patch-server.cjs");
    const out = mainServerPatch.apply(mainSource);
    for (const [, replacement, label] of REMOTE_UPDATES) assert.equal(out.split(replacement).length, 2, label);
    // 补丁里用到的 policy（管理员策略）、request.targetVersion 在原文的那个位置都有
    const near = (anchor, text) => mainSource.slice(mainSource.indexOf(anchor) - 1500, mainSource.indexOf(anchor)).includes(text);
    assert(near(REMOTE_UPDATES[0][0], "else if (policy.feedUrl !== void 0) yield* electronUpdater.setFeedURL"), "canInstallUpdates 那里没有 policy 了");
    assert(near(REMOTE_UPDATES[2][0], "const handleRequest = (request) => scoped(gen(function* () {"), "要的版本那处不在 handleRequest 开头了");
    assert(mainSource.includes("updates.setChannel(request.channel, { minimumVersion: request.targetVersion })"), "请求里要的版本不叫 targetVersion 了");
    // 后台按启动时的 canInstallUpdates 报 desktopAppUpdate（别的机器据此决定跳不跳过），而它在远程流程开始前、后台启动前设好
    assert.match(mainSource, /desktopAppUpdate: yield\* get\$\d+\(desktopState\.canInstallUpdates\)/);
    assert(/yield\* updates\.configure;\n\tyield\* listen;\n\tyield\* listen\$1;\n[^]*?startLocalBackend/.test(mainSource), "启动顺序变了：canInstallUpdates 要在后台启动前设好");
    assert(mainSource.includes(`if (args.disabledByEnv) return ${JSON.stringify(require("../host/update-main.cjs").ENV_DISABLED)};`), "T3 关掉自动更新的原因变了");
    for (const [key, [mod, name]] of Object.entries(MAIN_EFFECT)) {
      const at = mainSource.search(new RegExp(`^// .*/effect/dist/${mod}\\.js$`, "m"));
      assert(at >= 0, `main.cjs 里没有 effect 的 ${mod} 模块`);
      const names = /^var ([^;]+);$/m.exec(mainSource.slice(at))[1].split(", ");
      assert(names.includes(name), `${mod} 模块的导出里没有 ${name}（适配层的 ${key}）`);
    }
    // 远程流程用到的 updates 成员都要是适配层换过的
    const start = mainSource.indexOf(REMOTE_UPDATES[1][0]);
    const body = mainSource.slice(start, mainSource.indexOf("\n});\n", start));
    const used = new Set([...body.matchAll(/\bupdates\.(\w+)/g)].map((m) => m[1]));
    const ours = Object.keys(adapt(fakeUpdater(), {}));
    assert.deepEqual([...used].filter((k) => !ours.includes(k)), [], "远程流程用了适配层没换的成员");
    // 更新重启的标记：文件名、内容的格式和 T3 一致（update-main.cjs 的 writeRestartMarkers）
    assert(mainSource.includes('DESKTOP_UPDATE_RESTART_MARKER_FILE = "desktop-update-restart";') && mainSource.includes('DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE = "desktop-update-in-progress";'));
    assert(mainSource.includes("const updateRestartMarkerDir = environment.path.join(environment.baseDir, \"runtime\");"));
    assert(/encodeUpdateMarker = encodeEffect\(fromJsonString\(Struct\(\{\n\t\tstartedAt: Number\$1,\n\t\texpiresAt: Number\$1\n\t\}\)\)\)/.test(mainSource));
  });

  test(`远程更新：用 ${T3} 真的步骤函数走一遍，都能走完`, async () => {
    const from = mainSource.indexOf("// src/updates/remoteUpdateFlow.ts");
    const flow = new Function(`${mainSource.slice(from, mainSource.indexOf("// src/updates/DesktopRemoteUpdates.ts", from))}\nreturn { nextRemoteDesktopUpdateStep, offersNotAppliedVersion };`)();
    const req = { targetVersion: "0.1.18", channel: "latest" };

    let u = fakeUpdater({ latest: HOST_RELEASE });
    assert.deepEqual(await request(adapt(u), flow, req), { outcome: "ready-to-install", version: "0.1.18" });
    assert.deepEqual([u.calls.check, u.calls.download], [1, 1]);

    u = fakeUpdater({ latest: HOST_ONLY });
    assert.deepEqual(await request(adapt(u), flow, req), { outcome: "failed", reason: "no build of 0.1.18" }, "宿主还没适配要的 T3 版本");
    assert.equal(u.calls.download, 0, "不为只换宿主的新版下载");

    u = fakeUpdater({ latest: HOST_RELEASE });
    assert.deepEqual(await request(adapt(u), flow, { targetVersion: "0.1.19", channel: "latest" }), { outcome: "failed", reason: "no build of 0.1.19" });
    assert.equal(u.calls.download, 0, "新宿主针对的 T3 版本低于要的：不下");

    // 下好的低于要的版本，GitHub 上已经有针对要的版本的新宿主：重查、换成新的
    u = fakeUpdater({ state: { status: "downloaded", downloadedVersion: "0.15.0" }, release: HOST_RELEASE, latest: { version: "0.16.0", t3Version: "0.1.19" } });
    assert.deepEqual(await request(adapt(u), flow, { targetVersion: "0.1.19", channel: "latest" }), { outcome: "ready-to-install", version: "0.1.19" });
    assert.equal(u.calls.download, 1);

    u = fakeUpdater({ state: { status: "downloaded", downloadedVersion: "0.14.1" }, release: HOST_ONLY, latest: HOST_ONLY });
    assert.equal((await request(adapt(u), flow, req)).outcome, "failed", "已经下好只换宿主的新版、GitHub 上没有更新的：要走完");

    u = fakeUpdater({ checkFails: "GitHub 暂时不让访问了（429）" });
    assert.deepEqual(await request(adapt(u), flow, req), { outcome: "failed", reason: "GitHub 暂时不让访问了（429）" });
    assert.equal(u.calls.check, 1, "查失败不反复查");

    u = fakeUpdater({ latest: HOST_RELEASE, downloadFails: 3 });
    assert.deepEqual(await request(adapt(u), flow, req), { outcome: "failed", reason: "下载失败（HTTP 404）" });
    assert.equal(u.calls.download, 3, "和 T3 一样下三次");

    u = fakeUpdater({ latest: HOST_RELEASE, downloadFails: 1 });
    assert.equal((await request(adapt(u), flow, req)).outcome, "ready-to-install", "下载失败一次后重下成功");

    // 普通的批量更新不带 channel（只有换通道时带）：照样按要的版本报，上一次要的版本不留到这一次
    u = fakeUpdater({ latest: HOST_RELEASE });
    const same = adapt(u);
    assert.deepEqual(await request(same, flow, { targetVersion: "0.1.19" }), { outcome: "failed", reason: "no build of 0.1.19" });
    assert.equal(u.calls.download, 0, "不带 channel 也不白下");
    assert.equal((await request(same, flow, { targetVersion: "0.1.18" })).outcome, "ready-to-install");
    u = fakeUpdater({ state: { status: "downloaded", downloadedVersion: "0.15.0" }, release: HOST_RELEASE, latest: { version: "0.16.0", t3Version: "0.1.19" } });
    assert.deepEqual(await request(adapt(u), flow, { targetVersion: "0.1.19" }), { outcome: "ready-to-install", version: "0.1.19" }, "下好的低于要的版本：重查换成新的");

    // 本机正在下低于要的版本的宿主时 GitHub 上有了针对要的版本的：等它下完再重查、换成新的，不报“没有这一版”
    u = fakeUpdater({ latest: HOST_RELEASE, downloadMs: 100 });
    await u.check();
    u.o.latest = { version: "0.16.0", t3Version: "0.1.19" };
    const busy = adapt(u);
    const local = u.download();
    assert.deepEqual(await request(busy, flow, { targetVersion: "0.1.19" }), { outcome: "ready-to-install", version: "0.1.19" });
    await local;

    // 真的更新器下载马上失败（Windows 上找不到官方版）：也要下满三次，T3 不能把一次失败数成两次
    const listeners = new Set();
    let downloads = 0;
    const deps = {
      fetch: async () => new Response(JSON.stringify({ version: "0.15.0", t3Version: "0.1.18" })),
      resolveLatest: async () => ({ repoId: 1471226568, owner: "ZiHao256", repo: "t3code-extensions", ref: "v0.15.0", sha: "a".repeat(40) }),
      repoPage: async (owner, repo) => ({ repoId: 1471226568, owner, repo }),
      ...{ home: "/t3x-test-no-home", arch: "x64", official: null, platform: "win32" },
    };
    const emit = (s) => ((downloads += s.status === "downloading" ? 1 : 0), [...listeners].forEach((f) => f()));
    const real = updateMain.createUpdater({ version: "0.14.0", runtime: RUNTIME, deps: () => deps, emit });
    const realRemote = updateMain.remoteUpdates({}, real, { t3Version: T3, runtime: RUNTIME, listeners }, E);
    await real.check();
    const failing = real.download();
    await tick();
    assert.equal(real.state().status, "downloading", "马上失败时“在下”也要停一会儿：T3 处理排着的变化时还看到 available，会多起下载、把一次失败数成两次");
    await failing;
    downloads = 0;
    assert.deepEqual(await request(realRemote, flow, { targetVersion: "0.1.18" }), { outcome: "failed", reason: "找不到官方 T3 Code，没法自动更新" });
    assert.equal(downloads, 3);

    assert.deepEqual(await request(adapt(fakeUpdater()), flow, { targetVersion: T3, channel: "latest" }), { outcome: "up-to-date" });
    assert.match((await request(adapt(fakeUpdater()), flow, { targetVersion: "0.1.18", channel: "nightly" })).reason, /只有正式版/);
  });
};
