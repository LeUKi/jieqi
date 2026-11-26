// 存档：一个房间存了再读回来一模一样（在下的局重下一遍、钟从现在接着走、盲盒和悬赏都在）；
// 下完的局归档、能核对；中途正在抢座的局恢复时结束；服务重启以后每人的数和凭证都在，先存再签。
import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { Room } from "../src/room";
import { BLACK, Pos, RED } from "../src/rules";
import { devConfig, startServer } from "../src/server";
import { Store } from "../src/store";
import { parseVoucher, Signer } from "../src/voucher";
import { fakeSite, info } from "./fake-site";

const engine = { think: async ({ pos }: { pos: string }) => ({ move: Pos.fromLine(pos)!.legalMoves()[0] ?? null }) } as any;
let seed = 7;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const quiet = (r: Room, no: number) => {
  const g = r.tables[no - 1].game!;
  const last = g.moves[g.moves.length - 2]?.move;
  const ok = g.legalMoves().filter((m) => !g.pos.cells[m.to] && !(last && m.from === last.to && m.to === last.from));
  return ok[Math.floor(rand() * ok.length)] ?? g.legalMoves()[0];
};

test("存了再读回来一模一样；这一步的时间从现在接着走；下完的局归档能核对", () => {
  let now = 5_000_000;
  const store = new Store(":memory:");
  const r = new Room("hb1", devConfig({ opponent: "bot" }), engine, () => now);
  store.create(r);
  for (const id of ["a", "b", "c"]) r.join(id, id.toUpperCase());
  // 1 号桌：a 和电脑下，c 推荐、a 采用，c 得盲盒
  r.sit("a", 1);
  r.watch("c", 1);
  const t1 = r.tables[0];
  for (let i = 0; i < 4; i++) {
    const m = quiet(r, 1);
    r.advise("c", 1, m);
    r.move("a", 1, m);
    (r as any).apply(t1, quiet(r, 1), false);
  }
  expect(t1.boxes.length).toBe(4);
  // 2 号桌：b 赢一局（记上、归档）
  r.sit("b", 2);
  const t2 = r.tables[1];
  r.move("b", 2, quiet(r, 2));
  t2.game!.finish(BLACK, "Resign");
  (r as any).finish(t2);
  expect(r.players.get("b")!.got).toBe(22);
  now += 5_000; // 1 号桌轮到 a，已经用了 5 秒
  r.drain();
  store.save(r);
  expect(r.takeDirty()).toBeNull();

  now += 60_000; // 停了一分钟
  const r2 = store.load("hb1", engine, () => now)!;
  const u1 = r2.tables[0];
  expect(u1.game!.pos.toLine()).toBe(t1.game!.pos.toLine());
  expect(u1.game!.moves.length).toBe(8);
  expect(u1.log).toEqual(t1.log);
  expect(u1.commit).toBe(t1.commit);
  expect(u1.salt).toBe(t1.salt);
  expect(u1.boxes).toEqual(t1.boxes);
  expect(u1.bounties!.open).toEqual(t1.bounties!.open);
  expect(u1.reservedBy).toEqual(t1.reservedBy);
  expect(now - u1.turnStart).toBe(5_000);
  expect(r2.paid).toBe(r.paid);
  expect(r2.players.get("b")!.got).toBe(22);
  expect(r2.players.get("b")!.wins).toBe(1);
  expect(r2.players.get("a")!.seat).toEqual({ table: 1, side: RED });
  expect(r2.players.get("c")!.hiddenSince).toBe(now);
  // 接着下
  r2.move("a", 1, quiet(r2, 1));
  expect(u1.game!.moves.length).toBe(9);
  // 归档：开局承诺能核对
  const games = store.games("hb1");
  expect(games.length).toBe(1);
  const gm = games[0];
  expect(new Bun.CryptoHasher("sha256").update(gm.salt + gm.deck).digest("hex")).toBe(gm.commit);
  expect(gm.result!.pay).toBe(22);
  expect(gm.seats[0]).toEqual({ kind: "human", id: "b", name: "B" });
  // 没结束的红包在启动时读回来
  expect(store.openRooms()).toEqual(["hb1"]);
});

test("对局中空出座位：重启后人和人下的接着等人坐下；只剩电脑的这局结束、归档", () => {
  const store = new Store(":memory:");
  const r = new Room("hb2", devConfig({ opponent: "either" }), engine);
  store.create(r);
  for (const id of ["a", "b", "c"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.sit("b", 1);
  r.move("a", 1, quiet(r, 1));
  r.stand("b");
  r.sit("c", 2);
  r.callBot("c");
  r.move("c", 2, quiet(r, 2));
  // 2 号桌只剩电脑的情形：存档里 c 的座位空着
  store.save(r);
  const r2 = store.load("hb2", engine)!;
  expect(r2.tables[0].game!.outcome).toBeNull();
  expect(r2.tableView(r2.tables[0]).vacant).toBe(BLACK);
  r2.sit("b", 1);
  expect((r2.tables[0].seats[BLACK] as any).id).toBe("b");
  // 2 号桌：c 没有了（存档里删掉），只剩电脑，这局结束
  const r3 = Room.restore("hb3", r.cfg, { paid: 0, ended: null, players: [], tables: [{ no: 2, data: r.saveTable(r.tables[1]) }] }, engine);
  expect(r3.tables[1].game!.outcome!.reason).toBe("Aborted");
  expect(r3.tables[1].seats).toEqual([null, null]);
});

// ---------- 服务重启 ----------
const PAGE = "https://jieqi.example";
const DB = `${import.meta.dir}/../../data/test-${process.pid}.sqlite`;
let site: Awaited<ReturnType<typeof fakeSite>>;
let signer: Signer;

beforeAll(async () => {
  site = await fakeSite({ page: PAGE });
  site.infos.set("hb1", info());
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  signer = new Signer({ ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid: "t1" });
  await Bun.write(`${import.meta.dir}/../../data/.keep`, "");
});
afterAll(() => {
  site.stop();
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) {
    try {
      unlinkSync(f);
    } catch {}
  }
});

function client(port: number) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { Origin: PAGE } } as any);
  const inbox: any[] = [];
  const waiters: { pred: (m: any) => boolean; res: (m: any) => void }[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    inbox.push(m);
    for (let i = waiters.length - 1; i >= 0; i--)
      if (waiters[i].pred(m)) {
        waiters[i].res(m);
        waiters.splice(i, 1);
      }
  };
  const until = (pred: (m: any) => boolean, ms = 5_000) =>
    new Promise<any>((res, rej) => {
      const hit = [...inbox].reverse().find(pred);
      if (hit) return res(hit);
      waiters.push({ pred, res });
      setTimeout(() => rej(new Error("等不到消息")), ms);
    });
  return { ws, until, send: (m: unknown) => ws.send(JSON.stringify(m)), opened: new Promise((r) => (ws.onopen = r)) };
}
async function login(port: number, sub: string) {
  const c = client(port);
  await c.opened;
  const { nonce } = await c.until((m) => m.t === "nonce");
  c.send({ t: "auth", token: await site.token({ nonce, sub, username: `u${sub}` }) });
  await c.until((m) => m.t === "hello");
  return c;
}

test("服务重启：每人的数还在，补发的凭证和重启前一样；先存档再签凭证", async () => {
  const port = 20790 + Math.floor(Math.random() * 1000);
  const store1 = new Store(DB);
  const s1 = startServer({ port, engines: 1, site: site.site, page: PAGE, judge: "jq", signer, dev: false, log: () => {}, store: store1 });
  const c1 = await login(port, "20010");
  const room = s1.rooms.get("hb1")!;
  const p = room.players.get("20010")!;
  p.got = 66;
  p.wins = 2;
  (room as any).markP(p);
  room.owed.add("20010");
  const v1 = await c1.until((m) => m.t === "voucher");
  // 凭证到网页时，存档里已经是 66
  const row = store1.db.query("SELECT data FROM players WHERE room = 'hb1' AND id = '20010'").get() as { data: string };
  expect(JSON.parse(row.data).got).toBe(66);
  c1.ws.close();
  s1.stop();
  store1.close();

  const store2 = new Store(DB);
  const s2 = startServer({ port: port + 1, engines: 1, site: site.site, page: PAGE, judge: "jq", signer, dev: false, log: () => {}, store: store2 });
  expect(s2.rooms.has("hb1")).toBe(true);
  const c2 = await login(port + 1, "20010");
  const hello = await c2.until((m) => m.t === "hello");
  expect(hello.you.got).toBe(66);
  expect(hello.you.wins).toBe(2);
  const v2 = await c2.until((m) => m.t === "voucher");
  expect(parseVoucher(v2.voucher)).toEqual(parseVoucher(v1.voucher));
  c2.ws.close();
  s2.stop();
  store2.close();
});
