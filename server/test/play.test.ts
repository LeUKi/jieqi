// 房间里的玩法：推荐、采用、开盲盒、让座抢座、接手、挂机、认输、表情、只发给这一桌的人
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
  r = new Room("r", devConfig({ waitHuman: 20_000, ...over }), engine, () => now);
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
  expect(lastErr("c")).toBe("现在轮到红方，只能推荐红方的着法");
  r.advise("a", 1, m);
  pump();
  expect(lastErr("a")).toBe("对局中不能推荐着法");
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
  expect(msgs("c", (x) => x.kind === "box").pop().text).toBe("A 采用了你推荐的着法，你获得 1 个盲盒，红方获胜后开启");
  expect(msgs("b", (x) => x.kind === "adopt").pop().text).toBe("A 采用了 C 等 2 人推荐的着法，1 人各获得 1 个盲盒");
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
  expect(ev.text).toContain("D 最后 5 步未推荐，盲盒作废");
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
  tick(3_000);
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
  tick(3_000);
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
  tick(3_000);
  tick(4_100);
  expect(t.grabs.length).toBe(0);
  expect(t.seats).toEqual([null, null]);
  r.sit("c", 1);
  expect((t.seats[RED] as any).id).toBe("c");
});

test("中途离座：观战者抢到就接手这一局；没人抢，人和电脑下的这局结束", () => {
  mk({ opponent: "bot" });
  for (const id of ["a", "c"]) r.join(id, id.toUpperCase());
  r.sit("a", 1);
  r.watch("c", 1);
  const t = t1();
  const g = t.game!;
  r.stand("a");
  pump();
  expect(t.grabs.length).toBe(1);
  expect(t.grabs[0].mid).toBe(true);
  now += 800;
  r.grab("c", 1, RED);
  tick(500);
  expect((t.seats[RED] as any).id).toBe("c");
  expect(t.game).toBe(g);
  expect(t.reservedBy[RED]).toBeGreaterThan(0);
  expect(msgs("a", (x) => x.kind === "replaced").pop().text).toBe("C 接替你的座位继续对局");
  // a 去了别的桌，c 也走：桌边没人，这局结束
  r.watch("a", 2);
  r.stand("c");
  pump();
  expect(g.outcome?.reason).toBe("Aborted");
  expect(t.seats).toEqual([null, null]);
});

test("人和人下连续超时：没人抢由电脑接着下；被移出满 3 次 10 分钟内不能入座", async () => {
  mk({ opponent: "human", clock: { base: 60_000, inc: 0, cap: 2_000 } });
  for (const id of ["a", "b"]) r.join(id, id.toUpperCase());
  for (let k = 0; k < 3; k++) {
    r.sit("a", 1);
    r.sit("b", 1);
    const t = t1();
    expect(t.game && !t.game.outcome).toBe(true);
    // 第一次超时：电脑代走一步
    tick(2_100);
    await Bun.sleep(1);
    pump();
    expect(t.game!.moves.length).toBe(1);
    r.move("b", 1, quiet());
    // 第二次：移出座位，桌边没人，电脑接着下
    tick(2_100);
    expect(t.seats[RED]?.kind).toBe("bot");
    expect(msgs("b", (x) => x.text === "无人抢座，由电脑继续对局").length).toBeGreaterThan(0);
    // 收拾：a 去别的桌，b 离座，这一局结束
    r.watch("a", 2);
    r.stand("b");
    tick(3_100);
    expect(t.seats).toEqual([null, null]);
  }
  r.sit("a", 2);
  pump();
  expect(lastErr("a")).toBe("连续超时被移出座位已满 3 次，10 分钟后可再入座");
  now += 10 * 60_000;
  r.sit("a", 2);
  expect(r.players.get("a")!.seat?.table).toBe(2);
});

test("认输：人和人下要双方各走满 10 步", () => {
  // 洗牌是真随机，随便走 20 步偶尔会提前分出胜负：那就换一局再来
  for (let attempt = 0; attempt < 10; attempt++) {
    mk({ opponent: "human" });
    for (const id of ["a", "b"]) r.join(id, id.toUpperCase());
    r.sit("a", 1);
    r.sit("b", 1);
    r.resign("a");
    pump();
    expect(lastErr("a")).toBe("双方各走满 10 步后才可认输，还差 10 步");
    const t = t1();
    for (let i = 0; i < 20 && !t.game!.outcome; i++) r.move(i % 2 ? "b" : "a", 1, quiet());
    if (t.game!.outcome) continue;
    r.resign("a");
    expect(t.game!.outcome as unknown).toEqual({ winner: BLACK, reason: "Resign" });
    expect(r.players.get("b")!.wins).toBe(1);
    return;
  }
  throw new Error("10 局都提前结束了");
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
  expect(lastErr("c")).toBe("该棋手已关闭观战推荐");
  expect(r.tableView(t1()).adviceOpen).toBe(false);
  r.mute("a", false);
  r.advise("c", 1, quiet());
  expect(t1().advice.length).toBe(1);
});
