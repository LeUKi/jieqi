// 每次赢拿多少（设计稿 3.13）：底价 + 加成，金额都按「最小单位」的整数算（LDC 的 0.01 记成 1）。
// - 底价：第 n 胜 = 每人最多 × n ÷ (1+2+…+N)
// - 加成（赢了才拿）：1 份 = 每人最多 ÷ 100 × 系数；连胜从第 2 局起每局多 2 份（最多 8）；
//   吃对方一个车马炮 1 份（最多 6）；悬赏按难度 3/6/10/20 份。一局加成最多 20 份
// - 每人拿到的加起来最多「每人最多」

export interface PayConfig {
  /** 每人最多（最小单位） */
  cap: number;
  /** 每人最多赢几次有奖 */
  wins: number;
  /** 加成系数（0 就是没有加成） */
  bonus: number;
}
export interface PlayerMoney {
  wins: number;
  streak: number;
  got: number;
}
export interface Quote {
  /** 第几胜（这一局赢了算第几次） */
  n: number;
  base: number;
  streak: number;
  captures: number;
  bounties: number;
  /** 加成合计，已经截到一局上限 */
  add: number;
  /** 最后能拿的，已经截到个人上限；拿满了是 0 */
  total: number;
  full: boolean;
}

export const unitOf = (c: PayConfig) => (c.cap / 100) * c.bonus;
export const addCap = (c: PayConfig) => Math.floor(20 * unitOf(c));
export const baseFor = (c: PayConfig, n: number) => Math.floor((c.cap * n) / ((c.wins * (c.wins + 1)) / 2));

/** bigCaptures：这一局吃掉对方的车马炮个数；bountyPts：做到的悬赏份数 */
export function quote(c: PayConfig, m: PlayerMoney, bigCaptures: number, bountyPts: number): Quote {
  const n = m.wins + 1;
  const full = m.wins >= c.wins || m.got >= c.cap;
  if (full) return { n, base: 0, streak: 0, captures: 0, bounties: 0, add: 0, total: 0, full: true };
  const u = unitOf(c);
  const base = baseFor(c, n);
  const streak = Math.floor(Math.min(4, m.streak) * 2 * u);
  const captures = Math.floor(Math.min(6, bigCaptures) * u);
  const bounties = Math.floor(bountyPts * u);
  const add = Math.min(addCap(c), streak + captures + bounties);
  const total = Math.max(0, Math.min(base + add, c.cap - m.got));
  return { n, base, streak, captures, bounties, add, total, full: false };
}

/** 开局要预留的：这一局最多能拿的（底价 + 加成上限，截到个人上限），再加盲盒的三成 */
export function reserveFor(c: PayConfig, m: PlayerMoney): number {
  if (m.wins >= c.wins || m.got >= c.cap) return 0;
  const most = Math.min(baseFor(c, m.wins + 1) + addCap(c), c.cap - m.got);
  return Math.ceil(most * 1.3);
}
