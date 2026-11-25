// 盲盒（设计稿 3.7、3.5.1）：棋手采用了推荐的着法，推荐这一步的每个观战者各得一个，记在采用的棋手名下；
// 这位棋手本局获胜才开。前期得的小、难中，后期的大、容易中；吃子那步加一点，绝杀那步一定中。
// 一局所有盲盒加起来最多这次获胜奖励的三成，中了的按盲盒大小再乘一个随机数（0.4–1.6）来分。
// 随机数用这局公开的盐算（seed.ts），下完谁都能重算。和小样第 28 版一样。

import { rnd } from "./seed";

export interface Box {
  /** 得盲盒的观战者 */
  owner: string;
  /** 采用的棋手：他本局获胜才开 */
  adopter: string;
  /** 采用的棋手执哪一方 */
  side: number;
  /** 最先推荐这一步的人 */
  first: boolean;
  /** 得到时这局到哪了（0–1） */
  stage: number;
  /** 那一步吃了子 */
  cap: boolean;
  /** 那一步吃掉了将帅 */
  mate: boolean;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** 这局到哪了：走了多少步、棋盘上少了多少子，合成 0–1 */
export const stageOf = (ply: number, gone: number) => clamp((0.5 * ply) / 70 + (0.5 * gone) / 22, 0, 1);
/** 盲盒大小：越往后越大（最后是开局的 4 倍），吃子 1.5 倍，绝杀 3 倍，最先推荐的 1.6 倍 */
export const boxWeight = (b: Box) => (1 + 3 * b.stage) * (b.cap ? 1.5 : 1) * (b.mate ? 3 : 1) * (b.first ? 1.6 : 1);
/** 能中的机会：开局约三成，越往后越高，最多九成；吃子多一成；绝杀一定中 */
export const boxChance = (b: Box) => (b.mate ? 1 : clamp(0.3 + 0.5 * b.stage + (b.cap ? 0.1 : 0), 0, 0.9));

export interface Opened {
  /** 这局盲盒一共分多少（最小单位，可以有小数） */
  pot: number;
  /** 每人分到的（可以有小数，零头由房间攒着） */
  got: Map<string, number>;
  /** 中了的盲盒的下标（boxes 里的） */
  hits: number[];
}

/**
 * 开盲盒。boxes 是这局全部盲盒（按得到的先后，下标参与随机数），live 是其中还算数的下标；
 * scoop 是这次获胜发的；room 是奖池最多还能拿出来的。
 */
export function openBoxes(boxes: Box[], live: number[], scoop: number, salt: string, room: number): Opened {
  const weight = live.reduce((a, i) => a + boxWeight(boxes[i]), 0);
  const pot = Math.max(0, Math.min(room, scoop * Math.min(0.3, 0.03 * weight)));
  const hits = live.filter((i) => rnd(salt, "box-hit", i) < boxChance(boxes[i]));
  const share = hits.map((i) => boxWeight(boxes[i]) * (0.4 + 1.2 * rnd(salt, "box-share", i)));
  const total = share.reduce((a, x) => a + x, 0);
  const got = new Map<string, number>();
  hits.forEach((i, k) => got.set(boxes[i].owner, (got.get(boxes[i].owner) ?? 0) + (pot * share[k]) / total));
  return { pot: hits.length ? pot : 0, got, hits };
}
