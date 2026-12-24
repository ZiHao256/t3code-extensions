"use strict";
// 更新测试共用：假的宿主源码包。
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const updateMain = require("../host/update-main.cjs");

/** 和 GitHub 源码包一样带一层外壳目录的 tar.gz。 */
function sourceTarball(dir, pkg, extra = []) {
  const top = path.join(dir, "pkg", "t3code-extensions-x");
  fs.mkdirSync(top, { recursive: true });
  fs.writeFileSync(path.join(top, "package.json"), JSON.stringify(pkg));
  for (const name of ["install.cjs", ...extra]) fs.writeFileSync(path.join(top, name), "");
  const out = path.join(dir, "src.tgz");
  execFileSync("tar", ["-czf", out, "-C", path.join(dir, "pkg"), "t3code-extensions-x"]);
  return fs.readFileSync(out);
}

/** 像 git archive 那样在包头里写上提交号（pax 全局头）。 */
function withCommit(tgz, sha) {
  const head = Buffer.alloc(1024);
  for (const [at, text] of [[0, "pax_global_header"], [100, "0000666"], [108, "0000000"], [116, "0000000"], [124, "00000000064"], [136, "00000000000"], [148, " ".repeat(8)], [156, "g"], [257, "ustar"], [263, "00"], [512, `52 comment=${sha}\n`]]) head.write(text, at, "latin1");
  head.write(`${head.subarray(0, 512).reduce((a, b) => a + b).toString(8).padStart(6, "0")}\0`, 148, "latin1");
  return zlib.gzipSync(Buffer.concat([head, zlib.gunzipSync(tgz)]));
}

/** update-main.cjs 的 prepare，仓库页默认对得上。 */
const prepare = (release, deps) => updateMain.prepare(release, { repoPage: async (owner, repo) => ({ repoId: 1471226568, owner, repo }), ...deps });

module.exports = { prepare, sourceTarball, withCommit };
