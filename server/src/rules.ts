// 全乱揭棋的规则（TypeScript 版），和 Rust 版（src/pos.rs、src/rules.rs）一模一样，
// 由 test/rules.test.ts 拿 Rust 随机下的几百局逐步对照。服务用它判走子；网页也能拿公开局面算能走的格子。
//
// 棋盘 9 列 × 10 行，格子编号 = 行 × 9 + 列，红方在 0–4 行。
// 每一格：空，或者一个子。翻开的子记真正的颜色和兵种；扣着的子只记「谁来走」（所在半边）和
// 「按什么走」（开局位置上的兵种）。

export const NSQ = 90;
export const RED = 0;
export const BLACK = 1;
export const K = 0, A = 1, B = 2, N = 3, R = 4, C = 5, P = 6;
export const KINDS = 7;
export const NONE = 255;
/** 每方会被洗进去的子：仕 2、相 2、马 2、车 2、炮 2、兵 5 */
export const DECK = [0, 2, 2, 2, 2, 2, 5];
export const NO_CAPTURE_PLIES = 120;

export type Side = 0 | 1;
export const sq = (f: number, r: number) => r * 9 + f;
export const fileOf = (s: number) => s % 9;
export const rankOf = (s: number) => Math.floor(s / 9);
const onBoard = (f: number, r: number) => f >= 0 && f < 9 && r >= 0 && r < 10;
export const ownHalf = (side: number, r: number) => (side === RED ? r <= 4 : r >= 5);
export const inPalace = (side: number, f: number, r: number) => f >= 3 && f <= 5 && (side === RED ? r >= 0 && r <= 2 : r >= 7 && r <= 9);

export function homeKind(s: number): number {
  const f = fileOf(s);
  let r = rankOf(s);
  if (r >= 5) r = 9 - r;
  if (r === 0) return [R, N, B, A, K, A, B, N, R][f];
  if (r === 2 && (f === 1 || f === 7)) return C;
  if (r === 3 && f % 2 === 0) return P;
  return NONE;
}

/** 一格：0 空；bit7 有子，bit6 扣着，bit3 颜色（扣着时是谁来走），bit0–2 兵种 */
export const cell = (side: number, kind: number, dark: boolean) => 0x80 | (dark ? 0x40 : 0) | (side << 3) | kind;
export const isEmpty = (c: number) => c === 0;
export const sideOf = (c: number) => (c >> 3) & 1;
export const kindOf = (c: number) => c & 7;
export const isDark = (c: number) => (c & 0x40) !== 0;

export interface Move {
  from: number;
  to: number;
}
export const sameMove = (a: Move, b: Move) => a.from === b.from && a.to === b.to;

/** 公开局面 */
export class Pos {
  cells: Uint8Array;
  stm: number;
  /** 还扣着的身份 pool[颜色][兵种] */
  pool: number[][];
  king: number[];

  constructor(cells: Uint8Array, stm: number, pool: number[][], king: number[]) {
    this.cells = cells;
    this.stm = stm;
    this.pool = pool;
    this.king = king;
  }

  static start(): Pos {
    const cells = new Uint8Array(NSQ);
    for (let s = 0; s < NSQ; s++) {
      const k = homeKind(s);
      if (k === NONE) continue;
      const side = rankOf(s) <= 4 ? RED : BLACK;
      cells[s] = k === K ? cell(side, K, false) : cell(side, k, true);
    }
    return new Pos(cells, RED, [DECK.slice(), DECK.slice()], [sq(4, 0), sq(4, 9)]);
  }

  clone(): Pos {
    return new Pos(this.cells.slice(), this.stm, [this.pool[0].slice(), this.pool[1].slice()], this.king.slice());
  }

  darkCount(): number {
    let n = 0;
    for (const c of this.cells) if (c && isDark(c)) n++;
    return n;
  }

  /** 某一格上的子能走到哪（不管走完自己的将帅是否被吃） */
  pieceMoves(from: number, out: Move[]): void {
    const c = this.cells[from];
    if (!c) return;
    const side = sideOf(c);
    const f0 = fileOf(from), r0 = rankOf(from);
    // 能吃的：翻开的对方的子，或者任何扣着的子（不管在哪半边，吃了翻开，是自己的也照样拿掉）
    const take = (t: number) => t !== 0 && (isDark(t) || sideOf(t) !== side);
    const push = (f: number, r: number) => {
      const t = sq(f, r);
      const tc = this.cells[t];
      if (!tc || take(tc)) out.push({ from, to: t });
    };
    switch (kindOf(c)) {
      case R:
        for (const [df, dr] of D4) {
          let f = f0 + df, r = r0 + dr;
          while (onBoard(f, r)) {
            const tc = this.cells[sq(f, r)];
            if (!tc) out.push({ from, to: sq(f, r) });
            else {
              if (take(tc)) out.push({ from, to: sq(f, r) });
              break;
            }
            f += df;
            r += dr;
          }
        }
        break;
      case C:
        for (const [df, dr] of D4) {
          let f = f0 + df, r = r0 + dr;
          while (onBoard(f, r) && !this.cells[sq(f, r)]) {
            out.push({ from, to: sq(f, r) });
            f += df;
            r += dr;
          }
          f += df;
          r += dr;
          while (onBoard(f, r)) {
            const tc = this.cells[sq(f, r)];
            if (tc) {
              if (take(tc)) out.push({ from, to: sq(f, r) });
              break;
            }
            f += df;
            r += dr;
          }
        }
        break;
      case N:
        for (const [df, dr, lf, lr] of KN) {
          const f = f0 + df, r = r0 + dr;
          if (onBoard(f, r) && !this.cells[sq(f0 + lf, r0 + lr)]) push(f, r);
        }
        break;
      case B:
        for (const [df, dr] of DIAG) {
          const f = f0 + 2 * df, r = r0 + 2 * dr;
          if (!onBoard(f, r) || this.cells[sq(f0 + df, r0 + dr)]) continue;
          if (isDark(c) && !ownHalf(side, r)) continue;
          push(f, r);
        }
        break;
      case A:
        for (const [df, dr] of DIAG) {
          const f = f0 + df, r = r0 + dr;
          if (!onBoard(f, r)) continue;
          if (isDark(c) && !inPalace(side, f, r)) continue;
          push(f, r);
        }
        break;
      case K: {
        for (const [df, dr] of D4) {
          const f = f0 + df, r = r0 + dr;
          if (inPalace(side, f, r)) push(f, r);
        }
        // 将帅照面：同一列中间没有子，就能直接吃对方的将帅
        const other = this.king[side ^ 1];
        if (other !== NONE && fileOf(other) === f0) {
          const ro = rankOf(other);
          const lo = Math.min(r0, ro), hi = Math.max(r0, ro);
          let clear = true;
          for (let r = lo + 1; r < hi; r++) if (this.cells[sq(f0, r)]) clear = false;
          if (clear) out.push({ from, to: other });
        }
        break;
      }
      case P: {
        const fwd = side === RED ? 1 : -1;
        if (onBoard(f0, r0 + fwd)) push(f0, r0 + fwd);
        if (!ownHalf(side, r0)) for (const df of [1, -1]) if (onBoard(f0 + df, r0)) push(f0 + df, r0);
        break;
      }
    }
  }

  pseudoMoves(side: number, out: Move[] = []): Move[] {
    for (let s = 0; s < NSQ; s++) {
      const c = this.cells[s];
      if (c && sideOf(c) === side) this.pieceMoves(s, out);
    }
    return out;
  }

  attacked(target: number, by: number): boolean {
    const buf: Move[] = [];
    for (let s = 0; s < NSQ; s++) {
      const c = this.cells[s];
      if (!c || sideOf(c) !== by) continue;
      buf.length = 0;
      this.pieceMoves(s, buf);
      if (buf.some((m) => m.to === target)) return true;
    }
    return false;
  }

  /** by 一方哪些子吃得到 target 这一格（按公开的局面：扣着的子按它站的位置的兵种走）。网页拿它画将军的线 */
  attackers(target: number, by: number): number[] {
    const out: number[] = [];
    const buf: Move[] = [];
    for (let s = 0; s < NSQ; s++) {
      const c = this.cells[s];
      if (!c || sideOf(c) !== by) continue;
      buf.length = 0;
      this.pieceMoves(s, buf);
      if (buf.some((m) => m.to === target)) out.push(s);
    }
    return out;
  }

  inCheck(side: number): boolean {
    const ks = this.king[side];
    return ks === NONE || this.attacked(ks, side ^ 1);
  }

  /** 走一步。扣着的子走完翻开：reveal 是它翻开以后的 [颜色, 兵种]。返回撤回用的东西 */
  make(m: Move, reveal: [number, number] | null): Undo {
    const mc = this.cells[m.from], tc = this.cells[m.to];
    const u: Undo = { fromCell: mc, toCell: tc, revealed: null, king: this.king.slice() };
    let moved = mc;
    if (isDark(mc)) {
      if (!reveal) throw new Error("扣着的子走动要给翻开以后的身份");
      this.pool[reveal[0]][reveal[1]] -= 1;
      u.revealed = reveal;
      moved = cell(reveal[0], reveal[1], false);
    }
    if (tc && !isDark(tc) && kindOf(tc) === K) this.king[sideOf(tc)] = NONE;
    if (kindOf(moved) === K && !isDark(moved)) this.king[sideOf(moved)] = m.to;
    this.cells[m.from] = 0;
    this.cells[m.to] = moved;
    this.stm ^= 1;
    return u;
  }

  unmake(m: Move, u: Undo): void {
    this.cells[m.from] = u.fromCell;
    this.cells[m.to] = u.toCell;
    if (u.revealed) this.pool[u.revealed[0]][u.revealed[1]] += 1;
    this.king = u.king;
    this.stm ^= 1;
  }

  /** 合规的走法：走完自己的将帅不能被吃；扣着的子走完当它还是自己的子（只当挡子用） */
  legalMoves(): Move[] {
    const side = this.stm;
    const ps = this.pseudoMoves(side);
    const out: Move[] = [];
    for (const m of ps) {
      const tc = this.cells[m.to];
      if (tc && !isDark(tc) && kindOf(tc) === K) {
        out.push(m);
        continue;
      }
      const mc = this.cells[m.from];
      const u = this.make(m, isDark(mc) ? [side, kindOf(mc)] : null);
      const bad = this.inCheck(side);
      this.unmake(m, u);
      if (!bad) out.push(m);
    }
    return out;
  }

  /** 一行字：90 格（红方第 0 行在前）+ 轮到谁 + 还扣着的 12 个数。和 Rust 版一样 */
  toLine(): string {
    let s = "";
    for (let i = 0; i < NSQ; i++) {
      const c = this.cells[i];
      if (!c) s += ".";
      else if (isDark(c)) s += "x";
      else {
        const l = "KABNRCP"[kindOf(c)];
        s += sideOf(c) === RED ? l : l.toLowerCase();
      }
    }
    s += this.stm === RED ? " r" : " b";
    for (let side = 0; side < 2; side++) for (let k = 1; k < KINDS; k++) s += " " + Math.round(this.pool[side][k]);
    return s;
  }

  static fromLine(line: string): Pos | null {
    const parts = line.trim().split(/\s+/);
    const board = parts[0];
    if (!board || board.length !== NSQ) return null;
    const cells = new Uint8Array(NSQ);
    const king = [NONE, NONE];
    for (let i = 0; i < NSQ; i++) {
      const ch = board[i];
      if (ch === ".") continue;
      if (ch === "x") {
        const k = homeKind(i);
        if (k === NONE || k === K) return null;
        cells[i] = cell(rankOf(i) <= 4 ? RED : BLACK, k, true);
        continue;
      }
      const side = ch === ch.toUpperCase() ? RED : BLACK;
      const k = "KABNRCP".indexOf(ch.toUpperCase());
      if (k < 0) return null;
      if (k === K) king[side] = i;
      cells[i] = cell(side, k, false);
    }
    const stm = parts[1] === "r" ? RED : parts[1] === "b" ? BLACK : -1;
    if (stm < 0) return null;
    const pool = [new Array(KINDS).fill(0), new Array(KINDS).fill(0)];
    let i = 2;
    for (let side = 0; side < 2; side++)
      for (let k = 1; k < KINDS; k++) {
        const v = Number(parts[i++]);
        if (!Number.isFinite(v)) return null;
        pool[side][k] = v;
      }
    return new Pos(cells, stm, pool, king);
  }

  /** 给重复局面用的键：局面一样（含轮到谁）就一样。扣着的子身份由洗牌定死，不用写进去 */
  key(): string {
    return this.toLine();
  }
}

export interface Undo {
  fromCell: number;
  toCell: number;
  revealed: [number, number] | null;
  king: number[];
}

const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const KN = [[1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1], [2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0]];

export type Reason = "KingCaptured" | "NoMoves" | "PerpetualCheck" | "Repetition" | "NoCapture" | "Resign" | "Timeout" | "Aborted";
export interface Outcome {
  /** 赢的一方；和棋是 null */
  winner: number | null;
  reason: Reason;
}
export interface MoveInfo {
  move: Move;
  side: number;
  /** 扣着的子走完翻开是什么 [颜色, 兵种] */
  revealed: [number, number] | null;
  /** 吃掉的子 [颜色, 兵种, 吃之前是不是扣着的]；被吃的暗子当场亮出来 */
  captured: [number, number, boolean] | null;
  /** 这一步将军了没有 */
  check: boolean;
}

/** 30 个扣着的子按开局位置的顺序（红方 0–4 行在前，从下往上、从左往右） */
export const DARK_SQUARES: number[] = Array.from({ length: NSQ }, (_, s) => s).filter((s) => homeKind(s) !== NONE && homeKind(s) !== K);

/** 一盘棋：握着洗牌（只有裁判知道） */
export class Game {
  pos: Pos;
  private hidden: Int16Array;
  /** 每一步走完以后的局面键（第 0 个是开局） */
  history: string[];
  moves: MoveInfo[] = [];
  pliesNoCapture = 0;
  outcome: Outcome | null = null;

  /** deck[i] 是 DARK_SQUARES[i] 上的 [颜色, 兵种] */
  constructor(deck: [number, number][]) {
    if (deck.length !== DARK_SQUARES.length) throw new Error("要 30 个子");
    const cnt = [new Array(KINDS).fill(0), new Array(KINDS).fill(0)];
    this.hidden = new Int16Array(NSQ).fill(-1);
    deck.forEach(([s, k], i) => {
      if ((s !== 0 && s !== 1) || k === K || k < 0 || k >= KINDS) throw new Error("洗牌写错了");
      cnt[s][k]++;
      this.hidden[DARK_SQUARES[i]] = (s << 3) | k;
    });
    for (let s = 0; s < 2; s++) for (let k = 0; k < KINDS; k++) if (cnt[s][k] !== DECK[k]) throw new Error("每方要 仕2 相2 马2 车2 炮2 兵5");
    this.pos = Pos.start();
    this.history = [this.pos.key()];
  }

  /** 洗牌：红黑 30 个子混在一起打乱（用安全随机数） */
  static shuffle(random: (n: number) => number = secureBelow): [number, number][] {
    const deck: [number, number][] = [];
    for (let s = 0; s < 2; s++) for (let k = 0; k < KINDS; k++) for (let i = 0; i < DECK[k]; i++) deck.push([s, k]);
    for (let i = deck.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  hiddenAt(s: number): [number, number] | null {
    const h = this.hidden[s];
    return h < 0 ? null : [h >> 3, h & 7];
  }

  legalMoves(): Move[] {
    return this.outcome ? [] : this.pos.legalMoves();
  }

  play(m: Move): MoveInfo {
    if (this.outcome) throw new Error("对局已经结束");
    if (!this.legalMoves().some((x) => sameMove(x, m))) throw new Error("这一步不合规");
    const side = this.pos.stm;
    const mc = this.pos.cells[m.from], tc = this.pos.cells[m.to];
    const revealed = isDark(mc) ? this.hiddenAt(m.from) : null;
    let captured: [number, number, boolean] | null = null;
    if (tc) {
      if (isDark(tc)) {
        const h = this.hiddenAt(m.to)!;
        captured = [h[0], h[1], true];
      } else captured = [sideOf(tc), kindOf(tc), false];
    }
    this.pos.make(m, revealed);
    if (captured && captured[2]) this.pos.pool[captured[0]][captured[1]] -= 1;
    this.hidden[m.from] = -1;
    this.hidden[m.to] = -1;
    const check = this.pos.inCheck(side ^ 1);
    const info: MoveInfo = { move: m, side, revealed, captured, check };
    this.moves.push(info);
    this.history.push(this.pos.key());
    this.pliesNoCapture = captured ? 0 : this.pliesNoCapture + 1;
    if (captured && !captured[2] && captured[1] === K) this.outcome = { winner: side, reason: "KingCaptured" };
    else {
      const rep = this.repetition();
      if (rep) this.outcome = rep;
      else if (this.pliesNoCapture >= NO_CAPTURE_PLIES) this.outcome = { winner: null, reason: "NoCapture" };
      else if (this.pos.legalMoves().length === 0) this.outcome = { winner: side, reason: "NoMoves" };
    }
    return info;
  }

  /** 认输、超时、没下完：由服务调用 */
  finish(loser: number | null, reason: Reason): void {
    if (!this.outcome) this.outcome = { winner: loser === null ? null : loser ^ 1, reason };
  }

  private repetition(): Outcome | null {
    const h = this.history[this.history.length - 1];
    const seen: number[] = [];
    this.history.forEach((x, i) => {
      if (x === h) seen.push(i);
    });
    if (seen.length < 3) return null;
    const first = seen[seen.length - 3];
    const seg = this.moves.slice(first);
    const allCheck = [true, true], any = [false, false];
    for (const mi of seg) {
      any[mi.side] = true;
      if (!mi.check) allCheck[mi.side] = false;
    }
    const red = any[0] && allCheck[0], black = any[1] && allCheck[1];
    if (red && !black) return { winner: BLACK, reason: "PerpetualCheck" };
    if (black && !red) return { winner: RED, reason: "PerpetualCheck" };
    return { winner: null, reason: "Repetition" };
  }

  /** 上一次吃子以后出现过的局面（给电脑判重复用） */
  recentHistory(): string[] {
    return this.history.slice(Math.max(0, this.history.length - this.pliesNoCapture - 1));
  }

  /** 走了裁判就判自己输（长将）的步。只试翻开的子：暗子走动要翻开，不能借这个让电脑知道暗子是什么 */
  losingMoves(): Move[] {
    const side = this.pos.stm;
    const out: Move[] = [];
    for (const m of this.legalMoves()) {
      if (isDark(this.pos.cells[m.from])) continue;
      const g = this.cloneForProbe();
      g.play(m);
      if (g.outcome && g.outcome.winner === (side ^ 1)) out.push(m);
    }
    return out;
  }

  private cloneForProbe(): Game {
    const g = Object.create(Game.prototype) as Game;
    g.pos = this.pos.clone();
    g.hidden = this.hidden.slice();
    g.history = this.history.slice();
    g.moves = this.moves.slice();
    g.pliesNoCapture = this.pliesNoCapture;
    g.outcome = this.outcome;
    return g;
  }

  /** 开局公布用：整局洗牌写成一行字（30 个两字符：r/b + 兵种字母） */
  static deckLine(deck: [number, number][]): string {
    return deck.map(([s, k]) => (s === RED ? "r" : "b") + "KABNRCP"[k]).join("");
  }
}

function secureBelow(n: number): number {
  // 拒绝采样，避免取余偏差
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}

/** 记谱：「炮二平五」。红方列号从右往左一到九，黑方从左往右１到９；扣着的子前面加「暗」 */
export function notate(p: Pos, m: Move): string {
  const c = p.cells[m.from];
  const side = sideOf(c);
  const names = [["帅", "仕", "相", "马", "车", "炮", "兵"], ["将", "士", "象", "马", "车", "炮", "卒"]];
  const nr = "〇一二三四五六七八九", nb = "０１２３４５６７８９";
  const file = (f: number) => (side === RED ? 9 - f : f + 1);
  const n = (k: number) => (side === RED ? nr : nb)[k];
  const f0 = fileOf(m.from), r0 = rankOf(m.from), f1 = fileOf(m.to), r1 = rankOf(m.to);
  const fwd = side === RED ? r1 - r0 : r0 - r1;
  const act = fwd === 0 ? "平" : fwd > 0 ? "进" : "退";
  const k = kindOf(c);
  const straight = k === R || k === C || k === P || k === K;
  const tail = straight && f0 === f1 ? n(Math.abs(fwd)) : n(file(f1));
  return (isDark(c) ? "暗" : "") + names[side][k] + n(file(f0)) + act + tail;
}
