// 扩展市场里的“社区扩展”：GitHub 上带 t3code-extension 话题的仓库，未经审核，安装时固定到提交。

function formatStars(n) {
  const num = Number(n) || 0;
  if (num < 1000) return String(num);
  return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1)}k`;
}

// 卡片装的是仓库根目录：只认同一仓库（按 ID）根目录装的那份，子目录扩展不算。
const githubInstalled = (item) =>
  [...records.values()].find(
    (r) =>
      r.source?.kind === "github" &&
      !r.source.path &&
      (item.id != null ? r.source.repoId === item.id : r.source.owner.toLowerCase() === item.owner.toLowerCase() && r.source.repo.toLowerCase() === item.repo.toLowerCase()),
  );

function CommunityCard({ ui, item, busy, installing, onInstall }) {
  const installed = githubInstalled(item);
  const [meta, setMeta] = React.useState(null);
  React.useEffect(() => {
    let live = true;
    repoMeta(item).then((m) => live && setMeta(m));
    return () => {
      live = false;
    };
  }, [item.owner, item.repo]);
  const description = (meta && localized(meta, "description")) || item.description;
  const license = item.license && item.license !== "NOASSERTION" ? item.license : "";
  const updated = item.updated ? item.updated.slice(0, 10) : "";
  const repoUrl = `https://github.com/${item.owner}/${item.repo}`;
  return h(
    "article",
    { className: "t3x-card" },
    h(
      "div",
      { className: "t3x-card-head" },
      h("div", { className: "t3x-card-icon", "aria-hidden": true }, t3xIcon("plugin", 17)),
      h(
        "div",
        { className: "t3x-card-id" },
        h(
          "div",
          { className: "t3x-card-title-row" },
          h("h3", { className: "t3x-card-name", title: item.repo }, item.repo),
          h(
            ui.Badge,
            {
              variant: "outline",
              title: L("GitHub 上的社区扩展，安装时固定到当前提交", "A community extension from GitHub, pinned to the current commit when installed"),
            },
            L("社区", "Community"),
          ),
        ),
        h(
          "div",
          { className: "t3x-card-sub", title: updated ? L(`最近更新：${updated}`, `Last updated: ${updated}`) : undefined },
          h("span", { className: "t3x-card-sub-text" }, item.owner),
          h("span", { className: "t3x-dot", "aria-hidden": true }, "·"),
          h("span", { className: "t3x-stat t3x-stat-star", "aria-label": L(`${item.stars} 个星标`, `Stars: ${item.stars}`) }, t3xIcon("star", 11), h("span", null, formatStars(item.stars))),
          license ? h("span", { className: "t3x-dot", "aria-hidden": true }, "·") : null,
          license ? h("span", { className: "t3x-stat" }, license) : null,
        ),
      ),
    ),
    h(
      "p",
      {
        className: description ? "t3x-card-desc" : "t3x-card-desc t3x-card-desc-empty",
        title: description || undefined,
      },
      description || L("暂无简介", "No description"),
    ),
    h(
      "div",
      { className: "t3x-card-foot" },
      h(
        "div",
        { className: "t3x-card-foot-left" },
        h(
          "a",
          {
            className: "t3x-details-link",
            href: repoUrl,
            target: "_blank",
            rel: "noreferrer",
            title: L(`在 GitHub 打开 ${item.owner}/${item.repo}`, `Open ${item.owner}/${item.repo} on GitHub`),
          },
          t3xIcon("github", 13),
          h("span", null, L("详情", "Details")),
        ),
      ),
      h(
        "div",
        { className: "t3x-card-foot-right" },
        installed
          ? h(ui.Badge, { variant: "success", "aria-label": L(`${item.repo} 已安装`, `${item.repo} is installed`) }, t3xIcon("check", 12), L("已安装", "Installed"))
          : h(
              ui.Button,
              {
                size: "xs",
                variant: "outline",
                disabled: busy,
                "aria-label": L(`安装 ${item.owner}/${item.repo}`, `Install ${item.owner}/${item.repo}`),
                onClick: onInstall,
              },
              installing ? L("安装中…", "Installing…") : L("安装", "Install"),
            ),
      ),
    ),
  );
}

function MarketSkeleton({ ui, count = 4 }) {
  const bar = (className) => h(ui.Skeleton, { className });
  return h(
    "div",
    { className: "t3x-grid", "aria-hidden": true },
    Array.from({ length: count }, (_, i) =>
      h(
        "div",
        { key: i, className: "t3x-card t3x-card-skeleton" },
        h(
          "div",
          { className: "t3x-card-head" },
          bar("t3x-skel-icon"),
          h("div", { className: "t3x-card-id" }, bar("t3x-skel-line t3x-skel-title"), bar("t3x-skel-line t3x-skel-sub")),
        ),
        bar("t3x-skel-line t3x-skel-desc"),
        h("div", { className: "t3x-skel-foot" }, bar("t3x-skel-line t3x-skel-meta"), bar("t3x-skel-btn")),
      ),
    ),
  );
}

/** 空状态和出错提示用 T3 自己的 Empty / Alert，样式跟设置页其它地方一致。 */
function EmptyState({ ui, title, description, children }) {
  return h(
    ui.Empty,
    { className: "t3x-empty" },
    h(ui.EmptyHeader, null, title ? h(ui.EmptyTitle, null, title) : null, description ? h(ui.EmptyDescription, null, description) : null),
    children ? h(ui.EmptyContent, null, h("div", { className: "t3x-empty-actions" }, children)) : null,
  );
}

function ErrorAlert({ ui, message, onRetry }) {
  return h(
    ui.Alert,
    { variant: "error" },
    h(ui.AlertDescription, null, message),
    onRetry ? h(ui.AlertAction, null, h(ui.Button, { size: "xs", variant: "outline", onClick: onRetry }, L("重试", "Retry"))) : null,
  );
}

/** 社区扩展列表：挂载时拉取话题下的仓库，复用 5 分钟缓存；支持外部刷新和顶部搜索框过滤/按回车远端搜索。 */
function CommunityMarket({ ui, filterQuery = "", submitSeq = 0, submittedQuery = "", refreshSeq = 0, busy, busyKey, onInstall, onClearSearch }) {
  const [activeQuery, setActiveQuery] = React.useState("");
  const [state, setState] = React.useState({ loading: true, items: [], error: null });
  const reqIdRef = React.useRef(0);
  const lastRefreshRef = React.useRef(refreshSeq);
  const lastSubmitRef = React.useRef(submitSeq);

  const search = (raw, { force = false } = {}) => {
    const q = String(raw ?? "").trim();
    const id = ++reqIdRef.current;
    if (force && typeof searchCache !== "undefined") {
      searchCache.delete(q);
      repoMetaCache.clear();
    }
    setActiveQuery(q);
    setState((s) => ({ ...s, loading: true, error: null }));
    searchGithub(q).then(
      (items) => {
        if (reqIdRef.current !== id) return;
        setState({ loading: false, items, error: null });
      },
      (error) => {
        if (reqIdRef.current !== id) return;
        setState({ loading: false, items: [], error: String(error?.message ?? error) });
      },
    );
  };

  React.useEffect(() => {
    search("");
  }, []);

  React.useEffect(() => {
    if (refreshSeq === lastRefreshRef.current) return;
    lastRefreshRef.current = refreshSeq;
    search(activeQuery, { force: true });
  }, [refreshSeq]);

  React.useEffect(() => {
    if (submitSeq === lastSubmitRef.current) return;
    lastSubmitRef.current = submitSeq;
    search(submittedQuery);
  }, [submitSeq]);

  // 清空顶部搜索框时，如果之前按关键词远端搜过 GitHub，自动恢复全部列表。
  React.useEffect(() => {
    if (!String(filterQuery).trim() && activeQuery) search("");
  }, [filterQuery]);

  const q = String(filterQuery ?? "").trim().toLowerCase();
  const visibleItems = q
    ? state.items.filter((item) =>
        [item.repo, item.owner, item.description, item.license].some((v) => typeof v === "string" && v.toLowerCase().includes(q)),
      )
    : state.items;
  const canRemoteSearch = Boolean(q) && q !== activeQuery.toLowerCase();

  return h(
    "section",
    { className: "t3x-group", "aria-label": L("社区扩展", "Community extensions") },
    h(
      "div",
      { className: "t3x-group-head" },
      h(
        "div",
        { className: "t3x-group-title-wrap" },
        h("h2", { className: "t3x-group-title" }, L("社区扩展", "Community")),
        h(ui.Badge, { variant: "outline", className: "t3x-topic-pill", title: L(`GitHub 话题：${GITHUB_TOPIC}`, `GitHub topic: ${GITHUB_TOPIC}`) }, `#${GITHUB_TOPIC}`),
        !state.loading && !state.error && visibleItems.length > 0
          ? h("span", { className: "t3x-meta" }, L(`${visibleItems.length} 个`, `${visibleItems.length}`))
          : null,
      ),
      h(
        "div",
        { className: "t3x-group-actions" },
        canRemoteSearch
          ? h(
              ui.Button,
              {
                size: "xs",
                variant: "outline",
                disabled: state.loading,
                onClick: () => search(filterQuery),
              },
              t3xIcon("search", 12),
              L("在 GitHub 搜索", "Search GitHub"),
            )
          : null,
        activeQuery
          ? h(
              ui.Button,
              {
                size: "xs",
                variant: "ghost",
                onClick: () => {
                  onClearSearch?.();
                  search("");
                },
              },
              L("查看全部", "Show all"),
            )
          : null,
      ),
    ),
    state.loading
      ? h(
          "div",
          { className: "t3x-loading-wrap", "aria-busy": true, "aria-live": "polite" },
          h("p", { className: "t3x-hint" }, L("正在加载社区扩展…", "Loading community extensions…")),
          h(MarketSkeleton, { ui, count: 4 }),
        )
      : null,
    !state.loading && state.error ? h(ErrorAlert, { ui, message: state.error, onRetry: () => search(activeQuery, { force: true }) }) : null,
    !state.loading && !state.error && visibleItems.length === 0
      ? h(
          EmptyState,
          {
            ui,
            title:
              q || activeQuery ? L(`没有找到与“${filterQuery.trim() || activeQuery}”相关的扩展`, `No extensions found for “${filterQuery.trim() || activeQuery}”`) : L("暂无社区扩展", "No community extensions"),
            description: canRemoteSearch
              ? L("当前列表里没有匹配项，可以按回车或在 GitHub 上远程搜索。", "No matches in the loaded list. Press Enter or search GitHub remotely.")
              : q || activeQuery
                ? L("试试换个关键词，或清空搜索查看全部。", "Try a different keyword, or clear the search to see all extensions.")
                : L(`给 GitHub 仓库添加 ${GITHUB_TOPIC} 话题即可出现在这里。`, `Add the ${GITHUB_TOPIC} topic to a GitHub repository to list it here.`),
          },
          q || activeQuery
            ? [
                canRemoteSearch
                  ? h(ui.Button, { key: "remote", size: "xs", variant: "outline", onClick: () => search(filterQuery) }, L("在 GitHub 搜索", "Search GitHub"))
                  : null,
                h(
                  ui.Button,
                  {
                    key: "clear",
                    size: "xs",
                    variant: "ghost",
                    onClick: () => {
                      onClearSearch?.();
                      if (activeQuery) search("");
                    },
                  },
                  L("清空搜索", "Clear search"),
                ),
              ]
            : null,
        )
      : null,
    !state.loading && !state.error && visibleItems.length > 0
      ? h(
          "div",
          { className: "t3x-grid" },
          visibleItems.map((item) => {
            const key = `gh:${item.owner}/${item.repo}`;
            return h(
              Guard,
              { key: `${item.owner}/${item.repo}`, rec: HOST_REC, fallback: h("p", { className: "t3x-error" }, L(`${item.repo}：这个条目显示不了`, `Couldn’t display the entry for ${item.repo}`)) },
              h(CommunityCard, {
                ui,
                item,
                busy,
                installing: busyKey === key,
                onInstall: () => onInstall({ owner: item.owner, repo: item.repo, ref: null, path: "", repoId: item.id }, key),
              }),
            );
          }),
        )
      : null,
  );
}
