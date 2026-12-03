/* T3X_GITHUB_MAIN_V1 */
// 追加到 T3 Electron 主进程（main.cjs）末尾，接在 tray-main.cjs 后面：从 GitHub 装扩展、检查扩展更新时，找仓库和要装的提交（窗口里 github.js 的 resolveGithub 调）。
// 不用 GitHub API：不登录时每个出口 IP 每小时 60 次，共用代理时常被别人用光。改读 github.com 的仓库页（仓库 ID、规范名字）、
// releases/latest 的跳转（最新 Release 的标签）和 git 的 refs 列表（提交号）。这些地址没有 CORS，窗口里读不了，所以放在主进程（Electron 的 net 走系统代理）。
// 都用 net.request 自己看跳转（net.fetch 跟了跳转不给最后的地址，也没法逐跳核对）：只认 github.com 上预期的地址。
const t3xGithubMain = (() => {
  const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/; // 和 pure.js 的 GH_OWNER_RE、GH_REPO_RE 一致
  const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
  const REF_RE = /^[A-Za-z0-9._-]{1,100}$/; // 和 github.js 一样只收不带 / 的分支或标签名
  const MAX = 8 << 20;
  const TIMEOUT_MS = 30_000;
  const fail = (msg) => {
    throw new Error(`t3x: ${msg}`);
  };

  /** GET，不跟跳转、不用缓存：跳转时返回 { status, location: URL }，否则读完内容返回 { status, body }（超过 MAX 报错）。 */
  function request(net, url) {
    return new Promise((resolve, reject) => {
      const req = net.request({ url, redirect: "manual", cache: "no-store" });
      let settled = false;
      const done = (fn, value, abort = true) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (abort) req.abort();
        fn(value);
      };
      const timer = setTimeout(() => done(reject, new Error("t3x: GitHub 没有回应")), TIMEOUT_MS);
      req.on("redirect", (status, _method, location) => {
        try {
          done(resolve, { status, location: new URL(location, url) });
        } catch (error) {
          done(reject, error);
        }
      });
      req.on("response", (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX) done(reject, new Error(`t3x: GitHub 返回的内容超过 ${MAX >> 20} MB`));
          else chunks.push(chunk);
        });
        res.on("end", () => done(resolve, { status: res.statusCode, body: Buffer.concat(chunks) }, false));
        res.on("error", (error) => done(reject, error));
      });
      req.on("error", (error) => done(reject, error));
      req.end();
    });
  }

  function body(r, notFound) {
    if (r.location) fail(`GitHub 跳到了意外的地址：${r.location.href.slice(0, 200)}`);
    if (r.status === 404) fail(notFound);
    if (r.status === 429) fail("GitHub 暂时不让访问了（429），过一会儿再试");
    if (r.status !== 200) fail(`GitHub 返回了 HTTP ${r.status}`);
    return r.body;
  }

  /** git 的 refs 列表（pkt-line：4 位十六进制字节数 + 内容，0000 分段，最后一段以 0000 结束）→ Map(ref 名 -> 提交号)。 */
  function parseRefs(buf) {
    const refs = new Map();
    let last = null;
    for (let i = 0; i < buf.length; ) {
      const head = buf.toString("latin1", i, i + 4);
      const n = Number.parseInt(head, 16);
      if (!/^[0-9a-f]{4}$/.test(head) || (n !== 0 && (n < 4 || i + n > buf.length))) fail("GitHub 返回的 refs 列表格式不对");
      const m = n ? /^([0-9a-f]{40}) ([^\0\n]+)/.exec(buf.toString("utf8", i + 4, i + n)) : null;
      if (m) refs.set(m[2], m[1]);
      last = n;
      i += n || 4;
    }
    if (last !== 0) fail("GitHub 返回的 refs 列表不完整"); // 截在两包之间时，附注标签可能缺了 ^{} 那行
    return refs;
  }

  const bad = (v, re) => typeof v !== "string" || !re.test(v);

  /** 读仓库页：{ repoId, owner, repo（规范名字）}。改过名的跳到新名字，只跟到 github.com 上别的仓库首页。 */
  async function page(net, owner, repo) {
    if (bad(owner, OWNER_RE) || bad(repo, REPO_RE)) fail("仓库名无效");
    let url = `https://github.com/${owner}/${repo}`;
    let r;
    for (let hops = 0; (r = await request(net, url)).location; hops++) {
      const to = r.location;
      if (hops >= 3 || to.origin !== "https://github.com" || !/^\/[^/]+\/[^/]+$/.test(to.pathname) || to.search) fail(`GitHub 的仓库页跳到了意外的地址：${to.href.slice(0, 200)}`);
      url = to.href;
    }
    const html = body(r, "GitHub 上找不到这个仓库").toString("utf8");
    const meta = (k) => new RegExp(`<meta name="octolytics-dimension-repository_${k}" content="([^"]*)"`).exec(html)?.[1] ?? "";
    const repoId = Number(meta("id"));
    const [o = "", n = "", ...rest] = meta("nwo").split("/");
    if (!Number.isSafeInteger(repoId) || repoId <= 0 || bad(o, OWNER_RE) || bad(n, REPO_RE) || rest.length) fail("GitHub 的仓库页里没找到仓库信息（页面可能改版了）");
    return { repoId, owner: o, repo: n };
  }

  /** 返回 { repoId, owner, repo（规范名字）, ref（要装的标签或分支，没有 Release 又没指定时 null）, sha }。 */
  async function resolve(net, owner, repo, ref) {
    if (ref !== null && bad(ref, REF_RE)) fail("仓库名或分支、标签名无效");
    const { repoId, owner: o, repo: n } = await page(net, owner, repo);
    let tag = null; // 最新 Release 的标签
    if (ref === null) {
      const rel = await request(net, `https://github.com/${o}/${n}/releases/latest`);
      const m = rel.location && /^\/([^/]+)\/([^/]+)\/releases(?:\/tag\/(.+))?$/.exec(rel.location.pathname);
      if (rel.location) {
        if (rel.location.origin !== "https://github.com" || !m || `${m[1]}/${m[2]}`.toLowerCase() !== `${o}/${n}`.toLowerCase()) fail(`GitHub 的最新 Release 跳到了意外的地址：${rel.location.href.slice(0, 200)}`);
        tag = m[3] === undefined ? null : decodeURIComponent(m[3]);
      } else if (rel.status !== 404) fail(`没能找到最新 Release（GitHub 返回 HTTP ${rel.status}）`); // 404：没有 Release，和 API 的 releases/latest 一样
    }
    // 用的是规范名字，refs 不该再跳转：跳了说明刚改了名
    const refs = parseRefs(body(await request(net, `https://github.com/${o}/${n}.git/info/refs?service=git-upload-pack`), "GitHub 上找不到这个仓库"));
    const tagged = (t) => refs.get(`refs/tags/${t}^{}`) ?? refs.get(`refs/tags/${t}`); // 附注标签取它指向的提交（^{} 那行）
    // 用户写的名字和 git 一样：HEAD 是默认分支，否则先认标签再认分支；最新 Release 只认标签；都没有时默认分支
    const sha = ref === "HEAD" ? refs.get("HEAD") : ref !== null ? (tagged(ref) ?? refs.get(`refs/heads/${ref}`)) : tag !== null ? tagged(tag) : refs.get("HEAD");
    const name = ref ?? tag;
    if (!sha) fail(name === null || name === "HEAD" ? "仓库里还没有提交" : `GitHub 上找不到${ref === null ? "标签" : "分支或标签"} ${name}`);
    return { repoId, owner: o, repo: n, ref: name, sha };
  }

  function install(electron, guard) {
    electron.ipcMain.handle("t3x:github:resolve", guard((owner, repo, ref) => resolve(electron.net, owner, repo, ref ?? null)));
  }

  return { parseRefs, page, resolve, install };
})();
if (process.versions.electron && process.type === "browser") t3xGithubMain.install(require("electron"), t3xServerMain.guard);
// @node-only
module.exports = t3xGithubMain;
