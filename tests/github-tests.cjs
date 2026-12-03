"use strict";
// 从 GitHub 装扩展时主进程找仓库和提交（host/github-main.cjs）：仓库页的 ID 和规范名字、releases/latest 的跳转、git 的 refs 列表。
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const githubMain = require("../host/github-main.cjs");

const sha = (c) => c.repeat(40);
const pkt = (line) => `${(Buffer.byteLength(line) + 4).toString(16).padStart(4, "0")}${line}`; // 长度按字节算
// GitHub 的 info/refs?service=git-upload-pack：先一段服务声明，再是 HEAD（带能力列表）和各个 ref；附注标签多一行 ^{}
const refsBody = (...lines) => [pkt("# service=git-upload-pack\n"), "0000", pkt(`${sha("1")} HEAD\0multi_ack symref=HEAD:refs/heads/main\n`), ...lines.map(pkt), "0000"].join("");
const REFS = refsBody(
  `${sha("1")} refs/heads/main\n`,
  `${sha("2")} refs/heads/dup\n`,
  `${sha("3")} refs/tags/dup\n`,
  `${sha("4")} refs/tags/v1.0.0\n`,
  `${sha("5")} refs/tags/v1.0.0^{}\n`,
  `${sha("6")} refs/tags/版本一\n`,
  `${sha("7")} refs/heads/gone\n`,
);
const PAGE = '<html><head><meta name="octolytics-dimension-repository_id" content="42" /><meta name="octolytics-dimension-repository_nwo" content="Ow/Re" /></head></html>';
const PAGE_URL = "https://github.com/ow/re";
const REFS_URL = "https://github.com/Ow/Re.git/info/refs?service=git-upload-pack";
const LATEST_URL = "https://github.com/Ow/Re/releases/latest";

/** routes：地址 -> [状态, 内容] 或 { to: 跳转地址 }；没有的回 404。记下请求过的地址和选项。 */
function fakeNet(routes) {
  const seen = [];
  const net = {
    request(opts) {
      seen.push(opts);
      const req = Object.assign(new EventEmitter(), { aborted: false });
      req.abort = () => (req.aborted = true);
      req.end = () =>
        setImmediate(() => {
          const route = routes[opts.url] ?? [404, "no"];
          if (route.to) return req.emit("redirect", 302, "GET", route.to, {});
          const res = Object.assign(new EventEmitter(), { statusCode: route[0] });
          req.emit("response", res);
          const buf = Buffer.from(route[1]);
          for (let i = 0; i < buf.length; i += 1 << 20) res.emit("data", buf.subarray(i, i + (1 << 20)));
          res.emit("end");
        });
      return req;
    },
  };
  return { net, seen, urls: () => seen.map((o) => o.url) };
}
const base = { [PAGE_URL]: [200, PAGE], [REFS_URL]: [200, REFS], [LATEST_URL]: { to: "https://github.com/Ow/Re/releases/tag/v1.0.0" } };
const run = (routes, ref = null, owner = "ow", repo = "re") => githubMain.resolve(fakeNet(routes).net, owner, repo, ref);

module.exports = (test) => {
  test("GitHub（主进程）：refs 列表按字节切 pkt-line，名字按 UTF-8；格式不对、没以 0000 结束都报错", () => {
    const refs = githubMain.parseRefs(Buffer.from(REFS));
    assert.equal(refs.get("HEAD"), sha("1"), "HEAD 那行后面的能力列表不算进名字");
    assert.equal(refs.get("refs/tags/v1.0.0^{}"), sha("5"));
    assert.equal(refs.get("refs/tags/版本一"), sha("6"));
    for (const bad of ["zzzz", "0003", "0040short", `${pkt(`${sha("1")} HEAD\n`)}00`]) assert.throws(() => githubMain.parseRefs(Buffer.from(bad)), /refs 列表格式不对/, bad);
    // 整包截断：附注标签缺了 ^{} 那行时会把标签对象当提交
    const boundary = REFS.indexOf("refs/tags/v1.0.0^{}") - 45; // 这一包开头：4 位长度 + 40 位提交号 + 空格
    for (const cut of ["", REFS.slice(0, boundary)]) assert.throws(() => githubMain.parseRefs(Buffer.from(cut)), /不完整/);
  });

  test("GitHub（主进程）：最新 Release、没有 Release、指定标签或分支、HEAD，名字用规范写法，不调 API、不用缓存", async () => {
    const f = fakeNet(base);
    assert.deepEqual(await githubMain.resolve(f.net, "ow", "re", null), { repoId: 42, owner: "Ow", repo: "Re", ref: "v1.0.0", sha: sha("5") }, "附注标签取它指向的提交");
    assert.deepEqual(f.urls(), [PAGE_URL, LATEST_URL, REFS_URL], "只读 github.com，不碰 api.github.com");
    assert(f.seen.every((o) => o.redirect === "manual" && o.cache === "no-store"), "跳转自己看，不用缓存");
    assert.equal((await run({ ...base, [LATEST_URL]: { to: "/Ow/Re/releases/tag/%E7%89%88%E6%9C%AC%E4%B8%80" } })).sha, sha("6"), "非 ASCII 的标签");
    for (const latest of [{ to: "/Ow/Re/releases" }, undefined]) {
      const r = await run({ ...base, [LATEST_URL]: latest });
      assert.deepEqual([r.ref, r.sha], [null, sha("1")], "没有 Release（跳到列表或 404）：默认分支");
    }
    await assert.rejects(run({ ...base, [LATEST_URL]: { to: "/Ow/Re/releases/tag/gone" } }), /找不到标签 gone/, "Release 的标签没了不退到同名分支");
    assert.equal((await run(base, "main")).sha, sha("1"));
    assert.equal((await run(base, "gone")).sha, sha("7"), "用户写的名字可以是分支");
    assert.equal((await run(base, "dup")).sha, sha("3"), "同名时和 git 一样先认标签");
    assert.deepEqual([(await run(base, "HEAD")).sha, (await run(base, "HEAD")).ref], [sha("1"), "HEAD"], "HEAD 是默认分支，和 API 的 commits/HEAD 一样");
    const pinned = fakeNet(base);
    await githubMain.resolve(pinned.net, "ow", "re", "main");
    assert(!pinned.urls().includes(LATEST_URL), "指定了就不看最新 Release");
    await assert.rejects(run(base, "nope"), /找不到分支或标签 nope/);
    // 改过名：仓库页跳到新名字（github.com 上的仓库首页）
    const renamed = await run({ ...base, "https://github.com/old/re": { to: "https://github.com/Ow/Re" }, "https://github.com/Ow/Re": [200, PAGE] }, null, "old");
    assert.deepEqual([renamed.owner, renamed.repo, renamed.repoId], ["Ow", "Re", 42]);
  });

  test("GitHub（主进程）：参数、找不到仓库、页面改版、意外的跳转、内容过大都报错", async () => {
    const { net } = fakeNet(base);
    for (const args of [["o/w", "re", null], ["ow", "re", "a/b"], [["ow"], "re", null], ["ow", "..x\n", null], ["ow", "re", 1]]) {
      await assert.rejects(githubMain.resolve(net, ...args), /无效/, JSON.stringify(args));
    }
    await assert.rejects(run({}), /找不到这个仓库/);
    await assert.rejects(run({ ...base, [PAGE_URL]: [200, "<html></html>"] }), /页面可能改版/);
    for (const to of ["https://example.com/ow/re", "https://github.com/login?return_to=x", "https://github.com/ow/re/issues", "http://github.com/Ow/Re"]) {
      await assert.rejects(run({ ...base, [PAGE_URL]: { to } }), /仓库页跳到了意外的地址/, to);
    }
    const loop = { "https://github.com/a/b": { to: "/c/d" }, "https://github.com/c/d": { to: "/a/b" } };
    await assert.rejects(run(loop, null, "a", "b"), /意外的地址/, "跳来跳去不跟到底");
    for (const to of ["https://github.com/Evil/Re/releases/tag/v1", "https://example.com/Ow/Re/releases/tag/v1", "https://github.com/Ow/Re/tags"]) {
      await assert.rejects(run({ ...base, [LATEST_URL]: { to } }), /最新 Release 跳到了意外的地址/, to);
    }
    await assert.rejects(run({ ...base, [LATEST_URL]: [200, "page"] }), /没能找到最新 Release/);
    await assert.rejects(run({ ...base, [REFS_URL]: { to: "https://github.com/Other/Re.git/info/refs" } }), /意外的地址/, "refs 不跟跳转");
    await assert.rejects(run({ ...base, [PAGE_URL]: [200, "x".repeat((8 << 20) + 1)] }), /超过 8 MB/);
    await assert.rejects(run({ ...base, [PAGE_URL]: [429, ""] }), /429/);
  });
};
