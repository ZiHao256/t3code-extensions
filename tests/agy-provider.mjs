// 用官方 app 里真的 Antigravity provider（打过补丁的 T3 后台模块）跑额度来源的接法。由 verify.cjs 起子进程调用：
//   node tests/agy-provider.mjs <补丁后的 server-*.mjs，末尾加了测试用的导出> <同目录的 Schema-*.mjs>
// provider 的读取（probeUsage）是假的，它等的 Promise 由这里决定什么时候兑现；driver 里包的那层（AGY_DRIVER_PROBE）用 T3 的 Effect 单独跑。
import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import path from "node:path";

const [serverFile, schemaFile] = process.argv.slice(2);
// T3 后台模块顶层 require 了一个原生包，这里用不到
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === "@ff-labs/fff-node" ? {} : load.call(this, id, ...rest);
};
const T = await import(serverFile);
const runPromise = (await import(schemaFile))[/\brunPromise as ([\w$]+)[,}]/.exec(fs.readFileSync(schemaFile, "utf8"))[1]];
const { AGY_DRIVER_PROBE } = createRequire(import.meta.url)("../lib/patch-server.cjs");

const { gen, sync, promise, succeed, suspend, option, orElseSucceed, fail, sleep, scoped, provideService, forkIn, runForEach, scope, empty } = T.t3xTest;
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

const program = (enabled) =>
  gen(function* () {
    const s = yield* scope;
    const state = { reads: [], clears: 0, published: [] };
    // 读取：每次调用记下一个待兑现的 resolve
    const probeUsage = promise(() => new Promise((resolve) => state.reads.push(resolve)));
    const provider = yield* T.t3xTest.makeAntigravityProvider({ enabled }, {
      auth: { type: "oauth-personal", label: "Google account" },
      stampIdentity: (draft) => succeed(draft),
      probe: succeed({ agentInfo: { version: "1" } }),
      supportsTextGeneration: succeed(false),
      probeUsage,
      clearUsage: sync(() => void state.clears++),
    });
    yield* runForEach(provider.snapshot.streamChanges, (snapshot) => sync(() => state.published.push(snapshot))).pipe(forkIn(s, { startImmediately: true }));
    const flush = sleep("40 millis");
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

// driver 里包的那层：有扩展接手、已登录时交给扩展读；否则照 T3 自己读。读的时候来源换了（readUsage 返回 null）就按现在的来源再读
{
  const T3_RESULT = { checkedAt: at(0), windows: [], unavailable: { reason: "unsupported", message: "T3 自己读的" } };
  const probeWith = ({ server, authMethod = "oauth-personal", token = true, installed = true }) => {
    const calls = { t3: 0, exists: [] };
    const scopeVars = {
      gen, promise, option, suspend, orElseSucceed,
      usage: { probe: sync(() => (calls.t3++, T3_RESULT)) },
      auth: { authMethod },
      fileSystem: { exists: (file) => sync(() => (calls.exists.push(file), token)) },
      path,
      profileDirectory: "/profiles/agy-1",
      installation: { resolve: () => (installed ? succeed({ executablePath: "/bin/agy" }) : fail({ _tag: "NotInstalled" })) },
      settings: { binaryPath: "" },
      processEnvironment: { PATH: "/bin" },
      instanceId: "agy-1",
    };
    globalThis.__t3xServer = server;
    const probe = new Function(...Object.keys(scopeVars), `${AGY_DRIVER_PROBE}\nreturn t3xUsageProbe;`)(...Object.values(scopeVars));
    return { probe, calls };
  };
  const extension = (results) => {
    const reads = [];
    return { reads, hasSource: async () => true, readUsage: async (driver, ctx) => (reads.push({ driver, ctx }), results.shift()) };
  };
  const EXT = { checkedAt: at(1), windows: [{ id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 5 }] };

  for (const [name, opts] of [
    ["没有宿主", { server: undefined }],
    ["没有扩展接手", { server: { hasSource: async () => false } }],
    ["不是 Google 登录", { server: extension([EXT]), authMethod: "api-key" }],
    ["还没登录", { server: extension([EXT]), token: false }],
  ]) {
    const { probe, calls } = probeWith(opts);
    assert.deepEqual(await runPromise(probe), T3_RESULT, `${name}：照 T3 自己读`);
    assert.equal(calls.t3, 1, name);
    if (opts.server?.reads) assert.equal(opts.server.reads.length, 0, `${name}：不调用扩展`);
  }

  const server = extension([EXT]);
  const { probe, calls } = probeWith({ server });
  assert.deepEqual(await runPromise(probe), EXT, "有扩展接手、已登录：交给扩展读");
  assert.equal(calls.t3, 0, "不跑 T3 自己的读取");
  assert.deepEqual(calls.exists, ["/profiles/agy-1/antigravity-acp/antigravity-oauth-token"], "按 T3 认登录的 token 文件判断");
  assert.deepEqual(server.reads, [{ driver: "antigravity", ctx: { instanceId: "agy-1", profileDirectory: "/profiles/agy-1", authMethod: "oauth-personal", executablePath: "/bin/agy", environment: { PATH: "/bin" } } }]);

  const missing = extension([EXT]);
  await runPromise(probeWith({ server: missing, installed: false }).probe);
  assert.equal(missing.reads[0].ctx.executablePath, undefined, "找不到 CLI 时也交给扩展（由它报原因）");

  const changed = extension([null, EXT]);
  assert.deepEqual(await runPromise(probeWith({ server: changed }).probe), EXT, "来源换了按现在的来源再读");
  assert.equal(changed.reads.length, 2);
}

console.log("ok");
