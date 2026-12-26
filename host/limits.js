// apiVersion 11：host.agent.useLimits()，T3 用量页「限制」那一页的数据。哪些账号算同一个、几个账号怎么合成一条、窗口怎么排，
// 直接调用 T3 自己的函数（bind.limits，见 build.cjs），宿主只把结果换成文档里写的形状：T3 换了写法时改这里，扩展不用动。

const LIMITS_TICK_MS = 60_000; // 快慢、离重置多久都按现在的时间算，一分钟重算一次

/** T3 说明“为什么没有额度”时用的几句话（它自己的译文没导出）。 */
const limitsText = () => ({
  needsUsageAccess: () => L("允许 T3 读取用量后才能显示它的额度。", "Allow usage access to show this agent’s limits."),
  unsupported: () => L("这个账号没有订阅额度。", "This account has no subscription limits."),
  probeFailed: () => L("没能读到额度。", "Couldn’t read limits."),
  noLimitsReported: () => L("没有报告额度。", "No limits reported."),
  unreadProviders: (source, names) => L(`${source}：没有 Codex、Claude 或 Grok 账号，略过了 ${names}。`, `${source}: No Codex, Claude or Grok accounts. Skipped ${names}.`),
  noAccountsReported: (source) => L(`${source}：没有报告账号。`, `${source}: No accounts reported.`),
});

const usageProvider = (driver) => Object.values(bind.usageProviders).find((p) => p.driverKind === driver);
const driverName = (driver) => bind.limits.drivers.get(driver)?.label ?? usageProvider(driver)?.label ?? String(driver);
/** 条的颜色：T3 用量页给这个 provider 的颜色（CSS 颜色，可能引用 T3 的主题变量）。 */
const driverColor = (driver) => usageProvider(driver)?.color ?? "var(--foreground)";
// T3 的 key、名字和说明里可能带邮箱、额度来源的地址：扩展拿到的 id 是按出现顺序编的号，文字里的邮箱换成首字母（T3 自己显示账号时也这样）
const limitIds = new Map();
const limitId = (key) => limitIds.get(key) ?? (limitIds.set(key, `a${limitIds.size + 1}`), limitIds.get(key));
const initials = (email) => email.split("@").map((s) => s[0] ?? "").join("").toUpperCase();
const noEmail = (text) => String(text).replace(/[^\s@:：,，()（）]+@[^\s@:：,，()（）]+/g, initials);
/** 用了多少由剩下多少反推，和 T3 一样（33.5% 显示成剩 67、用了 33）。 */
const usedOf = (remainingPercent) => ({ usedPercent: 100 - remainingPercent, remainingPercent });

const PACES = ["ahead", "on", "under"]; // 文档里写的几种：T3 以后加了别的，扩展拿到的是 null

/** 一个账号在一个窗口里的额度；window 是 null 时是花费上限设成 0 的账号（T3 显示 $0 cap）。 */
function limitAccount(account, window, now) {
  // 没改过名的都叫“Codex”，几个账号放一起分不清：有邮箱时用首字母
  const named = account.displayName && account.displayName.toLowerCase() !== driverName(account.driver).toLowerCase();
  return {
    id: limitId(account.key),
    name: noEmail((named && account.displayName) || account.email || driverName(account.driver)),
    plan: typeof account.plan === "string" ? account.plan : null,
    ...usedOf(window ? Math.round(100 - Math.max(0, Math.min(100, num(window.usedPercent)))) : 0),
    resetsAt: window ? isoTime(window.resetsAt) : null,
    timeLeftPercent: window ? bind.limits.timeLeft(window, now) : null, // 这个窗口还剩多少时间；不知道窗口多长时是 null
    resetCredits: num(account.limits?.resetCredits?.availableCount),
    zeroCap: !window,
  };
}

const CURSOR_LABELS = () => ({ totalPercentUsed: L("总体", "Overall"), autoPercentUsed: L("Cursor 模型", "Cursor Models"), apiPercentUsed: L("其他模型", "Other Models") });
/** 窗口的名字用后台报的；Cursor 的几个由 T3 另起名字，只有一个总额度时不写名字。 */
function limitLabel(pool, w) {
  const own = pool.driver === "cursor" ? bind.limits.cursorLabel(w.id, pool) : null;
  return own ? (own.label === null ? null : (CURSOR_LABELS()[w.id] ?? own.label)) : w.label;
}

/** presentations：T3 的环境（Map<环境 id, { entry, serverConfig }>），已经只留要看的那几个。 */
function limitsView(presentations, now) {
  const { accounts, pools, windows, sources, notices, links } = bind.limits;
  const byDriver = pools(accounts(presentations), now);
  const groups = byDriver.map((pool) => ({
    id: String(pool.driver),
    driver: String(pool.driver),
    name: driverName(pool.driver),
    color: driverColor(pool.driver),
    windows: windows(pool).map((w) => {
      const next = w.resets.find((r) => r.at > now && r.restoresPercent > 0);
      return {
        id: `${w.kind}:${w.id}`,
        kind: w.kind,
        label: limitLabel(pool, w),
        ...usedOf(w.remainingPercent),
        pace: PACES.includes(w.pace) ? w.pace : null,
        refill: next && w.columns.length > 1 ? { at: isoTime(next.at), percent: next.restoresPercent } : null, // columns 是这个 provider 的全部账号
        accounts: w.columns.filter((c) => c.window || (w.kind === "monthly" && c.account.limits.zeroSpendCap)).map((c) => limitAccount(c.account, c.window, now)),
      };
    }),
  }));
  // 用户自己配的 HTTP 额度来源：不属于哪个 provider，一个账号一组
  for (const source of sources(presentations)) {
    for (const a of source.quotaAccounts ?? []) {
      const account = { key: `${source.key}:${a.id}`, displayName: a.label };
      groups.push({
        id: limitId(account.key),
        driver: null,
        name: noEmail(`${source.label} · ${a.label}`),
        color: driverColor(null),
        windows: a.windows.map((w) => {
          const one = limitAccount(account, w, now);
          return { id: `${w.kind}:${w.id}`, kind: w.kind, label: w.label, usedPercent: one.usedPercent, remainingPercent: one.remainingPercent, pace: null, refill: null, accounts: [one] };
        }),
      });
    }
  }
  const elsewhere = links(presentations, (name) => name).map((link) => L(`${link.accounts.join("、")}：T3 读不到它的额度，到 ${link.label} 查看。`, `${link.accounts.join(", ")}: T3 can’t read its limits. See ${link.label}.`));
  return { groups, notices: [...notices(presentations, limitsText()), ...elsewhere].map(noEmail) };
}

/** hook：额度。environmentIds 不给时是当前会话所在的环境。 */
function useAgentLimits({ environmentIds } = {}) {
  const envs = useEnvironmentIds(environmentIds);
  const all = useAtomValue(bind.atoms.t3.environments.presentationsWithProvidersAtom);
  const showUsed = bind.limits.useClientSettings((s) => s.usageLimitsShowUsed === true);
  const lang = useLang();
  const [minute, tick] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => {
    const id = setInterval(tick, LIMITS_TICK_MS);
    return () => clearInterval(id);
  }, []);
  return React.useMemo(
    () => ({ showUsed, ...limitsView(new Map([...(all ?? [])].filter(([id]) => envs.includes(id))), Date.now()) }),
    [all, envs, minute, lang, showUsed],
  );
}
