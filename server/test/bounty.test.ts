// 悬赏和盲盒的算法：抽法按盐固定、同一局不重复、电脑做到的作废、补齐；盲盒最多三成、按盐能重算
import { expect, test } from "bun:test";
import { boxChance, boxWeight, openBoxes, stageOf, type Box } from "../src/boxes";
import { BOUNTIES, type MoveEvent, statsOf, TableBounties, TIER_PTS } from "../src/bounty";
import { C, K, N, P, R } from "../src/rules";

const ev = (o: Partial<MoveEvent>): MoveEvent => ({ side: 0, as: P, dark: false, own: true, over: false, cap: null, win: false, ...o });

test("模板：键不重复，四档都有", () => {
  const keys = BOUNTIES.map((b) => b.key);
  expect(new Set(keys).size).toBe(keys.length);
  for (const tier of [1, 2, 3, 4]) expect(BOUNTIES.some((b) => b.tier === tier)).toBe(true);
  expect(BOUNTIES.length).toBe(37);
});

test("一边的数：吃对方的子、连吃、翻开自己的", () => {
  const es = [ev({ cap: [1, R] }), ev({ side: 1 }), ev({ cap: [1, N] }), ev({ cap: [0, P] }), ev({ dark: true, own: true })];
  const s = statsOf(es, 0);
  expect(s.capN).toBe(2);
  expect(s.caps[R]).toBe(1);
  expect(s.run).toBe(0);
  expect(s.ownFlips).toBe(1);
  expect(s.moves).toBe(4);
});

test("开局抽 3 条：换 300 个盐都不重复", () => {
  for (let i = 0; i < 300; i++) {
    const b = new TableBounties(`salt-${i}`);
    b.start([]);
    expect(new Set(b.open.map((x) => x!.key)).size).toBe(3);
  }
});

test("按盐抽：同一个盐抽出来一样，3 条不重复", () => {
  const a = new TableBounties("salt-1");
  a.start([]);
  const b = new TableBounties("salt-1");
  b.start([]);
  expect(a.open).toEqual(b.open);
  expect(new Set(a.open.map((x) => x!.key)).size).toBe(3);
});

test("先完成的一方获得；电脑完成的作废；完成一条补一条", () => {
  const bt = new TableBounties("s");
  bt.open = [{ key: `use${C}`, text: "用炮吃子", tier: 1 }, { key: `eat${R}x1`, text: "吃掉对方的车", tier: 1 }, { key: "mateX", text: "用暗子吃掉将帅", tier: 4 }];
  const events: MoveEvent[] = [];
  const e1 = ev({ as: C, cap: [1, R] });
  events.push(e1);
  const done = bt.onMove(events, e1, false);
  expect(done.map((d) => d.key).sort()).toEqual([`eat${R}x1`, `use${C}`].sort());
  expect(bt.won[0].length).toBe(2);
  expect(bt.pts(0)).toBe(TIER_PTS[1] * 2);
  expect(bt.open.filter(Boolean).length).toBe(3);
  expect(new Set(bt.open.map((x) => x!.key)).size).toBe(3);
  expect(bt.open.some((x) => x!.key === `use${C}`)).toBe(false);
  // 电脑做到：作废，不记
  bt.open = [{ key: "mateX", text: "用暗子吃掉将帅", tier: 4 }, null, null];
  const e2 = ev({ side: 1, dark: true, cap: [0, K], win: true });
  events.push(e2);
  const d2 = bt.onMove(events, e2, true);
  expect(d2[0].bot).toBe(true);
  expect(bt.won[1].length).toBe(0);
});

test("盲盒：越往后越大越容易中；绝杀一定中；一局最多三成；按盐能重算", () => {
  const b = (o: Partial<Box>): Box => ({ owner: "x", adopter: "p", side: 0, first: false, stage: 0, cap: false, mate: false, ...o });
  expect(stageOf(0, 0)).toBe(0);
  expect(stageOf(140, 44)).toBe(1);
  expect(boxWeight(b({ stage: 1 }))).toBe(4);
  expect(boxWeight(b({ first: true }))).toBeCloseTo(1.6);
  expect(boxChance(b({}))).toBeCloseTo(0.3);
  expect(boxChance(b({ stage: 1 }))).toBe(0.8);
  expect(boxChance(b({ stage: 1, cap: true }))).toBe(0.9);
  expect(boxChance(b({ mate: true }))).toBe(1);
  const boxes = Array.from({ length: 30 }, (_, i) => b({ owner: `o${i % 5}`, stage: 1, mate: true }));
  const live = boxes.map((_, i) => i);
  const r = openBoxes(boxes, live, 100, "salt", 1_000);
  expect(r.pot).toBe(30);
  expect([...r.got.values()].reduce((a, x) => a + x, 0)).toBeCloseTo(30);
  expect(openBoxes(boxes, live, 100, "salt", 1_000).got).toEqual(r.got);
  // 奖池不够：按剩下的
  expect(openBoxes(boxes, live, 100, "salt", 10).pot).toBe(10);
  // 一个小盒子：3% × 大小
  const one = openBoxes([b({ mate: true })], [0], 100, "s", 1_000);
  expect(one.pot).toBeCloseTo(9);
});
