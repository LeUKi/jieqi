// 定价（设计稿 3.13）：奖池 100、每人最多 3.30（330 个最小单位）、5 胜、加成系数 1
import { expect, test } from "bun:test";
import { addCap, baseFor, quote, reserveFor } from "../src/pricing";

const c = { cap: 330, wins: 5, bonus: 1 };

test("底价 0.22、0.44、0.66、0.88、1.10，加起来正好 3.30", () => {
  const b = [1, 2, 3, 4, 5].map((n) => baseFor(c, n));
  expect(b).toEqual([22, 44, 66, 88, 110]);
  expect(b.reduce((a, x) => a + x)).toBe(330);
});

test("加成：连胜第 3 局 +0.13、吃 2 个车马炮 +0.06，一局最多 0.66", () => {
  const q = quote(c, { wins: 2, streak: 2, got: 66 }, 2, 0);
  expect(q.base).toBe(66);
  expect(q.streak).toBe(13);
  expect(q.captures).toBe(6);
  expect(q.total).toBe(85);
  expect(addCap(c)).toBe(66);
  const big = quote(c, { wins: 0, streak: 4, got: 0 }, 6, 20);
  expect(big.add).toBe(66);
});

test("截到个人上限；拿满了不再拿", () => {
  const q = quote(c, { wins: 4, streak: 3, got: 300 }, 0, 0);
  expect(q.total).toBe(30);
  expect(quote(c, { wins: 5, streak: 0, got: 330 }, 0, 0).full).toBe(true);
});

test("开局预留：最多能拿的再加三成", () => {
  expect(reserveFor(c, { wins: 0, streak: 0, got: 0 })).toBe(Math.ceil((22 + 66) * 1.3));
  expect(reserveFor(c, { wins: 5, streak: 0, got: 330 })).toBe(0);
});
