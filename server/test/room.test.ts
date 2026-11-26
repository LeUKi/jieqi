// 房间：临近截止不开新局、截止时没下完的不算、对局中不能领取、暂停时不开新局
import { expect, test } from "bun:test";
import { Room } from "../src/room";
import { devConfig } from "../src/server";

const noEngine = null as any;

test("临近截止不开新局", () => {
  let now = 1_000;
  const r = new Room("r", devConfig({ opponent: "bot", closeAt: 2_000, deadlineAt: 3_000 }), noEngine, () => now);
  r.join("a", "A");
  now = 2_000;
  r.sit("a", 1);
  expect(r.drain().some((e: any) => e.msg.t === "error" && e.msg.message.startsWith("临近截止"))).toBe(true);
  expect(r.tables[0].seats[0]).toBeNull();
});

test("截止时没下完的局不算；对局中不能领取", () => {
  let now = 1_000;
  const r = new Room("r", devConfig({ opponent: "bot", closeAt: 5_000, deadlineAt: 9_000 }), noEngine, () => now);
  const p = r.join("a", "A");
  r.sit("a", 1);
  expect(r.tables[0].game).not.toBeNull();
  p.got = 22;
  r.claim("a");
  expect(r.drain().some((e: any) => e.msg.message === "对局中不能领取，请下完这一局再领取")).toBe(true);
  expect(p.claimed).toBe(false);
  now = 9_000;
  r.tick();
  expect(r.ended).toBe("红包已截止");
  expect(r.tables[0].result?.reason).toBe("Aborted");
  expect(r.tables[0].result?.pay).toBe(0);
  r.sit("a", 2);
  expect(r.drain().some((e: any) => e.msg.message === "红包已结束，可以继续观战")).toBe(true);
});

test("暂停时不开新局", () => {
  const r = new Room("r", devConfig({ opponent: "bot" }), noEngine);
  r.join("a", "A");
  r.paused = true;
  r.sit("a", 1);
  expect(r.drain().some((e: any) => e.msg.message === "红包暂停了领取，暂时不开新局")).toBe(true);
});

/** 让 1 号桌的红方赢下这一局（不真下） */
function redWins(r: Room) {
  const t = r.tables[0];
  t.game!.finish(1, "Resign" as any);
  (r as any).finish(t);
  t.nextAt = 0;
  t.game = null;
}

test("赢了记上、要签凭证；赢满自动领取", () => {
  const r = new Room("r", devConfig({ opponent: "bot", pay: { cap: 330, wins: 2, bonus: 0 } }), noEngine);
  const p = r.join("a", "A");
  r.sit("a", 1);
  redWins(r);
  expect(p.got).toBe(110);
  expect(p.wins).toBe(1);
  expect([...r.owed]).toEqual(["a"]);
  expect(p.claimed).toBe(false);
  r.owed.clear();
  (r as any).maybeStart(r.tables[0]);
  redWins(r);
  expect(p.got).toBe(330);
  expect(p.claimed).toBe(true);
  expect([...r.owed]).toEqual(["a"]);
});

test("发红包的人、已经领取的人赢了不拿", () => {
  const r = new Room("r", devConfig({ opponent: "bot", sender: "s" }), noEngine);
  const s = r.join("s", "S");
  r.sit("s", 1);
  redWins(r);
  expect(s.got).toBe(0);
  expect(r.owed.size).toBe(0);
  expect(r.me(s).role).toBe("sender");
  r.stand("s");
  const p = r.join("a", "A");
  p.got = 22;
  p.wins = 1;
  r.claim("a");
  r.owed.clear();
  r.sit("a", 1);
  redWins(r);
  expect(p.got).toBe(22);
  expect(r.owed.size).toBe(0);
});

test("连接全断了满 1 分钟的观战者从桌边移走，连回来再看", () => {
  let now = 1_000;
  const r = new Room("r", devConfig({ opponent: "bot" }), noEngine, () => now);
  r.join("w", "W");
  r.watch("w", 1);
  const watchers = () => (r as any).summary().tables[0].watchers;
  expect(watchers()).toBe(1);
  r.visible("w", false);
  r.offline("w");
  now += 59_000;
  r.tick();
  expect(watchers()).toBe(1);
  now += 1_000;
  r.tick();
  expect(watchers()).toBe(0);
  expect(r.players.get("w")!.watching).toBeNull();
  // 连回来：join 清掉断线时间，网页再说一声看哪一桌
  r.join("w", "W");
  r.watch("w", 1);
  now += 120_000;
  r.tick();
  expect(watchers()).toBe(1);
});

test("排行榜：按赢的局数、拿到的、开过的盲盒排，发红包的人不上榜，变了才推", () => {
  let now = 1_000;
  const r = new Room("r", devConfig({ opponent: "bot", sender: "s" }), noEngine, () => now);
  const a = r.join("a", "阿强"), b = r.join("b", "小红"), c = r.join("c", "小明"), s = r.join("s", "发红包的");
  r.join("d", "没赢过");
  Object.assign(a, { wins: 2, got: 66 });
  Object.assign(b, { wins: 2, got: 80, claimed: true });
  Object.assign(c, { wins: 0, got: 5, boxes: 3 });
  Object.assign(s, { wins: 9, got: 0 });
  r.drain();
  r.rankOn("a", true);
  const first = r.drain().filter((e: any) => e.msg.t === "rank");
  expect(first.length).toBe(1);
  expect(first[0].to).toBe("a");
  const m: any = first[0].msg;
  expect(m.rows.map((x: any) => x.name)).toEqual(["小红", "阿强", "小明"]);
  expect(m.rows[0]).toEqual({ n: 1, name: "小红", wins: 2, boxes: 0, got: 80, settled: true, me: false });
  expect(m.rows[1].me).toBe(true);
  expect(m.rows[2].boxes).toBe(3);
  expect(m.me).toBeNull();
  // 没变：不再推；变了：下一秒推
  now += 1_000;
  expect(r.drain().some((e: any) => e.msg.t === "rank")).toBe(false);
  a.wins = 3;
  now += 1_000;
  const again: any = r.drain().find((e: any) => e.msg.t === "rank")!.msg;
  expect(again.rows[0].name).toBe("阿强");
  // 关上、断线：不再推
  r.rankOn("a", false);
  b.wins = 5;
  now += 1_000;
  expect(r.drain().some((e: any) => e.msg.t === "rank")).toBe(false);
});
