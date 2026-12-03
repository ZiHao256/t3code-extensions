/* T3X_UPDATE_DIFF_V1 */
// 追加到 T3 Electron 主进程（main.cjs）末尾，接在 update-main.cjs 前面：官方 T3 安装包的差量下载（update-main.cjs 用）。
// 官方每个包旁边有 .blockmap（gzip 的 JSON：按内容切的块的校验和、大小，electron-updater 用它做差量更新）。手上有旧版的包时，
// 新包里旧包已有的块从本地拷，其余按范围下载，拼好后由调用方按官方 latest*.yml 的 sha512 核对；拼不成时调用方改下整包。
const t3xUpdateDiff = (() => {
  const fs = require("node:fs");
  const zlib = require("node:zlib");
  const crypto = require("node:crypto");
  const { Readable } = require("node:stream");

  const MERGE_GAP = 64 << 10; // 两段要下的之间只隔着不到 64 KB 能拷的：连着一起下，多下一点、少发请求
  const COPY_CHUNK = 4 << 20;
  const fail = (msg) => {
    throw new Error(`t3x: ${msg}`);
  };

  /** 官方 latest*.yml 里 name 这一项：{ sha512（base64）, size }。 */
  function manifestEntry(text, name) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = String(text).match(new RegExp(`^\\s*- url: ${esc}\\s*\\r?\\n\\s*sha512: ([A-Za-z0-9+/]+={0,2})\\s*\\r?\\n\\s*size: (\\d+)\\s*$`, "m"));
    if (!m) fail(`官方的更新清单里没有 ${name}`);
    return { sha512: m[1], size: Number(m[2]) };
  }

  /** .blockmap 的内容 → { checksums, sizes, total }；格式不对、解压后超过 maxOutput 就报错。 */
  function readBlockmap(buf, maxOutput = 64 << 20) {
    let file;
    try {
      const map = JSON.parse(zlib.gunzipSync(buf, { maxOutputLength: maxOutput }).toString("utf8"));
      file = map?.version === "2" && map.files?.length === 1 ? map.files[0] : null;
    } catch {
      file = null;
    }
    const { checksums, sizes } = file ?? {};
    if (!file || (file.offset ?? 0) !== 0 || !Array.isArray(checksums) || !Array.isArray(sizes) || checksums.length !== sizes.length || checksums.some((c) => typeof c !== "string") || sizes.some((s) => !Number.isSafeInteger(s) || s <= 0)) {
      fail("官方包的分块索引格式不对");
    }
    return { checksums, sizes, total: sizes.reduce((a, b) => a + b, 0) };
  }

  /**
   * 拼新包的步骤：[{ start, end, from? }]，start/end 是在新包里的位置；有 from 的从旧包的 from 处拷，没有的下载。
   * 校验和、大小都一样的块才拷；相邻的同类合并，要下的段之间隔着不到 MERGE_GAP 的拷贝时连着一起下。
   */
  function plan(oldMap, newMap) {
    const at = new Map();
    let p = 0;
    oldMap.sizes.forEach((size, i) => {
      const key = `${oldMap.checksums[i]}/${size}`;
      if (!at.has(key)) at.set(key, p);
      p += size;
    });
    const ops = [];
    let pos = 0;
    newMap.sizes.forEach((size, i) => {
      const block = { start: pos, end: pos + size, from: at.get(`${newMap.checksums[i]}/${size}`) };
      pos += size;
      const last = ops.at(-1);
      if (block.from === undefined) {
        let k = ops.length;
        while (k > 0 && ops[k - 1].from !== undefined) k--; // 末尾连着的拷贝
        const prev = ops[k - 1];
        if (prev && block.start - prev.end <= MERGE_GAP) {
          ops.length = k;
          prev.end = block.end;
        } else ops.push({ start: block.start, end: block.end });
      } else if (last?.from !== undefined && last.end === block.start && last.from + (last.end - last.start) === block.from) last.end = block.end;
      else ops.push(block);
    });
    return ops;
  }

  /** 按 plan 把新包拼到 file：base 是旧包。返回下载了多少字节。onProgress(已下载, 要下载)。服务器不按范围给时报错。 */
  async function assemble({ fetch, url, file, base, ops, onProgress }) {
    const need = ops.reduce((n, op) => n + (op.from === undefined ? op.end - op.start : 0), 0);
    let got = 0;
    onProgress(0, need);
    const old = await fs.promises.open(base, "r");
    let out;
    // 写满 len 字节（文件句柄的 write 可能只写一部分）
    const write = async (buf, len, pos) => {
      for (let done = 0; done < len; ) done += (await out.write(buf, done, len - done, pos + done)).bytesWritten;
    };
    try {
      out = await fs.promises.open(file, "w", 0o600);
      for (const op of ops) {
        if (op.from !== undefined) {
          for (let off = 0; off < op.end - op.start; off += COPY_CHUNK) {
            const len = Math.min(COPY_CHUNK, op.end - op.start - off);
            const buf = Buffer.allocUnsafe(len);
            const { bytesRead } = await old.read(buf, 0, len, op.from + off);
            if (bytesRead !== len) fail("旧的官方包比索引短");
            await write(buf, len, op.start + off);
          }
          continue;
        }
        const res = await fetch(url, { headers: { Range: `bytes=${op.start}-${op.end - 1}` } });
        const range = /^bytes (\d+)-(\d+)\//.exec(res.headers.get("content-range") ?? "");
        if (res.status !== 206 || Number(range?.[1]) !== op.start || Number(range?.[2]) !== op.end - 1) {
          await res.body?.cancel();
          fail(`服务器没有按范围返回（HTTP ${res.status}）`);
        }
        let at = op.start;
        for await (const chunk of Readable.fromWeb(res.body)) {
          if (at + chunk.length > op.end) fail("服务器返回的内容比请求的多");
          await write(chunk, chunk.length, at);
          at += chunk.length;
          got += chunk.length;
          onProgress(got, need);
        }
        if (at !== op.end) fail("分段没有下载完整");
      }
    } finally {
      try {
        await out?.close();
      } finally {
        await old.close();
      }
    }
    return need;
  }

  /** 文件的 sha512（base64，和 latest*.yml 的写法一样）。 */
  async function sha512(file) {
    const hash = crypto.createHash("sha512");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest("base64");
  }

  return { MERGE_GAP, manifestEntry, readBlockmap, plan, assemble, sha512 };
})();
// @node-only
module.exports = t3xUpdateDiff;
