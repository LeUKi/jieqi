// 房间里的玩法：推荐、采用、开盲盒、让座抢座、对局中空出座位（暂停、接着下、叫电脑）、超时、认输、表情、只发给这一桌的人
import { beforeEach, expect, test } from "bun:test";
import { type Out, Room, type RoomConfig } from "../src/room";
import { BLACK, Pos, RED } from "../src/rules";
import { devConfig } from "../src/server";

/** 假电脑：走第一步合规的 */
const engine = { think: async ({ pos }: { pos: string }) => ({ move: Pos.fromLine(pos)!.legalMoves()[0] ?? null }) } as any;

let now = 1_000_000;
let r: Room;
let out: Out[] = [];
const mk = (over: Partial<RoomConfig> = {}) => {
  r = new Room("r", devConfig(over), engine, () => now);
  out = [];
};
const pump = () => out.push(...r.drain());
const msgs = (to: string, pred: (m: any) => boolean = () => true) => out.filter((o) => (o.to === to || o.to === "all" || (o.to.startsWith("@") && r.audience(to, +o.to.slice(1)))) && pred(o.msg)).map((o) => o.msg as any);
const lastErr = (pid: string) => msgs(pid, (m) => m.t === "error").pop()?.message;
const t1 = () => r.tables[0];
/** 一步不吃子的合规着法：按固定种子随机挑，不走回头路（免得重复局面判和） */
let seed = 1;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const quiet = () => {
  const g = t1().game!;
  const last = g.moves[g.moves.length - 2]?.move;
  const ok = g.legalMoves().filter((m) => !g.pos.cells[m.to] && !(last && m.from === last.to && m.to === last.from));
  return ok.length ? ok[Math.floor(rand() * ok.length)] : g.legalMoves()[0];
};
const tick = (ms = 0) => {
  now += ms;
  r.tick();
  pump();
};

beforeEach(() => {
  now = 1_000_000;
  seed = 1;
});

test("推荐：只能给轮到的一方、合规的着法；同一步合成一张；再点取消；棋手不能推荐", () => {
  mk({ opponent: "human" });
  for (const id of ["a", "b", "c", "d"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.sit("b", 1);
  r.watch("c", 1);
  r.watch("d", 1);
  pump();
  expect(t1().game).not.toBeNull();
  const m = quiet();
  r.advise("c", 1, m);
  r.advise("d", 1, m);
  expect(t1().advice.length).toBe(1);
  expect(t1().advice[0].owners).toEqual(["c", "d"]);
  r.advise("c", 1, m);
  expect(t1().advice[0].owners).toEqual(["d"]);
  // 黑方的子
  const black = Pos.fromLine(t1().game!.pos.toLine())!;
  black.stm = BLACK;
  const bm = black.legalMoves()[0];
  r.advise("c", 1, bm);
  pump();
  expect(lastErr("c")).toBe("现在轮到红方，只能给红方提建议");
  r.advise("a", 1, m);
  pump();
  expect(lastErr("a")).toBe("对局中不能提建议");
  // 发给 @1 的只有这一桌的人收到
  r.join("e", "E");
  r.advise("c", 1, m);
  pump();
  expect(msgs("e", (x) => x.t === "table").length).toBe(0);
  expect(msgs("c", (x) => x.t === "table").length).toBeGreaterThan(0);
});

test("采用：推荐的人各得一个盲盒；棋手的手先停到那个子上以后才推荐的不算", () => {
  mk({ opponent: "human" });
  for (const id of ["a", "b", "c", "d"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.sit("b", 1);
  r.watch("c", 1);
  r.watch("d", 1);
  const m = quiet();
  r.advise("c", 1, m);
  now += 100;
  r.touch("a", 1, m.from);
  now += 100;
  r.advise("d", 1, m);
  r.move("a", 1, m);
  pump();
  expect(t1().boxes.map((b) => b.owner)).toEqual(["c"]);
  expect(t1().boxes[0].first).toBe(true);
  expect(msgs("c", (x) => x.kind === "box").pop().text).toBe("A 采用了你的建议，你获得 1 个盲盒，红方获胜后开启");
  expect(msgs("b", (x) => x.kind === "adopt").pop().text).toBe("A 采用了 C 等 2 人的建议，1 人各获得 1 个盲盒");
  expect(t1().advice.length).toBe(0);
  // 观战者去了别的桌：盲盒作废
  r.watch("c", 2);
  expect(t1().boxes.length).toBe(0);
});

test("获胜开盲盒：最后 5 步没推荐的作废；中了的记上、要签凭证；最多获胜奖励的三成", () => {
  mk({ opponent: "bot" });
  for (const id of ["a", "c", "d"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.watch("c", 1);
  r.watch("d", 1);
  const t = t1();
  // 前几步 d 推荐、被采用；之后 d 不再推荐，c 一直推荐
  for (let i = 0; i < 8; i++) {
    const m = quiet();
    if (i === 0) r.advise("d", 1, m);
    else r.advise("c", 1, m);
    r.move("a", 1, m);
    if (t.game!.outcome) break;
    (r as any).apply(t, quiet(), false);
  }
  expect(t.boxes.some((b) => b.owner === "d")).toBe(true);
  expect(t.boxes.some((b) => b.owner === "c")).toBe(true);
  t.game!.finish(BLACK, "Resign");
  (r as any).finish(t);
  pump();
  const ev = msgs("a", (x) => x.kind === "boxes").pop();
  expect(ev.text).toStartWith("1 号桌开启盲盒：");
  expect(ev.text).toContain("D 最后 5 步没有提建议，盲盒作废");
  const pay = t.result!.pay;
  expect(pay).toBeGreaterThan(0);
  const c = r.players.get("c")!;
  expect(c.got).toBeLessThanOrEqual(Math.ceil(pay * 0.3));
  if (c.got > 0) expect(r.owed.has("c")).toBe(true);
  expect(r.paid).toBe(r.players.get("a")!.got + c.got);
  expect(t.boxes.length).toBe(0);
});

test("离开页面超过 1 分钟，盲盒作废", () => {
  mk({ opponent: "bot" });
  for (const id of ["a", "c"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.watch("c", 1);
  const m = quiet();
  r.advise("c", 1, m);
  r.move("a", 1, m);
  expect(t1().boxes.length).toBe(1);
  r.visible("c", false);
  t1().thinking = true; // 电脑别走
  tick(59_000);
  expect(t1().boxes.length).toBe(1);
  tick(2_000);
  expect(t1().boxes.length).toBe(0);
  expect(msgs("c", (x) => x.kind === "box-void").pop().text).toBe("离开页面超过 1 分钟，持有的盲盒已作废");
});

test("下完让座：桌边的观战者抢；太快的点击不算；刚让座的不参加", () => {
  mk({ opponent: "bot" });
  for (const id of ["a", "c", "d"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.watch("c", 1);
  r.watch("d", 1);
  const t = t1();
  t.game!.finish(RED, "Resign");
  (r as any).finish(t);
  tick(5_000);
  expect(t.seats[RED]).toBeNull();
  expect(t.grabs.length).toBe(1);
  expect(msgs("c", (x) => x.t === "grab").length).toBe(1);
  expect(msgs("a", (x) => x.t === "grab").length).toBe(0);
  r.grab("a", 1, RED);
  pump();
  expect(lastErr("a")).toBe("本局结束，座位交给观战者。座位再次空出时可抢座");
  // d 太快（0.1 秒）不算；c 0.6 秒
  now += 100;
  r.grab("d", 1, RED);
  now += 500;
  r.grab("c", 1, RED);
  tick(500);
  expect((t.seats[RED] as any).id).toBe("c");
  expect(msgs("a", (x) => x.kind === "grab").pop().text).toBe("1 号桌：C 抢到红方座位（0.60 秒）");
  expect(t.game && !t.game.outcome).toBe(true);
});

test("没人抢：让座的人可以再入座；网络慢的人按往返补齐", () => {
  mk({ opponent: "bot" });
  for (const id of ["a", "c", "d"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.watch("c", 1);
  r.watch("d", 1);
  const t = t1();
  t.game!.finish(RED, "Resign");
  (r as any).finish(t);
  tick(5_000);
  // c 网络往返 400 毫秒：0.9 秒到，反应 0.5 秒；d 0.7 秒到，反应 0.7 秒 → c 赢
  r.setRtt("c", 400);
  now += 700;
  r.grab("d", 1, RED);
  now += 200;
  r.grab("c", 1, RED);
  tick(500);
  expect((t.seats[RED] as any).id).toBe("c");
  // 再来一次，没人点：桌子空出来
  t.game!.finish(RED, "Resign");
  (r as any).finish(t);
  tick(5_000);
  tick(4_100);
  expect(t.grabs.length).toBe(0);
  expect(t.seats).toEqual([null, null]);
  r.sit("c", 1);
  expect((t.seats[RED] as any).id).toBe("c");
});

test("和电脑下中途离座：这局结束，不计胜负，桌子空出来", () => {
  mk({ opponent: "bot" });
  for (const id of ["a", "c"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.watch("c", 1);
  const t = t1();
  const g = t.game!;
  r.stand("a");
  pump();
  expect(g.outcome?.reason).toBe("Aborted");
  expect(t.seats).toEqual([null, null]);
  expect(msgs("a", (x) => x.kind === "left").pop().text).toBe("你离开了座位，本局结束，不计胜负");
});

test("有电脑：坐下的人等真人，不会自动换电脑；叫电脑就开局。没有电脑的红包叫不来", () => {
  mk({ opponent: "either" });
  for (const id of ["a", "b"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  tick(10 * 60_000);
  expect(t1().seats[BLACK]).toBeNull();
  expect(t1().game).toBeNull();
  r.callBot("a");
  expect(t1().seats[BLACK]?.kind).toBe("bot");
  expect(t1().game && !t1().game!.outcome).toBe(true);
  mk({ opponent: "human" });
  r.join("a", "A");
  r.sit("a", 1);
  r.callBot("a");
  pump();
  expect(lastErr("a")).toBe("这个红包只和真人下");
  expect(t1().seats[BLACK]).toBeNull();
});

test("人和人下中途离座：暂停，不计时；桌边的人坐下接着下，刚离开的人也能坐回去；剩下的人可以叫电脑", () => {
  mk({ opponent: "either", moveMs: 30_000 });
  for (const id of ["a", "b", "c"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.sit("b", 1);
  r.watch("c", 1);
  const t = t1();
  const g = t.game!;
  r.move("a", 1, quiet());
  r.move("b", 1, quiet());
  r.stand("b");
  pump();
  expect(t.seats[BLACK]).toBeNull();
  expect(g.outcome).toBeNull();
  expect(r.tableView(t).vacant).toBe(BLACK);
  expect(r.tableView(t).moveLeft).toBeNull();
  expect(msgs("c", (x) => x.kind === "vacant").pop().text).toBe("1 号桌：B 离开了座位");
  expect(msgs("b", (x) => x.kind === "left").pop().text).toBe("你离开了座位，连胜中断。座位还空着时可以坐回去接着下");
  // 暂停：轮到 a 也不能走，等多久都不会超时
  r.move("a", 1, quiet());
  pump();
  expect(lastErr("a")).toBe("对方座位空着，等人坐下再走");
  tick(5 * 60_000);
  expect(t.seats[RED]).not.toBeNull();
  // 刚离开的 b 坐回去，接着下，这一步重新计时
  r.sit("b", 1);
  expect((t.seats[BLACK] as any).id).toBe("b");
  expect(t.game).toBe(g);
  expect(t.turnStart).toBe(now);
  expect(t.reservedBy[BLACK]).toBeGreaterThan(0);
  r.move("a", 1, quiet());
  // 轮到 b，b 又走了，c 坐下接着下
  r.stand("b");
  r.sit("c", 1);
  expect((t.seats[BLACK] as any).id).toBe("c");
  pump();
  expect(msgs("a", (x) => x.kind === "took").pop().text).toBe("1 号桌：C 坐到黑方接着下");
  // c 也走了，a 叫电脑接着下
  r.stand("c");
  r.callBot("a");
  expect(t.seats[BLACK]?.kind).toBe("bot");
  expect(t.game).toBe(g);
  // 剩下的人也走了：只剩电脑，这局结束
  r.stand("a");
  expect(g.outcome?.reason).toBe("Aborted");
  expect(t.seats).toEqual([null, null]);
});

test("超时就是离座：人和人下暂停等人；和电脑下这局结束", async () => {
  mk({ opponent: "human", moveMs: 2_000 });
  for (const id of ["a", "b"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.sit("b", 1);
  const t = t1();
  tick(2_100);
  expect(t.seats[RED]).toBeNull();
  expect(t.game!.outcome).toBeNull();
  expect(msgs("b", (x) => x.kind === "vacant").pop().text).toBe("1 号桌：A 超时，已离开座位");
  expect(msgs("a", (x) => x.kind === "left").pop().text).toBe("你超时了，已离开座位，连胜中断。座位还空着时可以坐回去接着下");
  // 没有电脑代走，也不会再超时
  tick(10_000);
  expect(t.game!.moves.length).toBe(0);
  mk({ opponent: "bot", moveMs: 2_000 });
  r.join("a", "A");
  r.sit("a", 1);
  const g = t1().game!;
  tick(2_100);
  expect(g.outcome?.reason).toBe("Aborted");
  expect(t1().seats).toEqual([null, null]);
});

test("认输：随时可以；人和人下也计胜负，同一对人每局都算", () => {
  mk({ opponent: "human" });
  for (const id of ["a", "b"]) r.join(id, id.toUpperCase());
  for (let k = 1; k <= 2; k++) {
    r.sit("a", 1);
    r.sit("b", 1);
    const t = t1();
    r.resign("a");
    expect(t.game!.outcome as unknown).toEqual({ winner: BLACK, reason: "Resign" });
    expect(r.players.get("b")!.wins).toBe(k);
    r.stand("a");
    r.stand("b");
    tick(3_100);
  }
});

test("下完以后：先停 5 秒，桌边有能抢座的人就让座；否则等「再来一局」，都点了才开，每步限时那么久不点就离座；不开新局写原因", () => {
  const lastTable = (pid: string) => msgs(pid, (m) => m.t === "table").pop();
  const tables = (pid: string) => msgs(pid, (m) => m.t === "table").length;
  // 和电脑下：下完等「再来一局」，点了马上开
  mk({ opponent: "bot" });
  for (const id of ["a", "c"]) r.join(id, id.toUpperCase());
  r.caps("a", { again: true });
  r.sit("a", 1);
  const t = t1();
  r.resign("a");
  pump();
  expect(lastTable("a").next).toEqual({ again: [false, false], leave: 30_000 });
  tick(3_000);
  expect(t.game!.outcome).not.toBeNull();
  // 桌边来了能抢座的人：5 秒时让座
  r.watch("c", 1);
  expect((r as any).nextOf(t)).toEqual({ grab: true, ms: 2_000 });
  r.players.get("c")!.watching = null;
  r.again("a");
  pump();
  expect(t.game!.outcome).toBeNull();
  expect(t.game!.moves.length).toBe(0);
  // 不点：30 秒后离座，桌子空出来
  r.resign("a");
  tick(29_000);
  expect(t.seats[RED]).not.toBeNull();
  tick(1_000);
  expect(t.seats).toEqual([null, null]);
  expect(msgs("a", (m) => m.kind === "left").pop().text).toBe("下完后 30 秒没有点「再来一局」，已离座");
  // 临近截止：下完以后推一次原因，「再来一局」点不了，到时离座
  mk({ opponent: "bot", closeAt: now + 2_000 });
  r.join("a", "A");
  r.caps("a", { again: true });
  r.sit("a", 1);
  r.resign("a");
  pump();
  tick(2_500);
  expect(lastTable("a").next).toEqual({ why: "closing", leave: 27_500 });
  const n = tables("a");
  tick(1_000);
  expect(tables("a")).toBe(n);
  r.again("a");
  pump();
  expect(lastErr("a")).toBe("临近截止，不再开新局，可以继续观战");
  tick(27_000);
  expect(t1().seats).toEqual([null, null]);
  // 奖池不够开下一局
  mk({ opponent: "bot" });
  r.join("a", "A");
  r.caps("a", { again: true });
  r.sit("a", 1);
  r.resign("a");
  r.paid = r.cfg.pool;
  pump();
  expect((r as any).nextOf(t1())).toMatchObject({ why: "pool" });
  r.again("a");
  pump();
  expect(lastErr("a")).toBe("奖池余额不足，无法开始新的一局");
  // 人和人下：一边点了等另一边；另一边不点到时离座，点了的人留着等新对手，有人坐下就开
  mk({ opponent: "human" });
  for (const id of ["a", "b", "c"]) {
    r.join(id, id.toUpperCase());
    r.caps(id, { again: true });
  }
  r.sit("a", 1);
  r.sit("b", 1);
  r.resign("b");
  r.again("a");
  pump();
  expect(lastTable("b").next).toEqual({ again: [true, false], leave: 30_000 });
  tick(30_000);
  expect((t1().seats[RED] as any).id).toBe("a");
  expect(t1().seats[BLACK]).toBeNull();
  expect(lastTable("a").result).not.toBeNull();
  r.sit("c", 1);
  expect(t1().game!.outcome).toBeNull();
  expect((t1().seats[BLACK] as any).id).toBe("c");
  // 桌上的人都走了，新来的人坐下：上一局收起来，从一张新桌开始（不会把下完的棋当成在下）
  mk({ opponent: "either" });
  for (const id of ["a", "c"]) {
    r.join(id, id.toUpperCase());
    r.caps(id, { again: true });
  }
  r.sit("a", 1);
  r.callBot("a");
  r.resign("a");
  tick(30_000);
  expect(t1().seats).toEqual([null, null]);
  r.sit("c", 1);
  pump();
  expect(t1().game).toBeNull();
  expect(lastTable("c").result).toBeNull();
  expect(lastTable("c").pos).toBeNull();
  r.callBot("c");
  expect(t1().game!.outcome).toBeNull();
  // 旧网页（没说有「再来一局」按钮）：下完 5 秒后照旧自动接着下
  mk({ opponent: "bot" });
  r.join("a", "A");
  r.sit("a", 1);
  r.resign("a");
  tick(4_900);
  expect(t1().game!.outcome).not.toBeNull();
  tick(100);
  expect(t1().game!.outcome).toBeNull();
});

test("表情：每 3 秒一条；同一条 10 秒内最多 3 次；不认识的不发", () => {
  mk();
  r.join("a", "A");
  r.watch("a", 1);
  r.emote("a", "e:good");
  r.emote("a", "e:good");
  pump();
  expect(lastErr("a")).toBe("每 3 秒可发送一条，3 秒后可再发送");
  now += 3_000;
  r.emote("a", "e:good");
  now += 3_000;
  r.emote("a", "e:good");
  now += 3_000;
  r.emote("a", "e:good");
  pump();
  expect(lastErr("a")).toBe("同一条 10 秒内最多发送 3 次");
  r.emote("a", "t:2");
  r.emote("a", "<script>");
  pump();
  const sent = msgs("a", (x) => x.t === "emote");
  expect(sent.map((x) => x.e)).toEqual(["e:good", "e:good", "e:good", "t:2"]);
  expect(sent[0].no).toBe(1);
});

test("悬赏：对局里人完成的记上，电脑完成的作废；完成的悬赏算进获胜金额", () => {
  mk({ opponent: "bot" });
  r.join("a", "A");
  r.sit("a", 1);
  const t = t1();
  const any = () => {
    const l = t.game!.legalMoves();
    return l[Math.floor(rand() * l.length)];
  };
  let human = 0, bot = 0;
  for (let games = 0; games < 6 && !(human && bot); games++) {
    for (let ply = 0; ply < 300 && !t.game!.outcome; ply++) {
      if (t.game!.pos.stm === RED) r.move("a", 1, any());
      else (r as any).apply(t, any(), false);
    }
    pump();
    human = msgs("a", (x) => x.kind === "bounty" && !x.bot).length;
    bot = msgs("a", (x) => x.kind === "bounty" && x.bot).length;
    t.game = null;
    t.nextAt = 0;
    (r as any).maybeStart(t);
  }
  expect(human).toBeGreaterThan(0);
  expect(bot).toBeGreaterThan(0);
  expect(msgs("a", (x) => x.kind === "bounty" && !x.bot)[0].text).toMatch(/^1 号桌：A 完成悬赏「.+」，本局获胜后发放 \d+\.\d\d$/);
  // 完成的悬赏算进获胜金额
  const before = (r.tableView(t).quotes[0] as any).total;
  t.bounties!.won[RED].push({ key: "x", text: "用炮吃子", tier: 2 });
  const after = (r.tableView(t).quotes[0] as any);
  expect(after.bounties).toBe(Math.floor(6 * 3.3));
  expect(after.total).toBe(before + after.bounties);
});

test("棋手关掉推荐：观战者不能再推荐这一方", () => {
  mk({ opponent: "bot" });
  for (const id of ["a", "c"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.watch("c", 1);
  r.mute("a", true);
  r.advise("c", 1, quiet());
  pump();
  expect(lastErr("c")).toBe("该棋手已关闭观战建议");
  expect(r.tableView(t1()).adviceOpen).toBe(false);
  r.mute("a", false);
  r.advise("c", 1, quiet());
  expect(t1().advice.length).toBe(1);
});
