"use strict";
// apiVersion 11：host.agent 的 useLimits / useEnvironments / useProviders / useLastReply，host.ui 的 ProjectIcon / ProviderIcon。
// 额度用官方 app 里 T3 自己的函数算（t3 是 ownerWindow 模块的导出，替身加载），没有官方 app 时跳过那几项。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { runtime } = require("../lib/build.cjs");

const ROOT = path.join(__dirname, "..");
const NOW = Date.UTC(2026, 11, 26, 4);
const at = (min) => new Date(NOW + min * 60_000).toISOString();

/** agent.js、usage.js、limits.js、icons.js 拼起来求值：atom 就是一个 { value }。 */
function load({ limits = {}, chat = null, projects = [], clientSettings = {} } = {}) {
  const src = ["agent.js", "usage.js", "limits.js", "icons.js"].map((f) => fs.readFileSync(path.join(ROOT, "host", f), "utf8")).join("\n");
  const environments = { presentationsAtom: {}, providersByEnvironmentAtom: {}, presentationsWithProvidersAtom: {} };
  const settings = {};
  const asked = [];
  const React = { useMemo: (fn) => fn(), useCallback: (fn) => fn, useRef: (v) => ({ current: v }), useReducer: () => [0, () => {}], useEffect() {}, useSyncExternalStore: (_, get) => get(), createElement: (type, props, ...children) => ({ type, props, children }) };
  const bind = {
    agent: { useProjects: () => projects, useThreads: () => [] },
    atoms: { registry: { get: (a) => a.value, subscribe: () => () => {} }, server: { settingsValueAtom: (env) => (settings[env] ??= {}) }, t3: { environments, threadState: (env, id) => (asked.push([env, id]), environments[`${env}:${id}`] ?? {}) } },
    icons: { Project: "T3Project", Provider: "T3Provider" },
    usageProviders: { codex: { label: "Codex", color: "#10a37f", driverKind: "codex" } },
    limits: { drivers: new Map([["codex", { label: "Codex" }]]), useClientSettings: (pick) => pick(clientSettings), ...limits },
  };
  const names = ["agentApi", "ProjectIcon", "ProviderIcon"];
  const api = new Function("bind", "React", "h", "L", "useLang", "Guard", "lastChat", "serverBridge", "subscribeChat", `${src}\nreturn { ${names} };`)(bind, React, React.createElement, (zh) => zh, () => "zh", "Guard", chat, null, () => () => {});
  const agent = api.agentApi({ manifest: { id: "x", permissions: ["agent"] } }, { alive: true });
  return { ...api, agent, environments, settings, asked };
}

const target = (tag, label) => ({ entry: { target: { _tag: tag, label } } });
const codex = (over = {}) => ({ instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, installed: true, auth: { status: "authenticated", email: "zoe@example.com", label: "ChatGPT Plus Subscription" }, ...over });
const win = (id, kind, usedPercent, resets, mins) => ({ id, kind, label: kind === "session" ? "Session" : "Weekly", usedPercent, resetsAt: at(resets), windowDurationMins: mins });
const limitsOf = (...windows) => ({ checkedAt: at(-1), windows });

module.exports = (test, official, loadWithStubs) => {
  test("环境、provider、最后回复（apiVersion 11）：只给文档里写的字段，数据没到时是空的", () => {
    const x = load();
    assert.deepEqual([x.agent.useEnvironments(), x.agent.useProviders(), x.agent.useLastReply(null)], [[], [], null]);
    assert.deepEqual(x.asked, [], "没给会话时不去读");
    x.environments.presentationsAtom.value = new Map([["z", target("BearerConnectionTarget", "Zeta")], ["me", target("PrimaryConnectionTarget", "本机")], ["a", target("RelayConnectionTarget", " ")]]);
    assert.deepEqual(x.agent.useEnvironments(), [{ environmentId: "me", name: "本机", primary: true }, { environmentId: "a", name: "a", primary: false }, { environmentId: "z", name: "Zeta", primary: false }], "本机在前，其余按名字，没名字用 id");
    x.environments.providersByEnvironmentAtom.value = new Map([["me", [codex()]], ["z", [codex({ instanceId: "c2", displayName: undefined })]]]);
    assert.deepEqual(x.agent.useProviders().map((p) => [p.environmentId, p.instanceId, p.driver, p.name]), [["me", "codex", "codex", "Codex"], ["z", "c2", "codex", "c2"]]);
    assert(!("auth" in x.agent.useProviders()[0]), "登录信息不给");

    const detail = (messages) => ({ _tag: "Success", value: { data: { _tag: "Some", value: { messages } } } });
    x.environments["z:t"] = { value: detail([{ role: "assistant", text: "第一条", updatedAt: at(-9) }, { role: "assistant", text: `说完的${"长".repeat(3000)}`, updatedAt: at(-5) }, { role: "assistant", text: "还在输出", streaming: true }, { role: "user", text: "好" }]) };
    const reply = x.agent.useLastReply({ environmentId: "z", threadId: "t" });
    assert.deepEqual([reply.text.slice(0, 4), reply.text.length, reply.at], ["说完的长", 2000, at(-5)]);
    for (const value of [undefined, { _tag: "Initial" }, { _tag: "Failure" }, { _tag: "Success", value: { data: { _tag: "None" } } }, detail([])]) {
      x.environments["z:t"] = { value };
      assert.equal(x.agent.useLastReply({ environmentId: "z", threadId: "t" }), null);
    }
  });

  test("项目图标、provider 图标（apiVersion 11）：按 id 找到 T3 的数据再交给 T3 的组件，找不到画 fallback", () => {
    const project = { environmentId: "e1", id: "p1", title: "T3", workspaceRoot: "/x" };
    const x = load({ projects: [{ ...project, environmentId: "e2" }, project] });
    const inner = (el) => [el.type, el.props.fallback, el.children[0].type, el.children[0].props];
    assert.deepEqual(inner(x.ProjectIcon({ environmentId: "e1", projectId: "p1", className: "size-4", fallback: "字" })), ["Guard", "字", "T3Project", { project, className: "size-4" }]);
    assert.equal(x.ProjectIcon({ environmentId: "e3", projectId: "p1", fallback: "字" }), "字", "别的环境里同 id 的不能拿来用");
    assert.equal(x.ProjectIcon({}), null);

    x.environments.providersByEnvironmentAtom.value = new Map([["e1", [codex(), { instanceId: "acp", driver: "acpRegistry", displayName: "Amp", iconUrl: "https://a/i.svg" }, { instanceId: "mine", driver: "acpRegistry", iconUrl: "https://a/i.svg" }]]]);
    x.settings.e1 = { value: { providerInstances: { acp: { config: { source: "registry", agentId: "amp", registryIconUrl: " " } }, mine: { config: { source: "local", agentId: "z" } } } } };
    const props = (p) => x.ProviderIcon(p).children[0].props;
    assert.deepEqual(props({ environmentId: "e1", instanceId: "codex", className: "size-4" }), { driverKind: "codex", displayName: "Codex", iconClassName: "size-4" });
    assert.deepEqual(props({ environmentId: "e1", instanceId: "acp" }), { driverKind: "acpRegistry", displayName: "Amp", iconClassName: undefined, acpRegistryAgentId: "amp", acpRegistryIconUrl: "https://a/i.svg" });
    assert.deepEqual(props({ environmentId: "e1", instanceId: "mine" }), { driverKind: "acpRegistry", displayName: "acpRegistry", iconClassName: undefined }, "本机自己加的没有图标");
    assert.equal(props({ driver: "codex" }).displayName, "Codex", "只给 driver 也行");
    assert.equal(x.ProviderIcon({ environmentId: "e1", instanceId: "gone", fallback: "·" }), "·");
    assert.equal(props({ environmentId: "e1", instanceId: "gone", driver: "grok" }).driverKind, "grok", "实例删掉了：按 driver 画");
  });

  if (!official) return;
  const asset = (file) => official(`apps/server/dist/client/assets/${file}`);
  const code = runtime();
  const imported = Object.fromEntries([...code.matchAll(/import\{([^}]*)\}from"\.\/([^"]+)"/g)].flatMap(([, names, file]) => names.split(",").map((n) => { const [exp, alias = exp] = n.split(" as "); return [alias, { exp, file }]; })));
  const group = (name) => Object.fromEntries(new RegExp(`[,{]${name}:\\{([^}]*)\\}`).exec(code)[1].split(",").map((kv) => kv.split(":")));

  test("额度、图标、provider 名字绑的是 T3 自己用的那些", () => {
    // 「限制」页从 ownerWindow 导入的就是这几个函数：导出名要在它的 import 里
    const page = asset("usagePagePreferences-CMY9CT-f.js");
    const used = new Set(/import\{([^}]*)\}from"\.\/ownerWindow-/.exec(page)[1].split(",").map((n) => n.split(" as ")[0]));
    for (const alias of Object.values(group("limits"))) {
      assert.match(imported[alias].file, /^ownerWindow-/);
      assert(used.has(imported[alias].exp), `T3「限制」页没有用到 ${imported[alias].exp}`);
    }
    assert(page.includes(".presentationsWithProvidersAtom"), "T3「限制」页换了数据来源");
    const hook = new RegExp(`(?:^|,)${imported[group("limits").useClientSettings].exp.replace(/\$/g, "\\$")} as ([\\w$]+)`).exec(/import\{([^}]*)\}from"\.\/ownerWindow-/.exec(page)[1])[1].replace(/\$/g, "\\$");
    const pick = /function ([\w$]+)\(e\)\{return e\.usageLimitsShowUsed\}/.exec(page)[1].replace(/\$/g, "\\$");
    assert.match(page, new RegExp(`=${hook}\\(${pick}\\)`), "useClientSettings 要是 T3 读“显示已用”这个设置的那个 hook");
    const icons = asset(imported.t3xProjectIcon.file);
    const localOf = (src, exp) => new Map([...src.matchAll(/export\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((s) => { const [l, e = l] = s.split(" as "); return [e, l]; }))).get(exp).replace(/\$/g, "\\$");
    assert.match(icons, new RegExp(`function ${localOf(icons, imported.t3xProjectIcon.exp)}\\(e\\)\\{[^}]*?e\\.className[\\s\\S]{0,80}?e\\.project\\.projectIcon`), "ProjectIcon 要是收 { project, className } 的那个");
    assert.match(icons, new RegExp(`[,;\\s]${localOf(icons, imported.t3xProviderIcon.exp)}=\\(0,[\\w$]+\\.memo\\)\\(function\\(e\\)\\{[^}]*?e\\.driverKind`), "ProviderIcon 要是按 driverKind 画的那个");
    const providerIcon = icons.slice(icons.search(new RegExp(`[,;\\s]${localOf(icons, imported.t3xProviderIcon.exp)}=\\(0,`))).slice(0, 6000);
    for (const p of ["e.iconClassName", "e.acpRegistryAgentId", "e.acpRegistryIconUrl", "e.displayName"]) assert(providerIcon.includes(p), `ProviderIcon 不再收 ${p}`);
    const store = asset(imported.t3xPools.file);
    assert(/\?\.agentId,[\w$]+=[\w$]+\?\.registryIconUrl/.test(store) && store.includes("?.source===`local`)return{...e,acpRegistryAgentId:void 0,acpRegistryIconUrl:void 0}"), "ACP 图标的取法变了：icons.js 里照抄的那段要跟着改");
    const names = asset(imported.t3xUsageProviders.file);
    assert.match(names, new RegExp(`[,;\\s]${localOf(names, imported.t3xUsageProviders.exp)}=\\{codex:\\{label:`), "usageProviders 要是用量页的名字、颜色表");
    assert(/claude:\{label:`[^`]+`,color:`[^`]+`,driverKind:/.test(names));
  });

  test("chat.overlay 的 providers、subagents 里文档保证的字段，T3 还是这么叫", () => {
    // T3 改名时：在宿主里换回文档写的名字（docs/writing-extensions.md 的“挂载点”），不要改文档让扩展跟着改
    const src = asset(imported.t3xPools.file);
    const struct = (re, label) => (assert.match(src, re, label), re.exec(src));
    const limits = struct(/\binstanceId:[\w$]+,driver:[\w$]+,displayName:[^;]*?[,{]enabled:[^;]*?[,{]usageLimits:[\w$]+\(([\w$]+)\)/, "provider")[1];
    const windows = struct(new RegExp(`\\b${limits.replace(/\$/g, "\\$")}=[\\w$]+\\(\\{checkedAt:[\\w$]+,windows:[\\w$]+\\(([\\w$]+)\\)`), "usageLimits")[1];
    const window = struct(new RegExp(`\\b${windows.replace(/\$/g, "\\$")}=[\\w$]+\\(\\{([^;]*?windowDurationMins:)`), "额度的时间窗")[1];
    for (const f of ["id:", "kind:", "label:", "usedPercent:", "resetsAt:"]) assert(window.includes(f), f);
    assert(window.includes("[`session`,`weekly`,`monthly`,`other`]"));
    const agent = struct(/\{id:[^;{]*?,origin:[^;]*?,driver:[^;]*?,childThreadId:[^;]*?,status:[\w$]+\(\[([^\]]*)\]\)/, "subagent");
    for (const f of [",title:", ",model:"]) assert(agent[0].includes(f), f);
    assert.deepEqual(agent[1].replaceAll("`", "").split(","), ["idle", "pending", "running", "waiting", "completed", "failed", "cancelled", "interrupted"]);
  });

  test("额度（apiVersion 11）：用 T3 自己的函数合并账号和窗口，换成文档里的形状", () => {
    const mod = loadWithStubs(asset(imported.t3xPools.file));
    const limits = Object.fromEntries(Object.entries(group("limits")).filter(([k]) => k !== "useClientSettings").map(([k, alias]) => [k, mod[imported[alias].exp]]));
    const x = load({ limits, chat: { environmentId: "me" }, clientSettings: { usageLimitsShowUsed: true } });
    const env = (tag, label, providers, usageLimitSources) => ({ ...target(tag, label), serverConfig: { providers, usageLimitSources } });
    const realNow = Date.now;
    Date.now = () => NOW;
    try {
      assert.deepEqual(x.agent.useLimits(), { showUsed: true, groups: [], notices: [] }, "还没读出来");
      const mine = codex({ displayName: undefined, usageLimits: { ...limitsOf(win("primary", "session", 40, 120, 300), win("secondary", "weekly", 10, 5040, 10080)), resetCredits: { availableCount: 2 } } });
      x.environments.presentationsWithProvidersAtom.value = new Map([
        ["me", env("PrimaryConnectionTarget", "本机", [mine, { ...codex(), instanceId: "claude", driver: "claudeAgent", displayName: "Claude", auth: { status: "authenticated" }, usageLimits: { checkedAt: at(-1), windows: [], needsUsageAccess: true } }])],
        // 同一个账号在另一台机器上也登录了：只算一次；另一个账号合进同一组
        ["vps", env("BearerConnectionTarget", "VPS", [mine, codex({ instanceId: "codex2", displayName: "工作", auth: { status: "authenticated", email: "work@corp.dev", label: "ChatGPT Plus Subscription" }, usageLimits: limitsOf(win("primary", "session", 80, 60, 300)) })])],
        ["far", env("RelayConnectionTarget", "远", [codex({ driver: "cursor", instanceId: "cursor", displayName: "Cursor", auth: { status: "authenticated" }, usageLimits: limitsOf({ id: "totalPercentUsed", kind: "monthly", label: "Total", usedPercent: 25 }) })], [{ id: "h", kind: "http", label: "网关", endpoint: "https://q.example.com/x", checkedAt: at(-1), accounts: [], quotaAccounts: [{ id: "k", label: "团队", windows: [{ id: "d", kind: "other", label: "Daily", usedPercent: 33.4, resetsAt: at(30) }] }] }])],
      ]);
      const own = x.agent.useLimits();
      assert.deepEqual(own.groups.map((g) => [g.id, g.driver, g.name, g.color]), [["codex", "codex", "Codex", "#10a37f"]], "不给环境时只看当前的");
      const [session, weekly] = own.groups[0].windows;
      assert.deepEqual([session.kind, session.label, session.usedPercent, session.remainingPercent, session.pace, session.refill], ["session", "Session", 40, 60, "under", null]);
      assert.deepEqual(session.accounts, [{ id: session.accounts[0].id, name: "ZE", plan: "ChatGPT Plus Subscription", usedPercent: 40, remainingPercent: 60, resetsAt: at(120), timeLeftPercent: 40, resetCredits: 2, zeroCap: false }], "没有自己起名的账号显示首字母，不给邮箱");
      assert.deepEqual([weekly.kind, weekly.usedPercent, weekly.accounts[0].resetsAt], ["weekly", 10, at(5040)]);
      assert.deepEqual(own.notices, ["Claude: 允许 T3 读取用量后才能显示它的额度。"]);

      const both = x.agent.useLimits({ environmentIds: ["me", "vps"] });
      const pool = both.groups[0].windows[0];
      assert.deepEqual([pool.usedPercent, pool.accounts.map((a) => [a.name, a.usedPercent])], [60, [["工作", 80], ["ZE", 40]]], "两个账号合成一条，同一个账号不重复算");
      assert.deepEqual(pool.refill, { at: at(60), percent: 40 }, "下一次重置能补回多少");

      const far = x.agent.useLimits({ environmentIds: ["far"] });
      assert.deepEqual(far.groups.map((g) => [g.driver, g.name.split(" · ").at(-1), g.color, g.windows.map((w) => [w.label, w.usedPercent, w.accounts[0].timeLeftPercent])]), [["cursor", limits.drivers.get("cursor").label, "var(--foreground)", [[null, 25, null]]], [null, "团队", "var(--foreground)", [["Daily", 33, null]]]], "Cursor 只有一个总额度时不写名字；HTTP 来源自成一组");
      assert.throws(() => x.agent.useLimits({ environmentIds: "me" }), /environmentIds/);

      const view = (providers, sources) => {
        x.environments.presentationsWithProvidersAtom.value = new Map([["me", env("PrimaryConnectionTarget", "本机", providers, sources)]]);
        return x.agent.useLimits();
      };
      const account = (id, driver, windows, more = {}) => codex({ instanceId: id, driver, displayName: id, auth: { status: "authenticated", email: `${id}@corp.dev` }, usageLimits: { ...limitsOf(...windows), ...more } });
      // T3 的 key 和说明里会带邮箱、额度来源的地址，不能交给扩展
      const failed = { id: "f", driver: "codex", email: "user@example.invalid", usageLimits: { checkedAt: at(-1), windows: [], unavailable: { reason: "probeFailed" } } };
      const named = { id: "codex-bob@example.invalid.json", driver: "codex", usageLimits: limitsOf(win("primary", "session", 10, 60, 300)) };
      const hub = view([], [{ id: "p", kind: "cliproxy", label: "Hub", endpoint: "https://hub.example.invalid/team/abc", checkedAt: at(-1), accounts: [failed, named] }, { id: "h", kind: "http", label: "网关", endpoint: "https://quota.example.invalid/team/abc", checkedAt: at(-1), accounts: [], quotaAccounts: [{ id: "q", label: "amy@example.invalid", windows: [{ id: "d", kind: "other", label: "Daily", usedPercent: 33.5 }] }] }]);
      assert.equal(hub.groups.length, 2);
      assert.doesNotMatch(JSON.stringify(hub), /@|example\.invalid/);
      assert(hub.notices.some((n) => n.startsWith("Hub · UE")) && hub.groups[1].name === "网关 · AE");
      assert.equal(new Set(hub.groups.map((g) => g.id)).size, 2);
      assert.deepEqual(x.agent.useLimits().groups.map((g) => g.id), hub.groups.map((g) => g.id), "再算一次 id 不变");
      assert.deepEqual([hub.groups[1].windows[0].usedPercent, hub.groups[1].windows[0].remainingPercent], [33, 67], "取整和 T3 一样：先算剩下的");
      const half = view([account("a", "codex", [win("primary", "session", 20, 60, 300)]), account("b", "codex", [win("primary", "session", 21, 60, 300)])]).groups[0].windows[0];
      assert.deepEqual([half.usedPercent, half.remainingPercent], [20, 80]);
      // 不是每个账号都有这个窗口
      const weekly2 = view([account("a", "codex", [win("primary", "session", 20, 60, 300), win("secondary", "weekly", 60, 600, 10080)]), account("b", "codex", [win("primary", "session", 21, 60, 300)])]).groups[0].windows[1];
      assert.deepEqual([weekly2.refill.at, weekly2.accounts.map((a) => a.name)], [at(600), ["a"]], "只有一个账号报了每周额度，照样写明下次恢复多少");
      const month = { id: "m", kind: "monthly", label: "Monthly", usedPercent: 40, resetsAt: at(6000), windowDurationMins: 43200 };
      const caps = view([account("a", "claudeAgent", [win("five_hour", "session", 20, 60, 300), month]), account("b", "claudeAgent", [win("five_hour", "session", 21, 60, 300)], { zeroSpendCap: true })]).groups[0].windows;
      assert.deepEqual(caps.map((w) => [w.kind, w.accounts.map((a) => [a.name, a.zeroCap])]), [["session", [["a", false], ["b", false]]], ["monthly", [["a", false], ["b", true]]]]);
      const twins = view(["zoe@example.com", "work@corp.dev"].map((email, i) => codex({ instanceId: `c${i}`, auth: { status: "authenticated", email }, usageLimits: limitsOf(win("primary", "session", 20 + i, 60, 300)) })));
      assert.deepEqual(twins.groups[0].windows[0].accounts.map((a) => a.name).sort(), ["WC", "ZE"], "两个都没改过名，用邮箱首字母区分");
      const cursor = view([account("a", "cursor", [{ id: "totalPercentUsed", kind: "monthly", label: "Total", usedPercent: 25 }, { id: "autoPercentUsed", kind: "monthly", label: "Auto", usedPercent: 30 }, { id: "apiPercentUsed", kind: "monthly", label: "API", usedPercent: 5 }])]);
      assert.deepEqual(cursor.groups[0].windows.map((w) => w.label), ["Cursor 模型", "其他模型"]);
      // 同一家里有读不到额度、只能去网页看的账号
      const web = account("ChatGPT", "codex", [], { externalUsage: { label: "ChatGPT", url: "https://chatgpt.com/#settings/Usage" }, unavailable: { reason: "unsupported" } });
      const mixed = view([account("a", "codex", [win("primary", "session", 20, 60, 300)]), web]);
      assert.deepEqual([mixed.groups.length, mixed.notices], [1, ["ChatGPT：T3 读不到它的额度，到 ChatGPT 查看。"]]);
    } finally {
      Date.now = realNow;
    }
  });
};
