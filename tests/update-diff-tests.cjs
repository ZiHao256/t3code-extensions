"use strict";
// 官方安装包的差量下载（host/update-diff.cjs）和主进程怎么用它（update-main.cjs 的 prepare，含 Windows 的安装程序、装官方版这一步）。
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const D = require("../host/update-diff.cjs");
const updateMain = require("../host/update-main.cjs");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const DL = "https://github.com/pingdotgg/t3code/releases/download";
const sha = (bytes) => crypto.createHash("sha512").update(bytes).digest("base64");
const yml = (name, bytes) => `version: '0'\r\nfiles:\r\n  - url: ${name}\r\n    sha512: ${sha(bytes)}\r\n    size: ${bytes.length}\r\n`;
const blockmap = (checksums, sizes, extra = {}) => zlib.gzipSync(JSON.stringify({ version: "2", files: [{ name: "file", offset: 0, checksums, sizes, ...extra }] }));

/** 按块拼文件：blocks 是 [名字, 大小]，同名的块内容一样；返回文件内容和它的 blockmap。 */
function pack(blocks) {
  const bytes = Buffer.concat(blocks.map(([name, size]) => Buffer.alloc(size, name)));
  return { bytes, map: blockmap(blocks.map(([name]) => name), blocks.map(([, size]) => size)) };
}

/** 支持 Range 的假服务器：files 是 地址 → 内容；noRange 的地址忽略 Range 整个返回。记下每次请求的地址和范围。 */
function server(files, { noRange = new Set() } = {}) {
  const seen = [];
  const fetch = async (url, init) => {
    const range = init?.headers?.Range;
    seen.push(range ? `${url} ${range}` : url);
    const body = files[url];
    if (body === undefined) return new Response("no", { status: 404 });
    const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
    if (!m || noRange.has(url)) return new Response(body, { headers: { "content-length": String(body.length) } });
    const [start, end] = [Number(m[1]), Number(m[2])];
    return new Response(body.subarray(start, end + 1), { status: 206, headers: { "content-range": `bytes ${start}-${end}/${body.length}` } });
  };
  return Object.assign(fetch, { seen });
}

/** 和 GitHub 源码包一样带一层外壳目录的 tar.gz。 */
function sourceTarball(dir, pkg) {
  const top = path.join(dir, "pkg", "t3code-extensions-x");
  fs.mkdirSync(top, { recursive: true });
  fs.writeFileSync(path.join(top, "package.json"), JSON.stringify(pkg));
  fs.writeFileSync(path.join(top, "install.cjs"), "");
  const out = path.join(dir, "src.tgz");
  execFileSync("tar", ["-czf", out, "-C", path.join(dir, "pkg"), "t3code-extensions-x"]);
  return fs.readFileSync(out);
}

module.exports = (test) => {
  test("差量下载：官方更新清单、分块索引的格式", () => {
    const text = yml("T3-Code-0.1.13-x64.exe", Buffer.from("abc"));
    assert.deepEqual(D.manifestEntry(text, "T3-Code-0.1.13-x64.exe"), { sha512: sha(Buffer.from("abc")), size: 3 }, "认 CRLF");
    assert.throws(() => D.manifestEntry(text, "T3-Code-0.1.13-x64.exe.blockmap"), /更新清单里没有/);
    assert.throws(() => D.manifestEntry(text, "T3-Code-0.1.13-x64Xexe"), /更新清单里没有/, "名字里的点不当通配符");
    assert.deepEqual(D.readBlockmap(blockmap(["a", "b"], [3, 4])), { checksums: ["a", "b"], sizes: [3, 4], total: 7 });
    for (const bad of [Buffer.from("x"), blockmap(["a"], [3, 4]), blockmap(["a"], [0]), blockmap(["a"], [1.5]), blockmap(["a"], [3], { offset: 10 }), zlib.gzipSync('{"version":"1","files":[]}')]) {
      assert.throws(() => D.readBlockmap(bad), /分块索引格式不对/);
    }
  });

  test("差量下载：旧包里有的块拷、没有的下，隔得近的一起下", () => {
    const K = 1024;
    const map = (blocks) => ({ checksums: blocks.map(([c]) => c), sizes: blocks.map(([, s]) => s) });
    const old = map([["a", 10 * K], ["b", 20 * K], ["c", 30 * K], ["d", 70 * K]]);
    // 新包：a b 连着（旧包里也连着）→ 一段拷贝；x 新的；d 拷；c 只是大小变了也要下
    assert.deepEqual(D.plan(old, map([["a", 10 * K], ["b", 20 * K], ["x", 5], ["d", 70 * K], ["c", 31 * K]])), [
      { start: 0, end: 30 * K, from: 0 },
      { start: 30 * K, end: 30 * K + 5 },
      { start: 30 * K + 5, end: 100 * K + 5, from: 60 * K },
      { start: 100 * K + 5, end: 131 * K + 5 },
    ]);
    assert.deepEqual(D.plan(old, map([["b", 20 * K], ["a", 10 * K]])), [{ start: 0, end: 20 * K, from: 10 * K }, { start: 20 * K, end: 30 * K, from: 0 }], "旧包里不连着的分开拷");
    // 两段要下的之间只隔着不到 64 KB 的拷贝：连着一起下；隔得远就分开
    const big = map([["k", 64 * K], ["m", 65 * K]]);
    assert.deepEqual(D.plan(big, map([["x", 1], ["k", 64 * K], ["y", 1]])), [{ start: 0, end: 64 * K + 2 }]);
    assert.deepEqual(D.plan(big, map([["x", 1], ["m", 65 * K], ["y", 1]])), [{ start: 0, end: 1 }, { start: 1, end: 65 * K + 1, from: 64 * K }, { start: 65 * K + 1, end: 65 * K + 2 }]);
    assert.deepEqual(D.plan(map([]), map([["x", 3], ["y", 4]])), [{ start: 0, end: 7 }], "没有能拷的就整个下");
  });

  test("差量下载：按步骤拼出新包，服务器不按范围给时报错", async () => {
    const dir = tmp("t3x-diff-");
    try {
      const A = 70 * 1024; // 比合并的间隔大：x、y 分两次下
      const oldPkg = pack([["a", A], ["b", 7000], ["c", 3000]]);
      const newPkg = pack([["c", 3000], ["x", 2000], ["a", A], ["y", 100]]);
      const base = path.join(dir, "old");
      fs.writeFileSync(base, oldPkg.bytes);
      const URL = `${DL}/v2/new.zip`;
      const fetch = server({ [URL]: newPkg.bytes });
      const ops = D.plan(D.readBlockmap(oldPkg.map), D.readBlockmap(newPkg.map));
      const file = path.join(dir, "new");
      const progress = [];
      const need = await D.assemble({ fetch, url: URL, file, base, ops, onProgress: (got, total) => progress.push([got, total]) });
      assert(fs.readFileSync(file).equals(newPkg.bytes), "拼出来的和新包一样");
      assert.equal(await D.sha512(file), sha(newPkg.bytes));
      assert.equal(need, 2000 + 100);
      assert.deepEqual(fetch.seen, [`${URL} bytes=3000-4999`, `${URL} bytes=${5000 + A}-${5099 + A}`], "只下旧包里没有的");
      assert.deepEqual(progress.at(-1), [2100, 2100]);
      await assert.rejects(D.assemble({ fetch: server({ [URL]: newPkg.bytes }, { noRange: new Set([URL]) }), url: URL, file, base, ops, onProgress() {} }), /没有按范围返回（HTTP 200）/);
      fs.writeFileSync(base, oldPkg.bytes.subarray(0, 100));
      await assert.rejects(D.assemble({ fetch, url: URL, file, base, ops, onProgress() {} }), /旧的官方包比索引短/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const SHA1 = "b".repeat(40);
  const REL = { tag: "v0.6.0", sha: SHA1, owner: "ZiHao256", repo: "t3code-extensions" };
  const SOURCE = `https://codeload.github.com/ZiHao256/t3code-extensions/tar.gz/${SHA1}`;

  test("自动更新（主进程）：Windows 下安装程序，拿缓存里的旧版做差量，拼不成改下整包；官方版比要的新时不下", async () => {
    const dir = tmp("t3x-diff-");
    const quiet = console.error;
    const errors = [];
    console.error = (...a) => errors.push(a.join(" "));
    try {
      const home = path.join(dir, "home");
      const root = updateMain.cacheDir(home, "win32");
      assert.equal(root, path.join(home, "AppData", "Local", "t3code-extensions"));
      fs.mkdirSync(root, { recursive: true });
      const tgz = sourceTarball(dir, { version: "0.6.0", t3Version: "0.1.13" });
      const oldPkg = pack([["a", 5000], ["b", 7000]]);
      const newPkg = pack([["b", 7000], ["x", 300], ["a", 5000]]);
      fs.writeFileSync(path.join(root, "T3-Code-0.1.12-x64.exe"), oldPkg.bytes);
      const NEW = `${DL}/v0.1.13/T3-Code-0.1.13-x64.exe`;
      const files = {
        [SOURCE]: tgz,
        [`${DL}/v0.1.13/latest.yml`]: Buffer.from(yml("T3-Code-0.1.13-x64.exe", newPkg.bytes)),
        [`${DL}/v0.1.12/T3-Code-0.1.12-x64.exe.blockmap`]: oldPkg.map,
        [`${NEW}.blockmap`]: newPkg.map,
        [NEW]: newPkg.bytes,
      };
      const deps = { home, arch: "x64", platform: "win32", official: "0.1.12", progress() {} };
      let fetch = server(files);
      const p = await updateMain.prepare(REL, { ...deps, fetch });
      assert(fs.readFileSync(path.join(p.work, "official.exe")).equals(newPkg.bytes), "Windows 的官方包是安装程序，放在 official.exe");
      assert.deepEqual(fetch.seen.slice(-1), [`${NEW} bytes=7000-7299`], "只下了旧版里没有的那段");
      assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith("T3-Code-")), ["T3-Code-0.1.13-x64.exe"], "新的留在缓存里，旧的删掉");
      assert.deepEqual(errors, []);

      // 服务器不按范围给：改下整包，照样核对
      fs.rmSync(path.join(root, "T3-Code-0.1.13-x64.exe"));
      fs.writeFileSync(path.join(root, "T3-Code-0.1.12-x64.exe"), oldPkg.bytes);
      fetch = server(files, { noRange: new Set([NEW]) });
      const q = await updateMain.prepare(REL, { ...deps, fetch });
      assert(fs.readFileSync(path.join(q.work, "official.exe")).equals(newPkg.bytes));
      assert.equal(fetch.seen.at(-1), NEW, "最后下了整包");
      assert.match(errors.at(-1), /没能差量下载（服务器没有按范围返回（HTTP 200））/);

      // 缓存里没有旧包时，用官方 T3 自己的更新器留下的安装程序（按官方版的版本算）；大小对不上就不用它
      fs.rmSync(path.join(root, "T3-Code-0.1.13-x64.exe"));
      const theirs = path.join(home, "AppData", "Local", "t3code-updater", "installer.exe");
      fs.mkdirSync(path.dirname(theirs), { recursive: true });
      fs.writeFileSync(theirs, oldPkg.bytes);
      fetch = server(files);
      await updateMain.prepare(REL, { ...deps, fetch });
      assert(fetch.seen.includes(`${DL}/v0.1.12/T3-Code-0.1.12-x64.exe.blockmap`) && fetch.seen.at(-1) === `${NEW} bytes=7000-7299`);
      fs.rmSync(path.join(root, "T3-Code-0.1.13-x64.exe"));
      fs.writeFileSync(theirs, "short");
      fetch = server(files);
      await updateMain.prepare(REL, { ...deps, fetch });
      assert.equal(fetch.seen.at(-1), NEW);
      assert.match(errors.at(-1), /分块索引和包的大小对不上/);

      // Windows 的官方包只能把官方版升上去：官方版比要的还新时不下
      fetch = server(files);
      await assert.rejects(updateMain.prepare(REL, { ...deps, official: "0.1.14", fetch }), /官方 T3 Code 已经是 0\.1\.14，比这一版针对的 0\.1\.13 新/);
      assert.deepEqual(fetch.seen, [SOURCE]);
      const same = await updateMain.prepare(REL, { ...deps, official: "0.1.13", fetch });
      assert(!fs.existsSync(path.join(same.work, "official.exe")), "官方版已经是这一版：不下");
    } finally {
      console.error = quiet;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("自动更新（主进程）：Linux 下 AppImage，按架构选官方清单和文件名、按 sha512 核对；官方没有分块索引，不试差量", async () => {
    const dir = tmp("t3x-diff-");
    const saved = process.env.XDG_CACHE_HOME;
    try {
      const home = path.join(dir, "home");
      process.env.XDG_CACHE_HOME = path.join(dir, "xdg");
      const root = updateMain.cacheDir(home, "linux");
      assert.equal(root, path.join(dir, "xdg", "t3code-extensions"));
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, "T3-Code-0.1.12-arm64.AppImage"), "old"); // 旧版：不拿它做差量，留下新的后删掉
      const tgz = sourceTarball(dir, { version: "0.6.0", t3Version: "0.1.13" });
      const arm = Buffer.from("appimage-arm64");
      const x64 = Buffer.from("appimage-x64");
      const files = {
        [SOURCE]: tgz,
        [`${DL}/v0.1.13/latest-linux-arm64.yml`]: Buffer.from(yml("T3-Code-arm64.AppImage", arm)),
        [`${DL}/v0.1.13/T3-Code-arm64.AppImage`]: arm,
        [`${DL}/v0.1.13/latest-linux.yml`]: Buffer.from(yml("T3-Code-x86_64.AppImage", x64)),
        [`${DL}/v0.1.13/T3-Code-x86_64.AppImage`]: x64,
      };
      const deps = { home, arch: "arm64", platform: "linux", official: null, progress() {} };
      let fetch = server(files);
      const p = await updateMain.prepare(REL, { ...deps, fetch });
      assert(fs.readFileSync(path.join(p.work, "official.AppImage")).equals(arm));
      assert.deepEqual(fetch.seen, [SOURCE, `${DL}/v0.1.13/latest-linux-arm64.yml`, `${DL}/v0.1.13/T3-Code-arm64.AppImage`], "官方文件名不带版本；不要分块索引");
      assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith("T3-Code-")), ["T3-Code-0.1.13-arm64.AppImage"], "缓存里的带版本，只留一个");
      fetch = server(files);
      await updateMain.prepare(REL, { ...deps, fetch });
      assert.deepEqual(fetch.seen, [SOURCE, `${DL}/v0.1.13/latest-linux-arm64.yml`], "缓存核对得上：不再下");
      fetch = server(files);
      const q = await updateMain.prepare(REL, { ...deps, arch: "x64", fetch });
      assert.equal(fetch.seen.at(-1), `${DL}/v0.1.13/T3-Code-x86_64.AppImage`);
      assert(fs.readFileSync(path.join(q.work, "official.AppImage")).equals(x64));
      // 下的和清单对不上：删掉、报错，下载目录也不留
      fetch = server({ ...files, [`${DL}/v0.1.13/T3-Code-arm64.AppImage`]: Buffer.from("tampered") });
      const works = () => fs.readdirSync(root).filter((n) => n.startsWith("work-")).length;
      const before = works();
      await assert.rejects(updateMain.prepare(REL, { ...deps, fetch }), /下载的 T3-Code-arm64\.AppImage 校验不对/);
      assert.equal(works(), before);
      assert(!fs.existsSync(path.join(root, "T3-Code-0.1.13-arm64.AppImage")));
      // /opt 里的官方版已经是这一版：从它做，不下
      fetch = server(files);
      const same = await updateMain.prepare(REL, { ...deps, official: "0.1.13", fetch });
      assert(!fs.existsSync(path.join(same.work, "official.AppImage")));
      assert.deepEqual(fetch.seen, [SOURCE]);
    } finally {
      if (saved === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("自动更新（主进程）：Windows 先用本 app 的 exe 装官方版，装好了再起更新器；没装成时不退出", async () => {
    const dir = tmp("t3x-diff-");
    try {
      const home = path.join(dir, "home");
      const tgz = sourceTarball(dir, { version: "0.6.0", t3Version: "0.1.13" });
      const NEW = `${DL}/v0.1.13/T3-Code-0.1.13-x64.exe`;
      const exe = Buffer.from("installer");
      const fetch = server({
        [SOURCE]: tgz,
        [NEW]: exe,
        [`${DL}/v0.1.13/latest.yml`]: Buffer.from(yml("T3-Code-0.1.13-x64.exe", exe)),
        [`https://raw.githubusercontent.com/ZiHao256/t3code-extensions/${SHA1}/package.json`]: Buffer.from(JSON.stringify({ version: "0.6.0", t3Version: "0.1.13" })),
      });
      const spawned = [];
      let quits = 0;
      let officialExit = 1;
      const deps = {
        fetch,
        resolveLatest: async () => ({ repoId: 1471226568, owner: "ZiHao256", repo: "t3code-extensions", ref: "v0.6.0", sha: SHA1 }),
        repoPage: async (owner, repo) => ({ repoId: 1471226568, owner, repo }),
        home,
        arch: "x64",
        platform: "win32",
        official: "0.1.12",
        execPath: "C:\\t3code\\T3 Code (Beta).exe",
        selfExec: "C:\\T3 Code Extensions\\T3 Code Extensions.exe",
        readyTimeout: 2000,
        quit: () => (quits += 1),
        spawn: (cmd, args, opts) => {
          spawned.push({ cmd, args: [...args], opts });
          const child = Object.assign(new EventEmitter(), { unref() {}, kill() {} });
          process.nextTick(() => {
            if (args[1] === "official") {
              if (officialExit) fs.appendFileSync(path.join(updateMain.cacheDir(home, "win32"), "update.log"), "安装官方 T3 Code 0.1.13…\n错误： 官方 T3 Code 正在运行：先退出它，再更新\n");
              child.emit("exit", officialExit, null);
            } else fs.writeFileSync(path.join(args[2], "ready"), "");
          });
          return child;
        },
      };
      const u = updateMain.createUpdater({ version: "0.5.0", runtime: {}, deps: () => deps, emit() {} });
      assert.equal((await u.check()).state.t3x.official, "0.1.13");
      assert.equal((await u.download()).state.status, "downloaded");
      let r = await u.install("0.6.0");
      assert.equal(r.state.message, "官方 T3 Code 正在运行：先退出它，再更新", "装官方版的报错交给 T3 的提示");
      assert.equal(quits, 0);
      assert.deepEqual(spawned.map((s) => [s.cmd, s.args[1]]), [[deps.selfExec, "official"]], "没装成：不起更新器");
      assert.deepEqual([u.state().status, u.state().errorContext], ["available", "install"], "安装程序可能有问题：要重新下载（核对）才能再装");
      assert.equal((await u.install("0.6.0")).accepted, false);
      officialExit = 0;
      fetch.seen.length = 0;
      assert.equal((await u.download()).state.status, "downloaded");
      assert(!fetch.seen.includes(NEW), "缓存里那份核对过了，不再下");
      r = await u.install("0.6.0");
      assert.equal(r.state.message, null);
      assert.equal(quits, 1);
      assert.deepEqual(spawned.slice(1).map((s) => [s.cmd, s.args[1]]), [[deps.selfExec, "official"], [deps.execPath, "update"]], "先装官方版，再用官方版的 exe 起更新器");
      const upd = spawned.at(-1);
      assert.equal(upd.opts.cwd, path.dirname(upd.args[2]), "更新器的当前目录不在安装目录里（不然挪不走）");
      const off = spawned[1].opts;
      assert.deepEqual([off.env.ELECTRON_RUN_AS_NODE, off.windowsHide, off.detached], ["1", true, undefined], "装官方版要等它跑完，不脱离");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
