/* T3X_SERVER_HOST_V1 */
// 注入 T3 后台主模块（server-*.mjs）：从 T3X_SERVER_DIR 加载后台扩展，给它们 t3x 接口。
// Antigravity driver 里的补丁通过 globalThis.__t3xServer 问这里有没有扩展接手额度，有就交给它读（没有就照 T3 自己读）。
// 目录由 Electron 主进程写（server-main.cjs）：index.json 列出启用的扩展，code/<id>/<sha256>.mjs 是代码，data/<id>/ 归扩展自己用。
export function t3xCreateServerHost({ dir, log = console, importModule = (href) => import(href), rpcRetryMs = 5000 } = {}) {
  const ID_RE = /^[a-z0-9][a-z0-9.-]{1,63}$/;
  const DRIVERS = new Set(["antigravity"]); // 目前只有这一处读取接上了扩展
  const KIND_ORDER = { session: 0, weekly: 1, monthly: 2, other: 3 }; // 和 T3 的 WINDOW_KIND_ORDER 一致
  const READ_TIMEOUT_MS = 60_000;
  const ACTIVATE_TIMEOUT_MS = 10_000; // 一个扩展的 import / activate 卡住时，别挡住整个重载队列
  const CALL_NAME_RE = /^[A-Za-z][\w.-]{0,63}$/; // 和 server-main.cjs 一致
  const CALL_TIMEOUT_MS = 50_000; // 比主进程的 60 秒短：超时说明从这里出，带上调用名
  const CALL_MAX = 256 << 10; // 请求、结果都按 UTF-8 字节算，和 server-main.cjs 一致
  const RESULT_MAX = 4 << 20;
  const EVENTS_CALL = "@events"; // 窗口来取 t3x.emit 推的事件（background.js 的 listenEvents）；CALL_NAME_RE 不收 @，不会和扩展登记的重名
  const EVENTS_WAIT_MS = 25_000; // 没有新事件时最多挂这么久，比 CALL_TIMEOUT_MS 短
  const EVENTS_KEEP = { count: 200, bytes: 8 << 20 }; // 留着给窗口取的，超过就丢最早的
  const EVENTS_BATCH = 1 << 20; // 一次最多给这么多，剩下的下一次给
  const EVENT_MAX = 256 << 10;
  const REQUEST_DEADLINE_MS = 10_000; // 连上以后这么久还没收到完整请求就断开
  const sources = new Map(); // driver -> { id, read }
  const loaded = new Map(); // id -> { sha256, version, alive, disposers }
  const status = {}; // id -> { state: "running" | "error", error?, sha256, version }
  let uiLang = "en"; // 窗口同步时带来的界面语言
  let indexGen = null; // 已经应用的 index.json 的 SHA-256：主进程转来的调用带着它写过的那份，对不上就先重载
  let node = null;
  let started = null;
  let chain = Promise.resolve();
  let timer = null;
  // 接手额度的来源（包括“启用了却没加载起来”）每变一次加一；Antigravity provider 的补丁等它变了就重新读
  let sourcesVersion = 0;
  const sourceWaiters = new Set();
  function sourcesChanged() {
    sourcesVersion += 1;
    for (const resolve of sourceWaiters) resolve();
    sourceWaiters.clear();
  }

  const builtins = async () =>
    (node ??= {
      fs: await import("node:fs/promises"),
      fsSync: await import("node:fs"),
      path: await import("node:path"),
      url: await import("node:url"),
      crypto: await import("node:crypto"),
      net: await import("node:net"),
    });

  function unload(id) {
    const mod = loaded.get(id);
    if (!mod) return;
    loaded.delete(id);
    mod.alive = false;
    for (const wake of [...mod.events.waiters]) wake();
    for (const fn of mod.disposers.splice(0).reverse()) {
      try {
        fn();
      } catch (error) {
        log.error(`[t3x] 后台扩展 ${id} 停用时出错`, error);
      }
    }
  }

  function makeApi(id, mod, path) {
    return Object.freeze({
      id,
      version: mod.version,
      /** 扩展自己的数据目录（不保证已存在）；卸载扩展时整个删掉。 */
      dataDir: path.join(dir, "data", id),
      log: (...args) => log.info(`[t3x:${id}]`, ...args),
      /** 界面语言（"zh" | "en"），切换后下一次读取就是新值（apiVersion 6）。 */
      lang: () => uiLang,
      /** 处理窗口里 host.server.call(name, data)：fn(data) 的返回值（可以是 Promise）要能转成 JSON（apiVersion 6）。 */
      handle(name, fn) {
        if (!mod.alive) throw new Error("扩展已停用");
        if (typeof name !== "string" || !CALL_NAME_RE.test(name)) throw new Error(`调用名无效：${String(name).slice(0, 80)}`);
        if (typeof fn !== "function") throw new Error("handle 需要处理函数");
        mod.handlers.set(name, fn);
        const off = () => {
          if (mod.handlers.get(name) === fn) mod.handlers.delete(name);
        };
        mod.disposers.push(off);
        return off;
      },
      /** 推一个事件给窗口里的 host.server.on(event, fn)（apiVersion 10）。没有窗口在听时不排队补发，界面打开时应先取一次完整状态。 */
      emit(event, data) {
        if (!mod.alive) return; // 停用时还在路上的回调照样会走到这里；在事件回调里抛错会让整个 T3 后台退出
        if (typeof event !== "string" || !CALL_NAME_RE.test(event)) throw new Error(`事件名无效：${String(event).slice(0, 80)}`);
        const text = JSON.stringify(data ?? null);
        if (Buffer.byteLength(text) > EVENT_MAX) throw new Error(`${event} 的数据超过 256 KB`);
        const { events } = mod;
        events.list.push({ seq: ++events.seq, event, data: JSON.parse(text), size: Buffer.byteLength(text) }); // 存副本：调用方之后改了也不影响
        events.bytes += events.list.at(-1).size;
        while (events.list.length > EVENTS_KEEP.count || events.bytes > EVENTS_KEEP.bytes) events.bytes -= events.list.shift().size;
        for (const wake of [...events.waiters]) wake();
      },
      usage: Object.freeze({
        /** 接手某个 provider 的额度读取。read(ctx) 返回 { windows: [{ id, label, kind, usedPercent, resetsAt?, windowDurationMins? }] }，出错就抛。 */
        registerSource({ driver, read } = {}) {
          if (!mod.alive) throw new Error("扩展已停用");
          if (!DRIVERS.has(driver)) throw new Error(`不支持的额度来源：${driver}`);
          if (typeof read !== "function") throw new Error("registerSource 需要 read 函数");
          const owner = sources.get(driver);
          if (owner && owner.id !== id) throw new Error(`${driver} 的额度已经由 ${owner.id} 接手`);
          if (owner?.read === read) return owner.off; // 同一个回调再登记不算来源变了：不然每次读都登记一遍的扩展会让读取一直作废、重读
          const entry = { id, read };
          sources.set(driver, entry);
          sourcesChanged();
          const off = () => {
            if (sources.get(driver) !== entry) return;
            sources.delete(driver);
            sourcesChanged();
          };
          entry.off = off;
          mod.disposers.push(off);
          return off;
        },
      }),
    });
  }

  async function writeStatus() {
    const { fs, path, crypto } = await builtins();
    const file = path.join(dir, "status.json");
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify({ updatedAt: new Date().toISOString(), extensions: status }, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(tmp, file);
  }

  async function loadOnce() {
    const { fs, path, url, crypto } = await builtins();
    let index;
    try {
      const text = await fs.readFile(path.join(dir, "index.json"), "utf8");
      indexGen = crypto.createHash("sha256").update(text).digest("hex");
      index = JSON.parse(text);
    } catch (error) {
      if (error.code !== "ENOENT") return log.error("[t3x] 读取后台扩展索引失败", error); // 半截的索引不当成“全部停用”
      index = { extensions: [] };
    }
    if (!Array.isArray(index?.extensions)) return log.error("[t3x] 后台扩展索引格式不对，保持现状"); // 只有明确的空数组才是“全部停用”
    uiLang = index.lang === "zh" ? "zh" : "en";
    const wanted = new Map();
    for (const e of index.extensions) {
      const ok = typeof e?.id === "string" && ID_RE.test(e.id) && typeof e.sha256 === "string" && /^[0-9a-f]{64}$/.test(e.sha256) && e.file === `code/${e.id}/${e.sha256}.mjs`;
      if (ok) wanted.set(e.id, e);
      else log.error("[t3x] 忽略无效的后台扩展条目", e?.id);
    }
    for (const [id, mod] of [...loaded]) if (wanted.get(id)?.sha256 !== mod.sha256) unload(id);
    for (const id of Object.keys(status)) if (!wanted.has(id)) delete status[id];
    for (const [id, e] of wanted) {
      if (loaded.has(id)) continue;
      const file = path.join(dir, e.file);
      const mod = { sha256: e.sha256, version: typeof e.version === "string" ? e.version : "", alive: true, disposers: [], handlers: new Map(), events: { epoch: crypto.randomUUID(), seq: 0, list: [], bytes: 0, waiters: new Set() } };
      try {
        const code = await fs.readFile(file);
        if (crypto.createHash("sha256").update(code).digest("hex") !== e.sha256) throw new Error("文件和索引里的 SHA-256 不一致");
        loaded.set(id, mod);
        // 超时后 unload 会把 mod.alive 置 false：晚到的 activate 再登记来源会被拒绝，返回的清理函数也会马上调用。
        const off = await withTimeout(
          (async () => {
            const exported = await importModule(url.pathToFileURL(file).href);
            if (typeof exported?.activate !== "function") throw new Error("后台脚本没有导出 activate(t3x)");
            const off = await exported.activate(makeApi(id, mod, path));
            if (typeof off === "function" && !mod.alive) off();
            return off;
          })(),
          ACTIVATE_TIMEOUT_MS,
          `加载超过 ${ACTIVATE_TIMEOUT_MS / 1000} 秒`,
        );
        if (typeof off === "function") mod.disposers.push(off);
        status[id] = { state: "running", sha256: e.sha256, version: mod.version };
      } catch (error) {
        unload(id);
        status[id] = { state: "error", error: describe(error, 500), sha256: e.sha256, version: mod.version };
        log.error(`[t3x] 后台扩展 ${id} 加载失败`, error);
      }
    }
    await writeStatus();
  }

  /** 串行重载：主进程连写几次时不会两次加载交错。 */
  function reload() {
    chain = chain.then(loadOnce).catch((error) => log.error("[t3x] 加载后台扩展失败", error));
    return chain;
  }

  // 主进程转来的 host.server.call：一条连接一次调用，读一行 {ext, name, data}，回一行 {ok, result | error}。
  // 能连上 socket 的只有这个用户（目录 0700），和能改 code/ 目录的是同一批人，所以不再另做认证。
  function serve(conn) {
    let buf = "";
    let size = 0;
    conn.setEncoding("utf8");
    conn.setTimeout(REQUEST_DEADLINE_MS, () => conn.destroy());
    conn.on("error", () => {}); // 主进程超时后先断开：写回复时的 EPIPE 不用管
    conn.on("data", (chunk) => {
      buf += chunk;
      size += Buffer.byteLength(chunk);
      if (size > CALL_MAX + 1024) return conn.destroy();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      conn.removeAllListeners("data");
      conn.setTimeout(0); // 处理函数自己有超时
      answer(buf.slice(0, nl)).then((reply) => conn.end(`${reply}\n`));
    });
  }

  /**
   * 窗口取事件：cursor = { epoch, seq } 是它已经收到哪儿。第一次来（没有 cursor）只告诉它现在的位置；
   * 扩展重新加载过（epoch 变了）就马上从头给。没有新的就等一会儿再答。missed：中间有它没收到、这里也给不出来的。
   */
  async function nextEvents(mod, cursor) {
    const { events } = mod;
    const at = () => ({ epoch: events.epoch, seq: events.seq });
    if (!cursor) return { cursor: at(), events: [] };
    const from = cursor.epoch === events.epoch ? cursor.seq : 0;
    if (cursor.epoch === events.epoch && events.seq <= from && mod.alive) {
      await new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          events.waiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, EVENTS_WAIT_MS);
        events.waiters.add(wake);
      });
    }
    const missed = cursor.epoch !== events.epoch || (events.list[0]?.seq ?? from + 1) > from + 1;
    const batch = [];
    let bytes = 0;
    for (const { seq, event, data, size } of events.list) {
      if (seq <= from) continue;
      if (batch.length && bytes + size > EVENTS_BATCH) break;
      batch.push({ seq, event, data });
      bytes += size;
    }
    return { cursor: { epoch: events.epoch, seq: batch.at(-1)?.seq ?? events.seq }, events: batch.map(({ event, data }) => ({ event, data })), missed };
  }

  async function answer(line) {
    try {
      const { ext, name, data, gen } = JSON.parse(line);
      // 窗口刚同步完（换版本、切语言）时文件监视还没触发重载：按主进程写的那份索引先重载，否则等正在进行的重载
      if (typeof gen === "string" && gen !== indexGen) await reload();
      else await chain;
      const mod = loaded.get(ext);
      const fn = !mod?.alive ? undefined : name === EVENTS_CALL ? (cursor) => nextEvents(mod, cursor) : mod.handlers.get(name);
      if (!fn) throw new Error(mod?.alive ? `${ext} 没有登记 ${name}` : `后台扩展 ${ext} 没有在运行`);
      const result = await withTimeout(
        Promise.resolve().then(() => fn(data)),
        CALL_TIMEOUT_MS,
        `${name} 超过 ${CALL_TIMEOUT_MS / 1000} 秒没有结果`,
      );
      const reply = JSON.stringify({ ok: true, result: result ?? null });
      if (Buffer.byteLength(reply) > RESULT_MAX) throw new Error(`${name} 的结果超过 4 MB`);
      return reply;
    } catch (error) {
      return JSON.stringify({ ok: false, error: describe(error, 500) });
    }
  }

  const answering = (net, sock) =>
    new Promise((resolve) => {
      const c = net.connect(sock);
      c.once("connect", () => (c.destroy(), resolve(true)));
      c.once("error", () => resolve(false));
    });

  // 另一个后台还在用这个 socket（T3 重启后台的空档、多起了一个后台）就不抢，过一会儿再看，它退了再接手。
  // 同名的不是 socket（文件、符号链接）不删也不用。
  async function listen() {
    const { fs, path, net, crypto } = await builtins();
    if (process.platform === "win32") return listenPipe(fs, path, net, crypto);
    const sock = path.join(dir, "rpc.sock");
    const st = await fs.lstat(sock).catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
    if (st && !st.isSocket()) throw new Error(`${sock} 不是 socket，不删也不用`);
    if (st && !(await answering(net, sock))) await fs.rm(sock, { force: true }); // 上次的后台留下的
    const server = net.createServer(serve);
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(sock, resolve);
      });
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
      setTimeout(() => listen().catch((e) => log.error("[t3x] 开不了后台调用通道", e)), rpcRetryMs).unref?.();
      return;
    }
    await fs.chmod(sock, 0o600);
    server.on("error", (error) => log.error("[t3x] 后台调用通道出错", error));
    server.unref();
  }

  // Windows 的 Node 只能用 named pipe：名字随机，和本进程的 pid 一起写进 rpc.pipe 给主进程读（server-main.cjs 的 rpcPath）。
  // pipe 名字谁都列得出来，后台退了以后别的用户就能开同名的：主进程只连 pid 还活着的（活着时默认 DACL 不让别的用户开同名实例）。
  // 和 Unix 一样：另一个后台还活着就不抢，过一会儿再看，它退了再接手。
  async function listenPipe(fs, path, net, crypto) {
    const file = path.join(dir, "rpc.pipe");
    const other = await fs.readFile(file, "utf8").then(JSON.parse).catch(() => null); // 没有、读不了、内容坏了都当没人占着
    if (Number.isSafeInteger(other?.pid) && other.pid > 0 && other.pid !== process.pid && pidAlive(other.pid)) {
      setTimeout(() => listen().catch((e) => log.error("[t3x] 开不了后台调用通道", e)), rpcRetryMs).unref?.();
      return;
    }
    const name = `\\\\.\\pipe\\t3x-${crypto.randomUUID()}`;
    const server = net.createServer(serve);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(name, resolve);
    });
    try {
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ name, pid: process.pid }), { mode: 0o600 });
      await fs.rename(tmp, file);
    } catch (error) {
      server.close(); // 没写出去就没人会连，别留着
      throw error;
    }
    server.on("error", (error) => log.error("[t3x] 后台调用通道出错", error));
    server.unref();
  }

  const pidAlive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false; // 不存在，或者是别的用户的进程
    }
  };

  /** T3 后台启动时开始（补丁里调用；hasSource 也会兜底调用），之后盯着目录变化。先开监视再首次加载：加载期间窗口改了索引也不会漏。 */
  function start() {
    if (!dir) return Promise.resolve();
    started ??= (async () => {
      const { fs, fsSync } = await builtins();
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      // 代码和 socket 都在这里：必须是自己的真目录（不是符号链接），别人进不来
      const st = await fs.lstat(dir);
      if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid())) throw new Error(`${dir} 不是自己的目录（可能是符号链接），不加载后台扩展`);
      if (st.mode & 0o077) await fs.chmod(dir, 0o700);
      // 调用通道开不起来不挡加载：额度读取照常，只是 host.server.call 会报“还没准备好”
      await listen().catch((error) => log.error("[t3x] 开不了后台调用通道", error));
      const watcher = fsSync.watch(dir, (_event, name) => {
        if (name && name !== "index.json") return; // 自己写的 status.json、rpc.sock 不触发
        clearTimeout(timer);
        timer = setTimeout(reload, 300);
      });
      watcher.on("error", (error) => log.error("[t3x] 监视后台扩展目录失败", error));
      watcher.unref?.();
      await reload();
    })().catch((error) => {
      started = null; // 下次用到时重试
      log.error("[t3x] 启动后台扩展失败", error);
    });
    return started;
  }

  function normalizeWindows(windows) {
    if (!Array.isArray(windows)) return [];
    const out = new Map();
    for (const w of windows.slice(0, 32)) {
      if (!w || typeof w.id !== "string" || !/^[\w.:-]{1,80}$/.test(w.id) || typeof w.label !== "string" || !w.label.trim()) continue;
      if (typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) continue;
      const resetsAt = typeof w.resetsAt === "string" && Number.isFinite(Date.parse(w.resetsAt)) ? new Date(w.resetsAt).toISOString() : undefined;
      const mins = Number.isSafeInteger(w.windowDurationMins) && w.windowDurationMins > 0 ? w.windowDurationMins : undefined; // T3 的 schema 要整数
      out.set(w.id, {
        id: w.id,
        label: w.label.trim().slice(0, 80),
        kind: Object.hasOwn(KIND_ORDER, w.kind) ? w.kind : "other",
        usedPercent: Math.max(0, Math.min(100, w.usedPercent)),
        ...(resetsAt ? { resetsAt } : {}),
        ...(mins ? { windowDurationMins: mins } : {}),
      });
    }
    return [...out.values()].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id.localeCompare(b.id));
  }

  /** 扩展抛出的东西可能是任何值（getter 会抛、toString 会抛），取说明时不能再抛。 */
  function describe(error, max) {
    try {
      return String(error?.message ?? error).slice(0, max) || "未知错误";
    } catch {
      return "未知错误";
    }
  }

  function withTimeout(promise, ms, message) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
  }

  const unavailable = (checkedAt, message) => ({ checkedAt, windows: [], unavailable: { reason: "probeFailed", message } });

  return {
    /** 有没有扩展接手这个 provider 的额度。没有（包括接手的扩展没加载起来）时 T3 自己读；加载失败的原因在扩展卡片上。 */
    async hasSource(driver) {
      await start();
      await chain; // 等正在进行的重载结束：换版本的空档里别当成没有扩展接手
      return sources.has(driver);
    },
    /**
     * 交给扩展读额度，转成 T3 的 usageLimits；从不 reject（T3 那边按 Effect.promise 调用）。
     * 读的时候来源换了（扩展停用、升级、被别的接手、交回 T3）返回 null：这次结果作废，调用方按现在的来源再读。
     * 超时只是不再等：扩展的 read 停不下来，可能还在跑。
     */
    async readUsage(driver, ctx) {
      const checkedAt = new Date().toISOString();
      const src = sources.get(driver);
      if (!src) return null;
      const stale = () => sources.get(driver) !== src;
      const skipped = Symbol("skipped");
      let timeout;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => (stale() ? skipped : src.read(Object.freeze({ ...ctx })))),
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error(`超过 ${READ_TIMEOUT_MS / 1000} 秒没有结果`)), READ_TIMEOUT_MS);
          }),
        ]);
        if (result === skipped || stale()) return null;
        const windows = normalizeWindows(result?.windows);
        return windows.length ? { checkedAt, windows } : unavailable(checkedAt, `${src.id}：没有返回额度`);
      } catch (error) {
        return stale() ? null : unavailable(checkedAt, `${src.id}：${describe(error, 300)}`);
      } finally {
        clearTimeout(timeout);
      }
    },
    /** 来源的版本号；whenSourcesChange(version, signal?) 在它变了以后兑现（已经变了就马上兑现），signal 中止时撤掉等待（provider 关掉时）。 */
    sourcesVersion: () => sourcesVersion,
    whenSourcesChange(version, signal) {
      if (version !== sourcesVersion || signal?.aborted) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          sourceWaiters.delete(done);
          signal?.removeEventListener?.("abort", done);
          resolve();
        };
        sourceWaiters.add(done);
        signal?.addEventListener?.("abort", done, { once: true });
      });
    },
    waiterCount: () => sourceWaiters.size,
    reload,
    start,
    status: () => structuredClone(status),
  };
}
