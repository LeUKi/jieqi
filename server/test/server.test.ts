// 端到端：开服务，两个网页连上来；一个坐下和电脑下（电脑马上坐下），走几步，电脑会回；
// 另一个观战能收到同样的局面；不合规的走法被拒；超时由电脑代走；离座以后桌子空出来。
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Pos } from "../src/rules";
import { devConfig, startServer } from "../src/server";

let srv: ReturnType<typeof startServer>;
const port = 18790 + Math.floor(Math.random() * 1000);

beforeAll(() => {
  srv = startServer({ port, dev: true, config: devConfig({ opponent: "bot", clock: { base: 60_000, inc: 0, cap: 2_000 } }), engines: 2 });
});
afterAll(() => srv.stop());

function client(id: string) {
  const ws = new WebSocket(`ws://localhost:${port}/ws?id=${id}&name=${id}&hb=t1`);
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
  const until = (pred: (m: any) => boolean, ms = 15_000) =>
    new Promise<any>((res, rej) => {
      const hit = [...inbox].reverse().find(pred);
      if (hit) return res(hit);
      waiters.push({ pred, res });
      setTimeout(() => rej(new Error("等不到消息")), ms);
    });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const opened = new Promise((r) => (ws.onopen = r));
  return { ws, inbox, until, send, opened };
}

test("和电脑下：走子、电脑回、观战、拒绝不合规、离座", async () => {
  const a = client("alice");
  const b = client("bob");
  await Promise.all([a.opened, b.opened]);
  await a.until((m) => m.t === "hello");
  b.send({ t: "watch", table: 1 });
  a.send({ t: "sit", table: 1 });
  let tv = await a.until((m) => m.t === "table" && m.no === 1 && m.pos && m.turn === 0);
  expect(tv.seats[0].name).toBe("alice");
  expect(tv.seats[1].kind).toBe("bot");
  expect(tv.commit).toMatch(/^[0-9a-f]{64}$/);
  // 不合规
  a.send({ t: "move", table: 1, from: 0, to: 80 });
  await a.until((m) => m.t === "error" && m.message === "该棋子不能走到这里");
  // 走 4 步，每步等电脑回
  for (let i = 0; i < 4; i++) {
    const pos = Pos.fromLine(tv.pos)!;
    const legal = pos.legalMoves();
    const mv = legal[Math.floor(Math.random() * legal.length)];
    const before = tv.log.length;
    a.send({ t: "move", table: 1, ...mv });
    tv = await a.until((m) => m.t === "table" && m.no === 1 && (m.result || (m.turn === 0 && m.log.length >= before + 2)));
    if (tv.result) break;
  }
  expect(tv.log.length).toBeGreaterThanOrEqual(2);
  // 观战的人收到同样的局面
  const bv = await b.until((m) => m.t === "table" && m.no === 1 && m.pos === tv.pos);
  expect(bv.pos).toBe(tv.pos);
  // 局面里没有暗子的身份：扣着的子一律是 x
  expect(tv.pos).not.toMatch(/[^.xKABNRCPkabnrcp rb0-9 ]/);
  // 离座：桌子空出来
  a.send({ t: "stand" });
  await a.until((m) => m.t === "table" && m.no === 1 && !m.seats[0] && !m.seats[1]);
}, 60_000);

test("超时：第一次电脑代走", async () => {
  const c = client("carol");
  await c.opened;
  await c.until((m) => m.t === "hello");
  c.send({ t: "sit", table: 2 });
  await c.until((m) => m.t === "table" && m.no === 2 && m.pos && m.turn === 0);
  // 一步最多 2 秒：不走，等电脑代走一步，然后电脑自己再走
  const ev = await c.until((m) => m.t === "event" && /本步超时/.test(m.text), 10_000);
  expect(ev.text).toContain("由电脑代走一步");
  const tv = await c.until((m) => m.t === "table" && m.no === 2 && m.log.length >= 2, 15_000);
  expect(tv.log.length).toBeGreaterThanOrEqual(2);
  c.send({ t: "stand" });
}, 40_000);
