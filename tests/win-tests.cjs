"use strict";
// Windows 版（lib/install-win.cjs）：补丁分到两个 asar、主进程开头的设置、自动更新只认下载目录。
// 完整安装、快捷方式、更新器换目录、静默装官方版需要在 Windows 上对着官方版实跑。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { writeAsar } = require("../lib/asar.cjs");
const updateMain = require("../host/update-main.cjs");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** 写一个只有这些文件的 asar（key 用 / 分隔）。 */
function fakeAsar(file, entries) {
  const header = { files: {} };
  const files = new Map();
  for (const key of Object.keys(entries)) {
    const parts = key.split("/");
    let node = header;
    for (const dir of parts.slice(0, -1)) node = node.files[dir] ??= { files: {} };
    files.set(key, (node.files[parts.at(-1)] = { offset: "0", size: 0 }));
  }
  writeAsar({ header, files, read: (key) => Buffer.from(entries[key]) }, new Map(), file);
}

/** 在 mac 上也能加载：install-win.cjs 加载时读这两个目录（这里的测试只拼路径，不往里写）。 */
const APPDATA = process.env.APPDATA ?? path.join(os.tmpdir(), "t3x-fake", "Roaming");
function loadInstallWin() {
  const saved = { LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA };
  process.env.LOCALAPPDATA ??= path.join(os.tmpdir(), "t3x-fake", "Local");
  process.env.APPDATA = APPDATA;
  try {
    return require("../lib/install-win.cjs");
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  }
}

module.exports = (test) => {
  test("Windows 安装：补丁分到目标所在的 asar，找不到位置的报出来", () => {
    const base = tmp("t3x-win-");
    try {
      const win = loadInstallWin();
      fakeAsar(path.join(base, "app.asar"), { "apps/desktop/dist-electron/main.cjs": "main" });
      fakeAsar(path.join(base, "server.asar"), { "apps/server/dist/server-abc.mjs": "server", "apps/server/dist/client/x.js": "x" });
      const main = { label: "主进程", targetRegex: /^apps\/desktop\/dist-electron\/main\.cjs$/ };
      const server = { label: "后台", targetRegex: /^apps\/server\/dist\/server-\w+\.mjs$/ };
      const seen = [];
      win.byArchive(base, [main, server], (file, asar, list) => seen.push([path.basename(file), list.map((p) => p.label), asar.files.size]));
      assert.deepEqual(seen, [["app.asar", ["主进程"], 1], ["server.asar", ["后台"], 2]]);
      const lost = { label: "不存在的模块", targetRegex: /^nope$/ };
      assert.throws(() => win.byArchive(base, [main, lost], () => {}), /找不到这些补丁的位置：不存在的模块/);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("Windows 安装：主进程开头设好环境变量，开始菜单快捷方式补上 AppUserModelID（只改指向自己的）", async () => {
    const win = loadInstallWin();
    const appData = APPDATA;
    {
      const lnk = path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "T3 Code Extensions.lnk");
      const run = async ({ isolated = false, exists = true, target = "C:\\App\\T3 Code Extensions.exe", id = "" } = {}) => {
        const text = win.mainPatch(isolated).apply("globalThis.mainRan = process.env.T3CODE_DISABLE_AUTO_UPDATE;");
        const writes = [];
        const electron = {
          app: { whenReady: async () => {} },
          shell: {
            readShortcutLink: (p) => (assert.equal(p, lnk), { target, appUserModelId: id }),
            writeShortcutLink: (...args) => writes.push(args),
          },
        };
        const ctx = vm.createContext({
          process: { env: {}, execPath: "c:\\app\\t3 code extensions.exe" },
          require: (m) => (m === "electron" ? electron : m === "node:fs" ? { existsSync: (p) => (assert.equal(p, lnk), exists) } : assert.fail(m)),
          console,
        });
        vm.runInContext(text, ctx);
        await new Promise((r) => setImmediate(r));
        return { text, env: { ...ctx.process.env }, mainRan: ctx.mainRan, writes: JSON.parse(JSON.stringify(writes)) }; // vm 里建的对象原型不同
      };
      const shared = await run();
      assert(shared.text.startsWith("/* T3X_WIN_MAIN_V1 */\n"), "标记在最前面");
      assert.deepEqual(shared.env, { T3CODE_DISABLE_AUTO_UPDATE: "1", T3CODE_DESKTOP_APP_USER_MODEL_ID: "local.t3-extensions.app" });
      assert.equal(shared.mainRan, "1", "T3 的代码在设好以后才跑");
      assert.deepEqual(shared.writes, [[lnk, "update", { appUserModelId: "local.t3-extensions.app" }]]);
      const isolated = await run({ isolated: true });
      assert.equal(isolated.env.T3CODE_HOME, path.join(appData, "t3-extensions-profile", "t3-home"));
      assert.equal(isolated.env.T3CODE_PORT, "3775");
      assert.deepEqual((await run({ id: "local.t3-extensions.app" })).writes, [], "已经设好了不再写");
      assert.deepEqual((await run({ target: "C:\\Other\\app.exe" })).writes, [], "指向别处的快捷方式不动");
      assert.deepEqual((await run({ exists: false })).writes, [], "没有快捷方式不建");
    }
  });

  test("Windows 自动更新：主进程读官方版的版本号（自己解 asar 头，读完就关）", () => {
    const dir = tmp("t3x-win-");
    try {
      fs.mkdirSync(path.join(dir, "resources"));
      fakeAsar(path.join(dir, "resources", "app.asar"), { "apps/x.js": "x", "package.json": JSON.stringify({ name: "t3", version: "0.1.13" }) });
      assert.equal(updateMain.officialVersionAsar(dir), null, "没有官方 exe：当没装");
      fs.writeFileSync(path.join(dir, "T3 Code (Beta).exe"), "");
      assert.equal(updateMain.officialVersionAsar(dir), "0.1.13");
      fs.writeFileSync(path.join(dir, "resources", "app.asar"), "bad");
      assert.equal(updateMain.officialVersionAsar(dir), null, "读不了当没装");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  if (process.platform === "win32") {
    test("Windows 签名校验：能读真实签名，区分发布者不符和文件无法读取", () => {
      const win = loadInstallWin();
      // 用系统自带的已签名文件验证校验路径，避免依赖本机是否安装了 T3 Code。
      const signedByMicrosoft = path.join(process.env.SystemRoot, "System32", "cmd.exe");
      assert.throws(() => win.verifyOfficial(signedByMicrosoft), {
        code: "ERR_ASSERTION",
        message: /官方签名校验失败.*Valid\|CN=Microsoft/,
      });

      const missingExe = path.join(__dirname, "不存在的官方程序.exe");
      assert.throws(() => win.verifyOfficial(missingExe), {
        message: /Windows 无法读取官方签名：[\s\S]*不存在的官方程序\.exe/,
      });
    });
  }

  test("Windows 自动更新：更新器和装官方版只认主进程建的下载目录，别的目录不碰", async () => {
    const win = loadInstallWin();
    const dir = tmp("t3x-work-");
    try {
      fs.writeFileSync(path.join(dir, "official.exe"), "x");
      await assert.rejects(win.update(dir), /不是自动更新的下载目录/);
      assert.throws(() => win.official(dir), /不是自动更新的下载目录/);
      assert.deepEqual(fs.readdirSync(dir), ["official.exe"], "没报到、没动文件");
      assert.equal(win.CACHE_DIR, updateMain.cacheDir(os.homedir(), "win32"), "和主进程的下载目录在同一个地方");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
