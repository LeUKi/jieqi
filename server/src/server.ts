// 游戏服务：HTTP + WebSocket。一个红包一个房间（Room）。
//
// 认人（开发包 AGENTS.md「后端认人和读红包」）：
//   1. 网页连 /ws，服务先推 { t: "nonce", nonce }。
//   2. 网页 hb.identity({ nonce }) 拿到令牌，发 { t: "auth", token }。
//   3. 服务验令牌（auth.ts），按令牌里的 hongbao 读红包信息（hongbao.ts）：核对是自己的判定器、
//      在领取范围里，才进房间；不在范围的回 { t: "denied", why: "not_in_scope" } 并断开。
//   令牌过期（10 分钟）不影响已经连上的；断线重连再走一遍。
// 本机试玩：DEV=1 时可以用网址里的 ?id=&name=&hb= 直接进，房间用默认参数（测试用）。
//
// 网页发来的消息（JSON）：
//   { t: "nonce" }          要一个新的 nonce（上一个用掉了）
//   { t: "auth", token }
//   { t: "watch", table }   看一桌
//   { t: "sit", table }     入座
//   { t: "move", table, from, to }
//   { t: "stand" }          离座
//   { t: "bot" }            坐着等对手（或对局中对方离开了）时叫电脑来下
//   { t: "claim" }          现在领取
//   { t: "voucher" }        再要一张最新的凭证
//   { t: "rank", on }       打开、关上排行榜（打开时推 { t: "rank", rows, me, total }，变了再推，最多每秒一次）
//   { t: "resign" }         认输
//   { t: "again" }          下完以后再来一局（两边都点了才开；每步限时那么久不点就离座）
//   { t: "caps", again }    网页会什么：again 是有「再来一局」按钮（没说过的旧网页下完 5 秒后照旧自动接着下）
//   { t: "advise", table, from, to }   推荐一步（同一步再发一次是取消）
//   { t: "touch", table, from }        棋手拿起一个子（大家看得到手停在哪；之后推荐这个子的不得盲盒）
//   { t: "mute", on }       棋手关掉（打开）观战推荐
//   { t: "grab", table, side }         抢座
//   { t: "emote", e }       表情（e:good…）或快捷消息（t:0–7）
//   { t: "visible", on }    网页到前台、切到后台
//   { t: "pong", n }        回服务的 ping（量网络往返，抢座时补齐）
// 服务推给网页的：nonce、denied、hello、room（大厅）、table（一桌的公开状态）、you（自己的数）、
//   voucher（{ voucher, got, wins, claim }，网页马上 hb.submit）、event（动态）、grab（给你的抢座按钮）、
//   box（你的盲盒开出了多少）、hand（棋手的手停在哪）、emote、ping、error（for: advice / grab / emote 时是那个面板的）

import { Auth, inScope, newNonce } from "./auth";
import { EnginePool } from "./engine";
import { HongbaoInfos, roomConfigOf } from "./hongbao";
import { Room, type RoomConfig } from "./room";
import { loadOrCreateKey, writeJudgeBundle } from "./judge-bundle";
import { Store } from "./store";
import { Signer } from "./voucher";
import { readFileSync, statSync } from "node:fs";

const DEV = process.env.DEV === "1";
const ENGINE = process.env.JQENGINE ?? new URL("../../target/release/jqengine", import.meta.url).pathname;

export function devConfig(over: Partial<RoomConfig> = {}): RoomConfig {
  return {
    tables: 8,
    opponent: "either",
    pay: { cap: 330, wins: 5, bonus: 1 },
    level: 2,
    moveMs: 30_000,
    pool: 10_000,
    openedAt: 0,
    closeAt: null,
    deadlineAt: null,
    sender: null,
    notes: [],
    ...over,
  };
}

type Conn = { room: Room | null; id: string; name: string; nonce: string | null; origin: string | null; ping: { n: number; at: number } | null; seen: number };
type WS = import("bun").ServerWebSocket<Conn>;

export interface ServerOptions {
  port?: number;
  engines?: number;
  /** 红包站（不写就只能 DEV 进） */
  site?: string;
  /** 网页的来源 */
  page?: string;
  /** 自己的判定器编号 */
  judge?: string;
  signer?: Signer | null;
  /** 存档（不给就只在内存里，测试用） */
  store?: Store | null;
  /** DEV 进来的房间用的配置 */
  config?: RoomConfig;
  dev?: boolean;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  /** 改房间配置（本机联调用：模拟器的时间是假的，忽略截止） */
  adjust?: (cfg: RoomConfig) => RoomConfig;
  /** 网页的文件夹（正式部署时网页和 /ws 同一个来源）；不给就不托管网页 */
  web?: string;
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };

// 网页脚本的版本：所有 .js 的内容指纹。index.html 里的脚本地址带上 ?v=版本，app.js 引的模块用 import map 也带上，
// 发新版后浏览器和 Cloudflare 认的是新地址（Cloudflare 会把短缓存改成 4 小时，不带版本时新网页会配上旧脚本）。
// 带版本的文件可以长缓存。按修改时间判断要不要重算，本机改了文件刷新就是新的。
function webVersions(dir: string) {
  let stamp = "", ver = "", files: string[] = [];
  return () => {
    // judge/ 是给红包站取的判定器，每次启动重签，不算进网页的版本
    const list = [...new Bun.Glob("**/*.js").scanSync(dir)].filter((p) => !p.startsWith("judge/")).sort();
    const now = list.map((p) => `${p}:${statSync(`${dir}/${p}`).mtimeMs}`).join("|");
    if (now !== stamp) {
      const h = new Bun.CryptoHasher("sha1");
      for (const p of list) { h.update(p); h.update(readFileSync(`${dir}/${p}`)); }
      stamp = now; ver = h.digest("hex").slice(0, 10); files = list;
    }
    return { ver, files };
  };
}
/** 给网页里本站的脚本加上版本，模块前面放一个 import map */
export function versionedHtml(html: string, ver: string, files: string[]): string {
  const map = { imports: Object.fromEntries(files.map((p) => [`./${p}`, `./${p}?v=${ver}`])) };
  return html
    .replace(/(<script\b[^>]*\bsrc=")([\w./-]+\.js)(")/g, `$1$2?v=${ver}$3`)
    .replace(/<script type="module"/, `<script type="importmap">${JSON.stringify(map)}</script>\n<script type="module"`);
}

export function startServer(opts: ServerOptions = {}) {
  const dev = opts.dev ?? DEV;
  const log = opts.log ?? ((l: string) => console.log(l));
  const engine = new EnginePool(ENGINE, opts.engines ?? 3);
  const auth = opts.site && opts.page && opts.judge ? new Auth({ site: opts.site, page: opts.page, judge: opts.judge, fetch: opts.fetch }) : null;
  const infos = opts.site ? new HongbaoInfos(opts.site, { fetch: opts.fetch }) : null;
  const HB = "https://hb.lafi.sh";
  const sdkSite = opts.site?.startsWith("https://") ? new URL(opts.site).origin : null;
  const webVer = opts.web ? webVersions(opts.web) : null;
  const rooms = new Map<string, Room>();
  const store = opts.store ?? null;
  // 启动：没结束的红包都读回来（在下的局接着走钟，电脑接着下）
  if (store) for (const id of store.openRooms()) {
    const r = store.load(id, engine);
    if (r) rooms.set(id, r);
  }
  /** 找房间：内存里的，存档里的，都没有就新开一个 */
  const roomFor = (id: string, cfg: () => RoomConfig) => {
    let r = rooms.get(id) ?? store?.load(id, engine) ?? null;
    if (!r) {
      r = new Room(id, cfg(), engine);
      store?.create(r);
    }
    rooms.set(id, r);
    return r;
  };
  /** 红包信息上次读的时间（状态 30 秒读一次） */
  const checked = new Map<string, number>();
  const sockets = new Map<string, Set<WS>>();

  const send = (ws: WS, msg: unknown) => ws.send(JSON.stringify(msg));
  const live = (room: Room, pid: string) => (sockets.get(room.id + "|" + pid)?.size ?? 0) > 0;
  const toPlayer = (room: Room, pid: string, msg: unknown) => {
    const text = JSON.stringify(msg);
    for (const ws of sockets.get(room.id + "|" + pid) ?? []) ws.send(text);
  };

  /** 签凭证：owed 里的人各签一张最新的 */
  const issue = async (room: Room) => {
    if (!room.owed.size) return;
    const ids = [...room.owed];
    room.owed.clear();
    for (const pid of ids) {
      const p = room.players.get(pid);
      if (!p || (p.got <= 0 && !p.claimed)) continue;
      if (!opts.signer) {
        toPlayer(room, pid, { t: "error", message: "服务没有配置签名钥匙，无法记上奖励" });
        continue;
      }
      const voucher = await opts.signer.sign({ openedAt: room.cfg.openedAt ?? 0, id: pid, cumulative: p.got, wins: p.wins, claim: p.claimed });
      toPlayer(room, pid, { t: "voucher", voucher, got: p.got, wins: p.wins, claim: p.claimed });
    }
  };

  const flush = (room: Room) => {
    // 先存档再发消息、签凭证：凭证上的累计一定已经存下了
    try {
      store?.save(room);
    } catch (e) {
      log(`存档出错：${(e as Error).message}`);
    }
    for (const ev of room.drain()) {
      const text = JSON.stringify(ev.msg);
      for (const [key, set] of sockets) {
        if (!key.startsWith(room.id + "|")) continue;
        const pid = key.slice(room.id.length + 1);
        const hit = ev.to === "all" || ev.to === pid || (ev.to.startsWith("@") && room.audience(pid, Number(ev.to.slice(1))));
        if (hit) for (const ws of set) ws.send(text);
      }
    }
    issue(room).catch((e) => log(`签凭证出错：${(e as Error).message}`));
  };

  /** 隔 30 秒读一次红包信息：结束了就停，暂停了不开新局 */
  const refresh = async (room: Room) => {
    if (!infos || room.ended) return;
    const at = checked.get(room.id) ?? 0;
    if (Date.now() - at < 30_000) return;
    checked.set(room.id, Date.now());
    const info = await infos.get(room.id);
    if (info === "missing") room.end("红包已不存在");
    else if (info?.status === "ended") room.end("红包已结束");
    else if (info) room.paused = !!info.paused;
    flush(room);
  };

  const timer = setInterval(() => {
    for (const r of rooms.values()) {
      r.tick();
      flush(r);
      refresh(r).catch(() => {});
    }
  }, 200);
  // 每 15 秒量一次网络往返，也当心跳：45 秒没收到这个连接的任何消息（连回音都没有）就断开它，
  // 手机换网、电脑睡醒后浏览器发现不了的死连接不会一直算在线
  let pingN = 0;
  const pinger = setInterval(() => {
    pingN++;
    const now = Date.now();
    for (const set of sockets.values())
      for (const ws of set) {
        if (now - ws.data.seen > 45_000) {
          ws.close(4008, "no pong");
          continue;
        }
        ws.data.ping = { n: pingN, at: now };
        send(ws, { t: "ping", n: pingN });
      }
  }, 15_000);

  const enter = (ws: WS, room: Room, id: string, name: string) => {
    ws.data.room = room;
    ws.data.id = id;
    ws.data.name = name;
    const key = room.id + "|" + id;
    if (!sockets.has(key)) sockets.set(key, new Set());
    sockets.get(key)!.add(ws);
    room.join(id, name);
    room.resend(id);
    flush(room);
    ws.data.ping = { n: -1, at: Date.now() };
    send(ws, { t: "ping", n: -1 });
  };

  const login = async (ws: WS, token: string) => {
    const nonce = ws.data.nonce;
    ws.data.nonce = null;
    if (!auth || !infos) return send(ws, { t: "denied", why: "unavailable", message: "服务还没有接上红包站" });
    const v = await auth.verify(token, nonce);
    if ("why" in v) {
      log(`令牌不对：${v.why}`);
      ws.data.nonce = newNonce();
      return send(ws, { t: "denied", why: "token", message: "身份核对没有通过，请重试", nonce: ws.data.nonce });
    }
    const c = v.claims;
    const info = await infos.get(c.hongbao);
    if (info === null) return send(ws, { t: "denied", why: "unavailable", message: "暂时读不到红包信息，请稍后再试" });
    if (info === "missing" || info.status === "draft") return send(ws, { t: "denied", why: "missing", message: "没有这个红包" });
    if (info.judge?.id !== opts.judge) return send(ws, { t: "denied", why: "missing", message: "这个红包不是混乱揭棋" });
    if (!inScope(info.scope, c)) {
      send(ws, { t: "denied", why: "not_in_scope", message: "你不在这个红包的领取范围内" });
      return ws.close(4003, "not_in_scope");
    }
    const fresh = !rooms.has(info.id);
    const room = roomFor(info.id, () => {
      const cfg = roomConfigOf(info);
      return opts.adjust ? opts.adjust(cfg) : cfg;
    });
    if (fresh) checked.set(info.id, Date.now());
    if (info.status === "ended") room.end("红包已结束");
    room.paused = !!info.paused;
    enter(ws, room, String(c.sub), c.username);
  };

  const server = Bun.serve<Conn>({
    port: opts.port ?? 8790,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/health") return new Response("ok");
      if (url.pathname === "/ws") {
        const origin = req.headers.get("origin");
        // 只放行自己网页的来源（DEV 时不管）
        if (!dev && opts.page && origin !== opts.page) return new Response("来源不对", { status: 403 });
        const data: Conn = { room: null, id: "", name: "", nonce: null, origin, ping: null, seen: Date.now() };
        const id = url.searchParams.get("id");
        if (dev && id) {
          data.id = id;
          data.name = url.searchParams.get("name") ?? id;
          data.room = roomFor(url.searchParams.get("hb") ?? "test", () => opts.config ?? devConfig());
        }
        if (srv.upgrade(req, { data })) return undefined;
        return new Response("要 WebSocket", { status: 400 });
      }
      // 网页：只给 web 文件夹里的文件，不许 .. 跳出去
      if (opts.web && req.method === "GET") {
        const rel = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
        if (!rel.includes("..") && /^\/[\w./-]+$/.test(rel)) {
          const ext = rel.slice(rel.lastIndexOf("."));
          const f = Bun.file(opts.web + rel);
          const v = webVer?.();
          // 带着当前版本的脚本长缓存；网页本身和别的文件每次都问一下
          const fresh = ext === ".js" && !!v && url.searchParams.get("v") === v.ver;
          const headers = { "content-type": TYPES[ext], "cache-control": fresh ? "public, max-age=31536000, immutable" : ext === ".html" || ext === ".js" ? "no-cache" : "public, max-age=300" };
          if (ext === ".html")
            return f.exists().then(async (ok) => {
              if (!ok) return new Response("没有这个文件", { status: 404 });
              let html = await f.text();
              // SDK 只和加载它的那个站说话：网页写的是 hb.lafi.sh 的，Stage 等别的红包站换成那个站的
              if (sdkSite && sdkSite !== HB) html = html.replaceAll(`${HB}/sdk/`, `${sdkSite}/sdk/`);
              return new Response(v ? versionedHtml(html, v.ver, v.files) : html, { headers });
            });
          return f.exists().then((ok) => (ok && TYPES[ext] ? new Response(f, { headers }) : new Response("没有这个文件", { status: 404 })));
        }
      }
      return new Response("混乱揭棋服务", { status: 404 });
    },
    websocket: {
      open(ws) {
        if (ws.data.room) return enter(ws, ws.data.room, ws.data.id, ws.data.name);
        ws.data.nonce = newNonce();
        send(ws, { t: "nonce", nonce: ws.data.nonce });
      },
      async message(ws, raw) {
        ws.data.seen = Date.now();
        let m: { t: string; table?: number; from?: number; to?: number; token?: string; side?: number; on?: boolean; e?: string; n?: number; again?: boolean };
        try {
          m = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (m.t === "nonce") {
          ws.data.nonce = newNonce();
          send(ws, { t: "nonce", nonce: ws.data.nonce });
          return;
        }
        if (m.t === "auth" && typeof m.token === "string" && !ws.data.room) {
          await login(ws, m.token);
          return;
        }
        const { room, id } = ws.data;
        if (!room) return;
        if (m.t === "watch" && m.table) room.watch(id, m.table);
        else if (m.t === "sit" && m.table) room.sit(id, m.table);
        else if (m.t === "move" && m.table && m.from !== undefined && m.to !== undefined) room.move(id, m.table, { from: m.from, to: m.to });
        else if (m.t === "stand") room.stand(id);
        else if (m.t === "bot") room.callBot(id);
        else if (m.t === "again") room.again(id);
        else if (m.t === "caps") room.caps(id, m);
        else if (m.t === "claim") room.claim(id);
        else if (m.t === "voucher") room.resend(id);
        else if (m.t === "resign") room.resign(id);
        else if (m.t === "advise" && m.table && Number.isInteger(m.from) && Number.isInteger(m.to)) room.advise(id, m.table, { from: m.from!, to: m.to! });
        else if (m.t === "touch" && m.table && Number.isInteger(m.from)) room.touch(id, m.table, m.from!);
        else if (m.t === "mute") room.mute(id, !!m.on);
        else if (m.t === "grab" && m.table && (m.side === 0 || m.side === 1)) room.grab(id, m.table, m.side);
        else if (m.t === "emote" && typeof m.e === "string") room.emote(id, m.e);
        else if (m.t === "visible") room.visible(id, !!m.on);
        else if (m.t === "rank") room.rankOn(id, !!m.on);
        else if (m.t === "pong" && ws.data.ping && m.n === ws.data.ping.n) {
          room.setRtt(id, Date.now() - ws.data.ping.at);
          ws.data.ping = null;
        }
        flush(room);
      },
      close(ws) {
        const { room, id } = ws.data;
        if (!room) return;
        sockets.get(room.id + "|" + id)?.delete(ws);
        // 最后一个连接断了：当作切到后台（重连就回来，超过 1 分钟盲盒作废）
        if (!live(room, id)) {
          room.visible(id, false);
          room.offline(id);
          flush(room);
        }
      },
    },
  });
  return {
    server,
    rooms,
    stop() {
      clearInterval(timer);
      clearInterval(pinger);
      server.stop(true);
      for (const r of rooms.values()) store?.save(r);
      engine.close();
    },
  };
}

if (import.meta.main) {
  const env = process.env;
  // 签名钥匙：KEY_JWK（整段），或者 KEY_FILE（服务器上：没有就生成一把，私钥只在这个文件里），本机默认 secrets/k1.jwk
  let jwk = env.KEY_JWK ? JSON.parse(env.KEY_JWK) : null;
  if (!jwk && env.KEY_FILE) jwk = await loadOrCreateKey(env.KEY_FILE, env.KEY_ID ?? "s1");
  if (!jwk) jwk = await Bun.file(new URL("../../secrets/k1.jwk", import.meta.url).pathname).json().catch(() => null);
  const signer = jwk ? new Signer(jwk) : null;
  if (!signer && !DEV) throw new Error("没有签名钥匙：设 KEY_JWK 或 KEY_FILE");
  const dbPath = env.DB ?? new URL("../../data/jieqi.sqlite", import.meta.url).pathname;
  await Bun.write(new URL("../../data/.keep", import.meta.url).pathname, "");
  const store = new Store(dbPath);
  // 网页的规则、悬赏模板和 three.js、Motion：本机每次启动生成一遍；设了 WEB 的（镜像里）构建时已经生成好
  if (!env.WEB) {
    const { buildWeb } = await import("../scripts/build-web");
    await buildWeb();
  }
  // 这份服务对应的判定器（公钥、网页地址换好，测试凭证重签），发布时从 <网页>/judge/ 取
  const web = env.WEB ?? new URL("../../web", import.meta.url).pathname;
  const judgeDir = env.JUDGE_SRC ?? new URL("../../judge", import.meta.url).pathname;
  if (jwk && env.PAGE && (await Bun.file(`${judgeDir}/judge.js`).exists())) {
    const b = await writeJudgeBundle({ judgeDir, outDir: `${web}/judge`, jwk, page: env.PAGE });
    console.log(`判定器：${env.PAGE.replace(/\/$/, "")}/judge/judge.js 和 tests.json（钥匙 ${b.kid}）`);
  }
  const s = startServer({
    store,
    web,
    port: Number(env.PORT ?? 8790),
    engines: Number(env.ENGINES ?? 3),
    site: env.SITE ?? "https://hb.lafi.sh",
    page: env.PAGE,
    judge: env.JUDGE_ID,
    signer,
  });
  // 停服（docker stop、Ctrl+C）前存一遍
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.on(sig, () => {
      s.stop();
      store.close();
      process.exit(0);
    });
  console.log(`混乱揭棋服务：http://localhost:${s.server.port}（DEV=${DEV ? 1 : 0}，红包站 ${env.SITE ?? "https://hb.lafi.sh"}，网页 ${env.PAGE ?? "未设"}，判定器 ${env.JUDGE_ID ?? "未设"}）`);
}
