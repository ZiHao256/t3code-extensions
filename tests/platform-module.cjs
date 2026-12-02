"use strict";
// 只替换被测模块的平台，不改全局 process；macOS 的断言在 Linux 上也照跑。
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
module.exports = (file, platform) => {
  const filename = path.resolve(__dirname, file);
  const mod = { exports: {} };
  new Function("require", "module", "process", fs.readFileSync(filename, "utf8"))(createRequire(filename), mod, { ...process, platform });
  return mod.exports;
};

// 归属测试里的假服务不读请求，客户端主动断开时 Linux 会给它 ECONNRESET。
// 只处理测试文件直接创建的服务；真正宿主的 socket 和其他错误照常失败。
module.exports.socketFixtures = (fn) => async () => {
  if (process.platform !== "linux") return fn();
  const assert = require("node:assert/strict");
  const net = require("node:net");
  const create = net.createServer;
  net.createServer = function (...args) {
    const fixture = new Error().stack.split("\n")[2]?.includes(`${path.sep}tests${path.sep}server-tests.cjs:`);
    const server = create.apply(this, args);
    if (fixture) server.on("connection", (socket) => socket.on("error", (error) => assert.equal(error.code, "ECONNRESET")));
    return server;
  };
  try { return await fn(); } finally { net.createServer = create; }
};
