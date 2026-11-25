// 悬赏的模板和判定（设计稿 3.13）：服务用它判谁完成了，网页用它算「采用这一步能完成哪条悬赏」（build-web 打包成 web/bounty.js）。
// 这里不能用 Bun 的东西，网页也要跑。

import { A, B, C, K, N, P, R } from "./rules";

/** 一步棋里悬赏要看的东西（都是这一步走完以后大家看得到的） */
export interface MoveEvent {
  side: number;
  /** 按什么子走的：扣着的子按它站的位置算 */
  as: number;
  /** 走的是扣着的子 */
  dark: boolean;
  /** 扣着的子翻开是自己的（明子一律 true） */
  own: boolean;
  /** 落点在对方半边 */
  over: boolean;
  /** 吃掉的子 [颜色, 兵种]；没吃是 null */
  cap: [number, number] | null;
  /** 这一步走完这一边赢了 */
  win: boolean;
}

/** 一边这局到现在的数 */
export interface SideStats {
  /** 吃掉对方的子，按兵种 */
  caps: number[];
  capN: number;
  /** 连着几步在吃对方的子 */
  run: number;
  /** 翻开几个自己的子 */
  ownFlips: number;
  /** 走了几步 */
  moves: number;
}

export function statsOf(events: MoveEvent[], side: number): SideStats {
  const s: SideStats = { caps: [0, 0, 0, 0, 0, 0, 0], capN: 0, run: 0, ownFlips: 0, moves: 0 };
  for (const e of events) {
    if (e.side !== side) continue;
    s.moves++;
    if (capOpp(e)) {
      s.caps[e.cap![1]]++;
      s.capN++;
      s.run++;
    } else s.run = 0;
    if (e.dark && e.own) s.ownFlips++;
  }
  return s;
}

const capOpp = (e: MoveEvent) => !!e.cap && e.cap[0] !== e.side;
const mate = (e: MoveEvent) => capOpp(e) && e.cap![1] === K;

export interface BountyDef {
  key: string;
  text: string;
  tier: 1 | 2 | 3 | 4;
  /** 这一步走完（s 已经算上这一步）做到了没有 */
  test: (e: MoveEvent, s: SideStats) => boolean;
  /** 已经没法再做到：两边都超过了 n */
  count?: (s: SideStats) => number;
  n?: number;
}

/** 每档几份（1 份 = 每人最多 ÷ 100 × 加成系数），和抽中的机会（%） */
export const TIER_PTS = [0, 3, 6, 10, 20];
export const TIER_W = [0, 45, 33, 17, 5];
const NAME: Record<number, string> = { [R]: "车", [N]: "马", [C]: "炮", [P]: "兵（卒）", [A]: "士", [B]: "象", [K]: "将帅" };

export const BOUNTIES: BountyDef[] = (() => {
  const L: BountyDef[] = [];
  const add = (key: string, text: string, tier: number, test: BountyDef["test"], count?: BountyDef["count"], n?: number) => L.push({ key, text, tier: tier as BountyDef["tier"], test, count, n });
  for (const [k, t] of [[C, 1], [N, 1], [R, 1], [P, 2], [A, 2], [B, 2], [K, 3]]) add(`use${k}`, `用${NAME[k]}吃子`, t, (e) => capOpp(e) && e.as === k);
  for (const [k, t] of [[A, 3], [B, 3]]) add(`over${k}`, `${NAME[k]}过河吃子`, t, (e) => capOpp(e) && e.as === k && e.over);
  for (const [k, n, t] of [[R, 1, 1], [N, 1, 1], [C, 1, 1], [R, 2, 3], [N, 2, 2], [C, 2, 2], [A, 2, 2], [B, 2, 2], [P, 3, 2]])
    add(`eat${k}x${n}`, n > 1 ? `吃掉对方 ${n} 个${NAME[k]}` : `吃掉对方的${NAME[k]}`, t, (e, s) => capOpp(e) && e.cap![1] === k && s.caps[k] === n, (s) => s.caps[k], n);
  for (const [n, t] of [[5, 1], [8, 2], [11, 3]]) add(`eatN${n}`, `吃掉对方 ${n} 个子`, t, (e, s) => capOpp(e) && s.capN === n, (s) => s.capN, n);
  for (const [n, t] of [[2, 1], [3, 2], [4, 3]]) add(`run${n}`, `连续 ${n} 步吃子`, t, (e, s) => capOpp(e) && s.run === n);
  add("borrow", "用暗子吃子，翻开为对方棋子", 2, (e) => !!e.cap && e.dark && !e.own);
  for (const [n, t] of [[4, 1], [6, 2]]) add(`flip${n}`, `翻开 ${n} 个己方暗子`, t, (e, s) => e.dark && e.own && s.ownFlips === n, (s) => s.ownFlips, n);
  for (const [k, t] of [[R, 2], [C, 3], [N, 3], [P, 4], [A, 4], [B, 4]]) add(`mate${k}`, `用${NAME[k]}吃掉将帅`, t, (e) => mate(e) && !e.dark && e.as === k);
  add("mateX", "用暗子吃掉将帅", 4, (e) => mate(e) && e.dark);
  for (const [n, t] of [[40, 2], [30, 3], [20, 4]]) add(`fast${n}`, `${n} 步内获胜`, t, (e, s) => e.win && s.moves <= n);
  return L;
})();

