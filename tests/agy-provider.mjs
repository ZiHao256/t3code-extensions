// 用官方 app 里真的 Antigravity provider（打过补丁的 T3 后台模块）跑额度来源的接法。由 verify.cjs 起子进程调用：
//   node tests/agy-provider.mjs <补丁后的 server-*.mjs，末尾加了测试用的导出> <同目录的 Schema-*.mjs> <同目录的 Stream-*.mjs> <它导出 runForEach 用的名字>
// provider 的读取（probeUsage）是假的，它等的 Promise 由这里决定什么时候兑现；driver 里包的那层（AGY_DRIVER_PROBE）用 T3 的 Effect 单独跑。
// 0.1.15 的后台模块压缩过：Effect 函数从 Effect 命名空间对象（Schema 模块导出的 { gen, promise, … }）按公开名字取，
// AGY_DRIVER_PROBE 里的压缩名字按 patch-server.cjs 的 EFFECT / DRIVER_LOCALS 两张表喂进去。
import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import path from "node:path";

const [serverFile, schemaFile, streamFile, runForEachName] = process.argv.slice(2);
// T3 后台模块顶层 require 了一个原生包，这里用不到
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === "@ff-labs/fff-node" ? {} : load.call(this, id, ...rest);
};
const T = await import(serverFile);
const Effect = Object.values(await import(schemaFile)).find((v) => v && typeof v === "object" && ["gen", "promise", "forkIn", "runPromise"].every((k) => typeof v[k] === "function"));
assert(Effect, "Schema 模块里没有 Effect 命名空间对象");
const { AGY_DRIVER_PROBE, EFFECT, DRIVER_LOCALS } = createRequire(import.meta.url)("../lib/patch-server.cjs");

const { gen, sync, promise, succeed, option, orElseSucceed, fail, scoped, provideService, forkIn, scope, runPromise } = Effect;
const { empty } = T.t3xTest;
const runForEach = (await import(streamFile))[runForEachName];
assert.equal(typeof runForEach, "function", "Stream 模块里没有 runForEach");
const host = {
  settings: { get: succeed({ backgroundActivityProfile: "custom", backgroundActivity: { profile: "custom", baseProfile: "balanced", overrides: { providerHealthRefreshInterval: "0 seconds" } } }), subscribe: succeed(empty) },
  shouldRunBackgroundWork: () => succeed(false),
  awaitServerReady: promise(() => new Promise(() => {})), // 不自动做第一次检查，由这里调 refresh
};
const at = (minutes) => new Date(Date.UTC(2026, 11, 6, 0, minutes)).toISOString();
const usage = (gemini, minutes) => ({ checkedAt: at(minutes), windows: [{ id: "3p-5h", kind: "session", label: "3p", usedPercent: 100 }, { id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: gemini }] });
const session = (models) => ({
  initializeResult: { agentInfo: { version: "1" } },
  sessionSetupResult: { configOptions: [{ id: "model", type: "select", currentValue: models[0], options: models.map((value) => ({ value, name: value })) }] },
});

// 宿主的来源：bump() 相当于后台扩展启用、停用、升级或换读取方式
const sources = { version: 0, waiters: [] };
const bump = () => {
  sources.version += 1;
  for (const resolve of sources.waiters.splice(0)) resolve();
};
globalThis.__t3xServer = {
  sourcesVersion: () => sources.version,
  whenSourcesChange: (v, signal) => (v !== sources.version ? Promise.resolve() : new Promise((resolve) => (sources.waiters.push(resolve), signal?.addEventListener?.("abort", resolve, { once: true })))),
};

const program = (enabled, usageAccess = true) =>
  gen(function* () {
    const s = yield* scope;
    const state = { reads: [], clears: 0, published: [] };
    // 读取：每次调用记下一个待兑现的 resolve
    const probeUsage = promise(() => new Promise((resolve) => state.reads.push(resolve)));
    const provider = yield* T.t3xTest.makeAntigravityProvider({ enabled }, {
      auth: { type: "oauth-personal", label: "Google account" },
      usageAccess: succeed(usageAccess), // 0.1.15：用户允许读额度时 T3 才调 probeUsage
      stampIdentity: (draft) => succeed(draft),
      probe: succeed({ agentInfo: { version: "1" } }),
      supportsTextGeneration: succeed(false),
      probeUsage,
      clearUsage: sync(() => void state.clears++),
    });
    // 订阅 provider 发布出去的快照（额度面板看到的就是这些）
    yield* runForEach(provider.snapshot.streamChanges, (snapshot) => sync(() => state.published.push(snapshot))).pipe(forkIn(s, { startImmediately: true }));
    const flush = promise(() => new Promise((resolve) => setTimeout(resolve, 40)));
    const last = () => state.published.at(-1);
    const windows = (snapshot) => Object.fromEntries((snapshot?.usageLimits?.windows ?? []).map((w) => [w.id, { used: w.usedPercent, modelIds: w.modelIds }]));
    return { provider, state, flush, last, windows };
  });

const run = (fn) => runPromise(scoped(gen(fn).pipe(provideService(T.t3xTest.ProviderHost, host))));

await run(function* () {
  const { provider, state, flush, last, windows } = yield* program(true);

  // T3 自己的流程：健康检查通过后读，读到的发布出去（补丁不改 modelIds，额度池和模型家族由 T3 自己对）
  yield* provider.snapshot.refresh;
  yield* flush;
  assert.equal(state.reads.length, 1, "健康检查通过后读一次");
  state.reads[0](usage(40, 1));
  yield* flush;
  assert.deepEqual(windows(last()), { "3p-5h": { used: 100, modelIds: undefined }, "gemini-weekly": { used: 40, modelIds: undefined } }, "读到的发布出去");
  yield* provider.onSessionStarted(session(["gemini-1", "claude-1"]));
  yield* flush;
  const readsBefore = state.reads.length;
  assert.equal(readsBefore, 1, "已经有额度时会话启动不再读");

  // 来源变了：不等 T3 的读取间隔马上重读，新结果发布出去
  bump();
  yield* flush;
  assert.equal(state.reads.length, readsBefore + 1, "来源变了马上重读");
  assert.equal(state.clears, 1, "重读前照 T3 的 resetUsage 清一次");
  state.reads.at(-1)(usage(10, 2));
  yield* flush;
  assert.equal(windows(last())["gemini-weekly"].used, 10);

  // 读的时候来源又变了：正在读的作废（被 resetUsage 打断），按新的来源再读，只发布新的
  bump();
  yield* flush;
  const stale = state.reads.at(-1);
  bump();
  yield* flush;
  assert.notEqual(state.reads.at(-1), stale, "又变了就再读一次");
  stale(usage(99, 3));
  yield* flush;
  assert.equal(windows(last())["gemini-weekly"].used, 10, "作废的读取结果不发布");
  state.reads.at(-1)(usage(20, 4));
  yield* flush;
  assert.equal(windows(last())["gemini-weekly"].used, 20, "新来源的结果发布出去");
});

// 停用的实例：来源变了也不读
await run(function* () {
  const { state, flush } = yield* program(false);
  bump();
  yield* flush;
  assert.equal(state.reads.length, 0, "停用的实例不读");
});

// 0.1.15：用户没允许读额度时，健康检查和来源变了都不读（扩展登记的 read 也就不会被调用），面板提示要授权
await run(function* () {
  const { provider, state, flush, last } = yield* program(true, false);
  yield* provider.snapshot.refresh;
  yield* flush;
  bump();
  yield* flush;
  assert.equal(state.reads.length, 0, "没允许读额度时不读");
  assert.equal(last()?.usageLimits?.needsUsageAccess, true, "面板提示要授权");
});

// driver 里包的那层：有扩展接手、已登录时交给扩展读；否则照 T3 自己读。读的时候来源换了（readUsage 返回 null）就按现在的来源再读。
// 登录文件照 T3 0.1.17 的规则选（unified 登录交给 T3），读之前删掉 0.1.16 留下的登录副本，读完登录文件变了就重读一次
{
  const T3_RESULT = { checkedAt: at(0), windows: [], unavailable: { reason: "unsupported", message: "T3 自己读的" } };
  const ACP = "/profiles/agy-1/antigravity-acp";
  const TOKEN = `${ACP}/antigravity-oauth-token`;
  const LEGACY = "/profiles/agy-1/usage-home/.gemini/antigravity-cli/antigravity-oauth-token";
  const probeWith = ({ server, authMethod = "oauth-personal", files = { [TOKEN]: "token-a" }, env = { PATH: "/bin" }, installed = true }) => {
    const calls = { t3: 0, removed: [] };
    const byName = {
      gen, promise, option, orElseSucceed,
      usage: { probe: sync(() => (calls.t3++, T3_RESULT)) },
      auth: { authMethod },
      fileSystem: {
        exists: (file) => sync(() => file in files),
        readFileString: (file) => (file in files ? sync(() => files[file]) : fail({ _tag: "NotFound" })),
        remove: (file, opts) => sync(() => (assert.deepEqual(opts, { force: true }), calls.removed.push(file), delete files[file])),
      },
      path,
      profileDirectory: "/profiles/agy-1",
      installation: { resolve: () => (installed ? succeed({ executablePath: "/bin/agy" }) : fail({ _tag: "NotInstalled" })) },
      settings: { binaryPath: "" },
      processEnvironment: env,
      instanceId: "agy-1",
    };
    // 按两张表换成压缩名字；AGY_DRIVER_PROBE 是 let 声明链里的一项（末尾带逗号），单独跑时补成一条 let 语句
    const names = { ...EFFECT, ...DRIVER_LOCALS };
    for (const k of Object.keys(byName)) assert.match(names[k] ?? "", /^[\w$]+$/, `两张表里没有 ${k}`);
    const scopeVars = Object.fromEntries(Object.entries(byName).map(([k, v]) => [names[k], v]));
    assert.equal(Object.keys(scopeVars).length, Object.keys(byName).length, "两张表里有重名");
    globalThis.__t3xServer = server;
    const probe = new Function(...Object.keys(scopeVars), `let ${AGY_DRIVER_PROBE.replace(/,$/, "")};\nreturn t3xUsageProbe;`)(...Object.values(scopeVars));
    return { probe, calls };
  };
  // results 里的函数在读的时候调用（模拟读到一半登录文件被换掉）
  const extension = (results) => {
    const reads = [];
    return { reads, hasSource: async () => true, readUsage: async (driver, ctx) => (reads.push({ driver, ctx }), typeof results[0] === "function" ? results.shift()() : results.shift()) };
  };
  const EXT = { checkedAt: at(1), windows: [{ id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 5 }] };
  const EXT2 = { checkedAt: at(2), windows: [{ id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 60 }] };
  const UNIFIED = { [TOKEN]: "token-a", [`${ACP}/antigravity-oauth-token-unified-session`]: "" };

  for (const [name, opts] of [
    ["没有宿主", { server: undefined }],
    ["没有扩展接手", { server: { hasSource: async () => false } }],
    ["不是 Google 登录", { server: extension([EXT]), authMethod: "api-key" }],
    ["还没登录", { server: extension([EXT]), files: {} }],
    ["unified 登录（T3 默认开着，用 -unified 那份）", { server: extension([EXT]), files: { ...UNIFIED } }],
    ["unified 登录（AGY_UNIFIED_LOGIN=On）", { server: extension([EXT]), files: { ...UNIFIED }, env: { AGY_UNIFIED_LOGIN: " On " } }],
  ]) {
    const { probe, calls } = probeWith(opts);
    assert.deepEqual(await runPromise(probe), T3_RESULT, `${name}：照 T3 自己读`);
    assert.equal(calls.t3, 1, name);
    if (opts.server?.reads) assert.equal(opts.server.reads.length, 0, `${name}：不调用扩展`);
  }

  const server = extension([EXT]);
  const files = { [TOKEN]: "token-a", [LEGACY]: "old copy" };
  const { probe, calls } = probeWith({ server, files });
  assert.deepEqual(await runPromise(probe), EXT, "有扩展接手、已登录：交给扩展读");
  assert.equal(calls.t3, 0, "不跑 T3 自己的读取");
  assert.deepEqual(calls.removed, [LEGACY], "照 T3 删掉 0.1.16 留在 usage-home 里的登录副本");
  assert(!(LEGACY in files) && files[TOKEN] === "token-a", "只删副本，不碰登录文件");
  assert.deepEqual(server.reads, [{ driver: "antigravity", ctx: { instanceId: "agy-1", profileDirectory: "/profiles/agy-1", authMethod: "oauth-personal", executablePath: "/bin/agy", environment: { PATH: "/bin" } } }]);

  const off = extension([EXT]);
  assert.deepEqual(await runPromise(probeWith({ server: off, files: { ...UNIFIED }, env: { AGY_UNIFIED_LOGIN: "0" } }).probe), EXT, "关掉 unified 登录时照常交给扩展");

  const missing = extension([EXT]);
  await runPromise(probeWith({ server: missing, installed: false }).probe);
  assert.equal(missing.reads[0].ctx.executablePath, undefined, "找不到 CLI 时也交给扩展（由它报原因）");

  const changed = extension([null, EXT]);
  assert.deepEqual(await runPromise(probeWith({ server: changed }).probe), EXT, "来源换了按现在的来源再读");
  assert.equal(changed.reads.length, 2);

  // 读到一半登录文件换了（换账号，两份登录都拿不到邮箱时 provider 分不出来）：丢掉这次结果重读一次
  const swapFiles = { [TOKEN]: "token-a" };
  const swapped = extension([() => ((swapFiles[TOKEN] = "token-b"), EXT), EXT2]);
  assert.deepEqual(await runPromise(probeWith({ server: swapped, files: swapFiles }).probe), EXT2, "登录文件变了用重读的结果");
  assert.equal(swapped.reads.length, 2);
  const keepsChanging = { [TOKEN]: "token-a" };
  const twice = extension([() => ((keepsChanging[TOKEN] = "token-b"), EXT), () => ((keepsChanging[TOKEN] = "token-c"), EXT2), EXT]);
  assert.deepEqual(await runPromise(probeWith({ server: twice, files: keepsChanging }).probe), EXT2, "只重读一次：第二次又变了用第二次的结果");
  assert.equal(twice.reads.length, 2);
  const signedOut = { [TOKEN]: "token-a" };
  const gone = extension([() => (delete signedOut[TOKEN], EXT), EXT2]);
  await runPromise(probeWith({ server: gone, files: signedOut }).probe);
  assert.equal(gone.reads.length, 1, "读完登录文件没了（退出登录）：重读时算没登录，交给 T3");
}

console.log("ok");
