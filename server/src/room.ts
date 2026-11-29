// 一个红包一个房间：1–8 张棋桌、坐着的人、在下的棋、每步限时、电脑、记账。
// 网页只收到公开的东西：局面（Pos.toLine）、谁坐哪、这一步还剩几秒、走子记录、结果。暗子是什么只有裁判（Game）知道。
//
// 做了的（设计稿第 1 节和 3.4–3.7、3.13、3.16；试玩反馈 docs/jieqi-feedback-2026-11-26.md 第 2、5 条）：
// - 入座、和电脑下（有电脑时坐下的人自己选等真人还是和电脑下）、人和人下、走子、每步限时、认输（随时可以）；
// - 推荐着法（观战者给轮到的一方推荐，一人同时一步，再点取消）、采用（棋手走的正好是推荐的着法）、
//   盲盒（记在采用的棋手名下，他本局获胜才开；中途离开、离开页面超过 1 分钟、最后 5 步未推荐的作废）；
// - 悬赏（每局 3 条，先完成的一方获得，电脑完成的作废，补齐）；
// - 抢座（下完让座时桌边的观战者抢；反应不到 0.25 秒的不算，按网络延迟补齐）；
// - 超时就是离座；对局中空出座位（超时或离座）：另一边还有人就暂停，空座位一直开着，桌边的人谁先坐谁接着下
//   （刚离开的人也能坐回去），剩下的人也可以叫电脑接着下；另一边没有人了，本局结束，不计胜负；
// - 表情和快捷消息（每 3 秒一条，同一条 10 秒内最多 3 次）；
// - 胜负和定价记账、领取（owed 里是要签新凭证的人，服务去签）、截止前不开新局、截止时没下完的不算。
//
// 消息发给谁：all（全房间）、某个人的 ID、@n（在看 n 号桌和坐在 n 号桌的人）。大厅摘要攒到 drain 时发一次。
//
// 存档（store.ts 写进 SQLite）：变了的人（dirty.players）、变了的桌（dirty.tables，含在下的那一局的洗牌、
// 盐和走过的步，恢复时重下一遍）、下完的局（archive，公开核对用）。推荐、抢座、手停在哪不存，重启后清掉。

import { type Box, boxWeight, openBoxes, stageOf } from "./boxes";
import { type MoveEvent, TIER_PTS, TableBounties } from "./bounty";
import { EnginePool } from "./engine";
import { type PayConfig, type PlayerMoney, quote, reserveFor, unitOf } from "./pricing";
import { BLACK, C, Game, homeKind, isDark, K, kindOf, type Move, type MoveInfo, N, notate, ownHalf, R, RED, rankOf, sameMove, sideOf } from "./rules";

/** 和谁下：只和电脑下、有电脑（坐下的人自己选等真人还是和电脑下）、没有电脑 */
export type Opponent = "bot" | "either" | "human";
/** 每步限时（判定器参数「每步限时」的三档，毫秒） */
export const MOVE_LIMITS: Record<string, number> = { "20": 20_000, "30": 30_000, "60": 60_000 };
export interface RoomConfig {
  tables: number;
  opponent: Opponent;
  pay: PayConfig;
  /** 电脑几级（1–3），发红包的人选，所有人一样，不随胜数变 */
  level: 1 | 2 | 3;
  /** 每步限时（毫秒）：每一步都一样，走完下一步重新计时 */
  moveMs: number;
  /** 奖池（最小单位） */
  pool: number;
  /** 最小单位，比如 "0.01"；写金额用 */
  step?: string;
  /** 单位：LDC、🐟 或三方积分的单位 */
  unit?: string;
  /** 红包开放时间（毫秒），签进凭证 */
  openedAt?: number;
  /** 从这时起不开新局（截止前按每局多快留出的时间）；没有截止是 null */
  closeAt?: number | null;
  /** 截止时间：没下完的局不算 */
  deadlineAt?: number | null;
  /** 发红包的人：能下、能看，不拿奖励、不得盲盒 */
  sender?: string | null;
  /** 写在网页最上面的说明 */
  notes?: string[];
}

/** 存档里的旧配置（「和谁下」三选一、棋钟、等真人的秒数）换成现在的 */
export function upgradeConfig(c: RoomConfig & { clock?: { cap: number }; opponent: string }): RoomConfig {
  const opponent: Opponent = c.opponent === "bot" || c.opponent === "human" ? c.opponent : "either";
  const moveMs = c.moveMs ?? (c.clock && c.clock.cap <= 40_000 ? 30_000 : 60_000);
  return { ...c, opponent, moveMs, level: c.level ?? 2 };
}

export interface Player extends PlayerMoney {
  id: string;
  name: string;
  /** 正坐在哪一桌哪一边 */
  seat: { table: number; side: number } | null;
  /** 正在看哪一桌（坐下的也算在看自己那一桌） */
  watching: number | null;
  /** 领取了（自己点的，或者赢满、拿满自动领的）：之后不再拿奖励 */
  claimed: boolean;
  /** 网页从什么时候起不在前台（切走、断线）；在前台是 null */
  hiddenSince: number | null;
  /** 连接全断了是从什么时候起；连着是 null。断满 1 分钟、又没坐着，就从这一桌边上移走 */
  offSince?: number | null;
  /** 网络往返（毫秒），服务量的；抢座时补齐 */
  rtt: number;
  /** 盲盒分到的零头（不到 1 个最小单位的先攒着） */
  frac: number;
  /** 网页有「再来一局」按钮（新网页连上时说一声）；旧网页下完照旧自动接着下 */
  knowsAgain?: boolean;
  /** 开过几个盲盒（中没中都算，排行榜写；旧存档没有） */
  boxes?: number;
  /** 最近发的表情和消息 */
  emotes: { at: number; e: string }[];
}

type Seat = { kind: "human"; id: string } | { kind: "bot"; tier: number } | null;

/** 一步推荐：几个人推荐了同一步合成一条，owners 按先后 */
interface Advice {
  from: number;
  to: number;
  text: string;
  owners: string[];
  /** 每人推荐的时间（判断是不是赶在棋手的手伸过来之前） */
  at: Map<string, number>;
  seq: number;
}

/** 下完让座空出来的座位，桌边的观战者抢 */
interface Grab {
  side: number;
  opened: number;
  until: number;
  /** 这次不参加的人（刚让座的） */
  exclude: Set<string>;
  clicks: { pid: string; reaction: number }[];
  /** 第一个有效点击到了以后再等一会儿，网络慢的人反应更快也能赢 */
  decideAt: number | null;
}

interface Table {
  no: number;
  seats: [Seat, Seat];
  game: Game | null;
  deck: [number, number][] | null;
  /** 开局公布的洗牌承诺 SHA-256(盐 + 洗牌)，下完公开盐和洗牌 */
  commit: string;
  salt: string;
  /** 这一步从什么时候开始算（对局中空出座位时暂停，有人坐下重新算） */
  turnStart: number;
  /** 电脑正在想 */
  thinking: boolean;
  /** 这一局开局时给两边预留的（最小单位），下完放回 */
  reservedBy: [number, number];
  log: string[];
  last: { from: number; to: number } | null;
  result: { winner: number | null; reason: string; pay: number; payTo: string | null; deck?: string; salt?: string } | null;
  /** 下完以后到这个时间看要不要让座（桌边有能抢座的观战者）；0 是看过了 */
  nextAt: number;
  /** 这一局开局时间 */
  startedAt: number;
  /** 这一步的推荐（这一方走了就清掉） */
  advice: Advice[];
  adviceSeq: number;
  /** 这一步棋手的手第一次停在哪个子上（格子 → 时间） */
  touched: Map<number, number>;
  /** 棋手关掉了别人的推荐 */
  muted: [boolean, boolean];
  /** 这一局的盲盒（按得到的先后） */
  boxes: Box[];
  /** 每个观战者最后一次推荐时这局走到第几步 */
  lastAdvice: Map<string, number>;
  /** 这一局每一步给悬赏看的东西 */
  moveEvents: MoveEvent[];
  bounties: TableBounties | null;
  grabs: Grab[];
  /** 上次发给这一桌的「下完以后」是哪一种（变了就再发一次） */
  nextKey: string;
  /** 下完以后谁点了「再来一局」（0 红 1 黑） */
  again: [boolean, boolean];
  /** 下完以后到这个时间还没点「再来一局」的人离座；0 是没在等 */
  leaveAt: number;
}

/** 一局下完以后接着怎样：
 *  grab：ms 毫秒后座位交给桌边的观战者；
 *  again：等棋手点「再来一局」（都点了就开，电脑算点了），leave 毫秒后没点的人离座；
 *  why：不开新局（ended 红包结束，paused 红包暂停，closing 临近截止，pool 奖池不够），leave 毫秒后坐着的人离座 */
export type Next = { grab: true; ms: number } | { again: [boolean, boolean]; leave: number } | { why: Closed | "pool"; leave: number } | null;
type Closed = "ended" | "paused" | "closing";
const CLOSED_WHY: Record<Closed, string> = {
  ended: "红包已结束，可以继续观战",
  paused: "红包暂停了领取，暂时不开新局",
  closing: "临近截止，不再开新局，可以继续观战",
};
const nextKeyOf = (n: Next) => (!n ? "" : "grab" in n ? "grab" : "again" in n ? `again:${n.again}` : n.why);
/** 下完以后过多久看要不要让座：先让棋手看清结果 */
const YIELD_MS = 5_000;

export type Out = { to: "all" | string; msg: unknown };

/** 存档里的一个人 */
export interface SavedPlayer {
  id: string;
  name: string;
  wins: number;
  streak: number;
  got: number;
  claimed: boolean;
  frac: number;
}
/** 下完的一局（公开核对用：开局承诺、盐、洗牌、每一步、结果） */
export interface ArchivedGame {
  no: number;
  startedAt: number;
  endedAt: number;
  commit: string;
  salt: string;
  deck: string;
  moves: [number, number][];
  log: string[];
  seats: ({ kind: "human"; id: string; name: string } | { kind: "bot"; tier: number } | null)[];
  result: Table["result"];
}

const EMOTE_IDS = new Set(["e:good", "e:smile", "e:wow", "e:ask", "e:sweat", "e:sad", "e:fire", "e:heart", ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `t:${i}`)]);
const GRAB_MS = 4_000;
const GRAB_MIN_REACTION = 250;
const GRAB_GRACE = 400;
/** 排行榜列前几名（自己不在里面时另外一行） */
const RANK_TOP = 20;
const HIDDEN_VOID_MS = 60_000;
const SIDE_NAME = ["红方", "黑方"];

export class Room {
  players = new Map<string, Player>();
  tables: Table[];
  /** 已经发出的（最小单位） */
  paid = 0;
  events: Out[] = [];
  /** 累计或领取变了、要签一张新凭证的人（服务取走去签） */
  owed = new Set<string>();
  /** 红包结束了（截止、奖池发完、提前结束）：不再开局 */
  ended: string | null = null;
  /** 红包站暂停了领取（判定器连续出错）：不开新局，已经在下的照常 */
  paused = false;
  private summaryDirty = false;
  private summaryAt = 0;
  /** 开着排行榜的人：每秒看一次，榜变了才发给他 */
  private rankWatch = new Set<string>();
  private rankSent = new Map<string, string>();
  private rankAt = 0;
  /** 要写进存档的 */
  dirty = { room: true, players: new Set<string>(), tables: new Set<number>() };
  archive: ArchivedGame[] = [];

  constructor(public id: string, public cfg: RoomConfig, private engine: EnginePool, private now: () => number = () => Date.now()) {
    this.tables = Array.from({ length: cfg.tables }, (_, i) => this.emptyTable(i + 1));
  }

  private emptyTable(no: number): Table {
    return {
      no, seats: [null, null], game: null, deck: null, commit: "", salt: "", turnStart: 0, thinking: false,
      reservedBy: [0, 0], log: [], last: null, result: null, nextAt: 0, startedAt: 0, advice: [], adviceSeq: 0, touched: new Map(), muted: [false, false], boxes: [],
      lastAdvice: new Map(), moveEvents: [], bounties: null, grabs: [], nextKey: "", again: [false, false], leaveAt: 0,
    };
  }

  // ---------- 发消息 ----------

  private send(to: "all" | string, msg: unknown) {
    this.events.push({ to, msg });
  }
  private err(pid: string, message: string, about?: string) {
    this.send(pid, about ? { t: "error", for: about, message } : { t: "error", message });
  }
  private feed(to: "all" | string, no: number | null, text: string, extra: Record<string, unknown> = {}) {
    this.send(to, { t: "event", no, text, ...extra });
  }
  /** 取走要发出去的消息。大厅摘要发给全房间，变了也最多每秒一份（几百人在场时不刷屏） */
  drain(): Out[] {
    if (this.summaryDirty && this.now() - this.summaryAt >= 1_000) {
      this.summaryDirty = false;
      this.summaryAt = this.now();
      this.events.push({ to: "all", msg: this.summary() });
    }
    if (this.rankWatch.size && this.now() - this.rankAt >= 1_000) {
      this.rankAt = this.now();
      this.pushRank();
    }
    const e = this.events;
    this.events = [];
    return e;
  }
  /** 这个人收不收得到发给 @n 的消息 */
  audience(pid: string, no: number) {
    const p = this.players.get(pid);
    return !!p && (p.watching === no || p.seat?.table === no);
  }

  private markP(p: Player) {
    this.dirty.players.add(p.id);
    this.dirty.room = true;
  }

  private fmt(v: number) {
    const step = this.cfg.step ?? "0.01";
    const d = step.includes(".") ? step.split(".")[1].length : 0;
    return (v * Number(step)).toFixed(d);
  }

  // ---------- 人 ----------

  /** 奖池还能用的：总数减去已经发的和正在预留的 */
  get available(): number {
    return this.cfg.pool - this.paid - this.tables.reduce((a, t) => a + t.reservedBy[0] + t.reservedBy[1], 0);
  }

  join(id: string, name: string): Player {
    let p = this.players.get(id);
    if (!p) {
      p = { id, name, wins: 0, streak: 0, got: 0, seat: null, watching: null, claimed: false, hiddenSince: null, rtt: 0, frac: 0, emotes: [] };
      this.players.set(id, p);
    }
    if (p.name !== name || !this.dirty.players.has(id)) this.markP(p);
    p.name = name;
    p.hiddenSince = null;
    p.offSince = null;
    const c = this.cfg;
    this.send(id, {
      t: "hello",
      you: this.me(p),
      room: this.summary(),
      notes: c.notes ?? [],
      cfg: { step: c.step ?? "0.01", unit: c.unit ?? "LDC", pay: c.pay, tables: c.tables, opponent: c.opponent, level: c.level, moveMs: c.moveMs, closeAt: c.closeAt ?? null, deadlineAt: c.deadlineAt ?? null },
    });
    if (p.watching) this.send(id, this.tableView(this.tables[p.watching - 1]));
    return p;
  }

  /** 网页切到后台、断线（false）或回来（true） */
  visible(pid: string, on: boolean) {
    const p = this.players.get(pid);
    if (!p) return;
    const was = p.hiddenSince === null;
    p.hiddenSince = on ? null : (p.hiddenSince ?? this.now());
    if (was !== on && p.watching) this.broadcastTable(this.tables[p.watching - 1]);
  }

  /** 这个人的连接全断了（false）；连回来走 join */
  offline(pid: string) {
    const p = this.players.get(pid);
    if (p) p.offSince ??= this.now();
    this.rankOn(pid, false);
  }

  // ---------- 排行榜：按赢的局数，一样多按拿到的，再按开过的盲盒；发红包的人不上榜 ----------

  /** 打开（true）或关上排行榜；打开时下一次发消息就把榜发过去 */
  rankOn(pid: string, on: boolean) {
    if (on && this.players.has(pid)) {
      this.rankWatch.add(pid);
      this.rankSent.delete(pid);
      this.rankAt = 0;
    } else {
      this.rankWatch.delete(pid);
      this.rankSent.delete(pid);
    }
  }

  ranking() {
    return [...this.players.values()]
      .filter((p) => p.id !== this.cfg.sender && (p.wins > 0 || (p.boxes ?? 0) > 0))
      .sort((a, b) => b.wins - a.wins || b.got - a.got || (b.boxes ?? 0) - (a.boxes ?? 0) || a.name.localeCompare(b.name));
  }

  private pushRank() {
    const list = this.ranking();
    const row = (p: Player, i: number, pid: string) => ({ n: i + 1, name: p.name, wins: p.wins, boxes: p.boxes ?? 0, got: p.got, settled: p.claimed, me: p.id === pid });
    for (const pid of this.rankWatch) {
      const at = list.findIndex((p) => p.id === pid);
      const msg = { t: "rank", rows: list.slice(0, RANK_TOP).map((p, i) => row(p, i, pid)), me: at >= RANK_TOP ? row(list[at], at, pid) : null, total: list.length };
      const key = JSON.stringify(msg);
      if (this.rankSent.get(pid) === key) continue;
      this.rankSent.set(pid, key);
      this.send(pid, msg);
    }
  }

  setRtt(pid: string, ms: number) {
    const p = this.players.get(pid);
    if (p) p.rtt = p.rtt ? Math.round(p.rtt * 0.7 + ms * 0.3) : ms;
  }

  /** 还能不能拿奖励：发红包的人、已经领取的人不能 */
  private earns(p: Player) {
    return !p.claimed && p.id !== this.cfg.sender;
  }
  /** 这个人这一局能拿多少；不能拿的按拿满算 */
  private quoteOf(p: Player, bigCaptures: number, bountyPts: number) {
    if (!this.earns(p)) return { ...quote(this.cfg.pay, { wins: this.cfg.pay.wins, streak: 0, got: 0 }, 0, 0), n: p.wins + 1 };
    return quote(this.cfg.pay, p, bigCaptures, bountyPts);
  }
  private reserveOf(p: Player) {
    return this.earns(p) ? reserveFor(this.cfg.pay, p) : 0;
  }
  private full(p: Player) {
    return p.id !== this.cfg.sender && this.quoteOf(p, 0, 0).full;
  }

  me(p: Player) {
    const q = this.quoteOf(p, 0, 0);
    const role = p.id === this.cfg.sender ? "sender" : p.claimed ? "claimed" : q.full ? "full" : null;
    const t = p.watching ? this.tables[p.watching - 1] : null;
    const boxes = t ? t.boxes.filter((b) => b.owner === p.id).length : 0;
    return { id: p.id, name: p.name, wins: p.wins, streak: p.streak, got: p.got, full: q.full, claimed: p.claimed, role, seat: p.seat, watching: p.watching, boxes };
  }

  summary() {
    return {
      t: "room",
      pool: this.cfg.pool,
      paid: this.paid,
      available: this.available,
      closed: this.closedWhy(),
      tables: this.tables.map((t) => ({
        no: t.no,
        seats: t.seats.map((s) => this.seatView(t, s)),
        playing: !!t.game && !t.game.outcome,
        moves: t.game?.moves.length ?? 0,
        watchers: this.crowd(t).length,
        grab: t.grabs.length > 0,
        // 大厅里每张桌的棋子也照着摆（公开的局面，扣着的子是 x）
        pos: t.game?.pos.toLine() ?? null,
        last: t.last,
      })),
    };
  }

  private seatView(t: Table, s: Seat) {
    if (!s) return null;
    if (s.kind === "bot") return { kind: "bot", name: `电脑 ${s.tier} 级`, tier: s.tier };
    const p = this.players.get(s.id)!;
    const q = this.quoteOf(p, 0, 0);
    return { kind: "human", id: p.id, name: p.name, wins: p.wins, streak: p.streak, got: p.got, full: q.full, claimed: p.claimed, sender: p.id === this.cfg.sender, away: p.hiddenSince !== null };
  }

  /** 站在这一桌边上的观战者（不算坐着的） */
  private crowd(t: Table) {
    return [...this.players.values()].filter((p) => p.watching === t.no && !p.seat);
  }

  /** 一桌的公开状态（谁都能看） */
  tableView(t: Table) {
    const g = t.game;
    const now = this.now();
    const vacant = this.vacantSide(t);
    const unit = unitOf(this.cfg.pay);
    const bounty = (b: { key: string; text: string; tier: number }) => ({ ...b, value: Math.floor(TIER_PTS[b.tier] * unit) });
    const quotes = [0, 1].map((side) => {
      const s = t.seats[side];
      if (!s || s.kind !== "human" || !g) return null;
      return this.quoteOf(this.players.get(s.id)!, this.bigCaptures(g, side), t.bounties?.pts(side) ?? 0);
    });
    const boxCount = new Map<string, number>();
    for (const b of t.boxes) boxCount.set(b.owner, (boxCount.get(b.owner) ?? 0) + 1);
    return {
      t: "table",
      no: t.no,
      seats: t.seats.map((s) => this.seatView(t, s)),
      pos: g?.pos.toLine() ?? null,
      turn: g ? g.pos.stm : null,
      moveMs: this.cfg.moveMs,
      /** 这一步还剩多少毫秒（网页倒数用）；空出座位暂停时是 null */
      moveLeft: g && !g.outcome && vacant === null ? Math.max(0, t.turnStart + this.cfg.moveMs - now) : null,
      /** 对局中空出来的座位（0 红 1 黑）：这局暂停，桌边的人可以坐下接着下 */
      vacant,
      log: t.log,
      last: t.last,
      commit: t.commit,
      quotes,
      result: t.result,
      next: this.nextOf(t),
      advice: [...t.advice]
        .sort((a, b) => b.owners.length - a.owners.length || a.seq - b.seq)
        .map((a) => ({ from: a.from, to: a.to, text: a.text, owners: a.owners.map((id) => ({ id, name: this.players.get(id)?.name ?? "" })) })),
      adviceOpen: !!g && !g.outcome && !this.adviceBlock(t, g.pos.stm),
      muted: t.muted,
      bounties: t.bounties ? { open: t.bounties.open.filter(Boolean).map((b) => bounty(b!)), won: t.bounties.won.map((l) => l.map(bounty)) } : null,
      crowd: this.crowd(t).map((p) => ({ id: p.id, name: p.name, boxes: boxCount.get(p.id) ?? 0, away: p.hiddenSince !== null })),
      grabs: t.grabs.map((gr) => ({ side: gr.side, left: Math.max(0, gr.until - now) })),
    };
  }

  private broadcastTable(t: Table) {
    t.nextKey = nextKeyOf(this.nextOf(t));
    this.send(`@${t.no}`, this.tableView(t));
    this.summaryDirty = true;
    this.dirty.tables.add(t.no);
  }

  // ---------- 看、坐、走 ----------

  watch(pid: string, no: number) {
    const p = this.players.get(pid);
    const t = this.tables[no - 1];
    if (!p || !t) return this.err(pid, "没有这张桌子");
    if (p.seat && p.seat.table !== no) return this.err(pid, `你正在 ${p.seat.table} 号桌对局，前往其他桌前请先离座`);
    const from = p.watching;
    if (from === no) return this.send(pid, this.tableView(t));
    p.watching = no;
    // 离开原来那一桌：那一桌的盲盒作废，推荐收回（网页已经问过）
    if (from) {
      const old = this.tables[from - 1];
      this.dropBoxes(old, (b) => b.owner === pid);
      this.withdraw(old, pid);
      this.broadcastTable(old);
    }
    this.broadcastTable(t);
    this.send(pid, { t: "you", you: this.me(p) });
  }

  /** 入座：空桌坐红方；对面空着、在等人的桌子坐黑方；对局中空出来的座位坐下就接着下 */
  sit(pid: string, no: number) {
    const p = this.players.get(pid);
    const t = this.tables[no - 1];
    if (!p || !t) return this.err(pid, "没有这张桌子");
    const vacant = this.vacantSide(t);
    const closed = vacant === null ? this.closedWhy() : null;
    if (closed) return this.err(pid, closed);
    if (p.seat) return this.err(pid, `你正在 ${p.seat.table} 号桌对局，前往其他桌前请先离座`);
    if (vacant !== null) return this.takeOver(t, vacant, p);
    if (t.game && !t.game.outcome) return this.err(pid, "这一桌正在对局");
    if (t.grabs.length) return this.err(pid, "这一桌的座位正在抢座");
    let side: number;
    if (!t.seats[RED]) side = RED;
    else if (!t.seats[BLACK] && this.cfg.opponent !== "bot") side = BLACK;
    else return this.err(pid, "这一桌没有空座位");
    if (!this.full(p) && this.reserveOf(p) > this.available) return this.err(pid, "奖池余额不足，无法开始新的一局");
    if (p.watching && p.watching !== no) this.watch(pid, no);
    this.seatHuman(t, side, p);
    if (this.cfg.opponent === "bot" && !t.seats[BLACK]) t.seats[BLACK] = { kind: "bot", tier: this.tierFor(p) };
    // 下完的桌：坐下来的人就是要下，另一边还要点「再来一局」
    if (t.game?.outcome) {
      t.again[side] = true;
      return this.tryNext(t);
    }
    this.maybeStart(t);
    this.broadcastTable(t);
  }

  /** 对局中空出来的座位（0 红 1 黑）；没有是 null。空着时这局暂停 */
  private vacantSide(t: Table): number | null {
    const g = t.game;
    if (!g || g.outcome) return null;
    if (!t.seats[RED] && t.seats[BLACK]) return RED;
    if (!t.seats[BLACK] && t.seats[RED]) return BLACK;
    return null;
  }

  /** 坐到对局中空出来的座位，接着下：这一方吃过的子、做到的悬赏都接着算，预留按坐下的人重算，这一步重新计时 */
  private takeOver(t: Table, side: number, p: Player) {
    if (!this.full(p) && this.reserveOf(p) > this.available) return this.err(p.id, "奖池余额不足，无法开始新的一局");
    if (p.watching !== t.no) this.watch(p.id, t.no);
    this.seatHuman(t, side, p);
    t.reservedBy[side] = this.reserveOf(p);
    t.turnStart = this.now();
    this.feed(`@${t.no}`, t.no, `${t.no} 号桌：${p.name} 坐到${SIDE_NAME[side]}接着下`, { kind: "took", who: p.id, side });
    this.broadcastTable(t);
  }

  /** 坐着等对手的人叫电脑：开局前就和电脑下；对局中对方离开了，电脑坐过去接着下。没有电脑的红包不行 */
  callBot(pid: string) {
    const p = this.players.get(pid);
    if (!p?.seat) return;
    const t = this.tables[p.seat.table - 1];
    const side = p.seat.side ^ 1;
    if (this.cfg.opponent === "human") return this.err(pid, "这个红包只和真人下");
    if (t.seats[side]) return this.err(pid, "对面已经有人了");
    if (t.grabs.length) return this.err(pid, "这一桌的座位正在抢座");
    const vacant = this.vacantSide(t) === side;
    if (!vacant && this.closedWhy()) return this.err(pid, this.closedWhy()!);
    t.seats[side] = { kind: "bot", tier: this.tierFor(p) };
    if (vacant) {
      t.turnStart = this.now();
      this.feed(`@${t.no}`, t.no, `${t.no} 号桌：电脑坐到${SIDE_NAME[side]}接着下`, { kind: "took", side });
    } else if (t.game?.outcome) {
      // 下完的桌叫电脑：就是要再来一局
      t.again[p.seat.side] = true;
      return this.tryNext(t);
    } else this.maybeStart(t);
    this.broadcastTable(t);
  }

  private seatHuman(t: Table, side: number, p: Player) {
    t.seats[side] = { kind: "human", id: p.id };
    p.seat = { table: t.no, side };
    p.watching = t.no;
    // 另一边还坐着人（正看着上一局的结果）就留着；桌上只有自己了，上一局收起来，这张桌从头开始
    if (t.seats[side ^ 1]?.kind !== "human") {
      t.result = null;
      if (t.game?.outcome) {
        t.game = null;
        t.again = [false, false];
        t.leaveAt = 0;
        t.nextAt = 0;
      }
    }
    // 坐下的人不再是观战者：他在这一桌的推荐收回，盲盒作废
    this.withdraw(t, p.id);
    this.dropBoxes(t, (b) => b.owner === p.id);
    this.send(p.id, { t: "you", you: this.me(p) });
  }

  /** 现在不开新局的原因；能开是 null */
  closedWhy(): string | null {
    const k = this.closedKind();
    return k ? CLOSED_WHY[k] : null;
  }
  /** 不开新局的原因；能开是 null */
  private closedKind(): Closed | null {
    if (this.ended) return "ended";
    if (this.paused) return "paused";
    if (this.cfg.closeAt != null && this.now() >= this.cfg.closeAt) return "closing";
    return null;
  }

  /** 一局下完以后接着怎样（见 Next）。在下、没下过、正在抢座、桌上没人是 null */
  private nextOf(t: Table): Next {
    if (!t.game?.outcome || !t.result || t.grabs.length || !t.seats.some((s) => s?.kind === "human")) return null;
    const now = this.now();
    const leave = Math.max(0, t.leaveAt - now);
    const why = this.closedKind();
    if (why) return { why, leave };
    if (t.nextAt > now && this.yieldSides(t).length) return { grab: true, ms: t.nextAt - now };
    const short = t.seats.some((s) => s?.kind === "human" && !this.canStart(this.players.get(s.id)!));
    if (short) return { why: "pool", leave };
    return { again: [t.again[0], t.again[1]], leave };
  }
  /** 这个人开得了新的一局吗（奖池够预留；拿满了的不用预留） */
  private canStart(p: Player) {
    return this.full(p) || this.reserveOf(p) <= this.available;
  }
  /** 下完以后哪几边的座位要交给观战者：坐着的人，桌边有能抢这个座位的观战者 */
  private yieldSides(t: Table): number[] {
    const seated = t.seats.map((s) => (s?.kind === "human" ? s.id : null));
    const yielders = new Set(seated.filter((id): id is string => !!id));
    return [RED, BLACK].filter((side) => seated[side] && this.crowd(t).some((x) => !this.grabBlock(t, side, x, yielders)));
  }

  /** 下完以后点「再来一局」：两边都点了（电脑算点了）就开；对面空着就等人入座 */
  again(pid: string) {
    const p = this.players.get(pid);
    if (!p?.seat) return;
    const t = this.tables[p.seat.table - 1];
    const nx = this.nextOf(t);
    if (!nx || !("again" in nx)) return this.err(pid, nx && "why" in nx ? (nx.why === "pool" ? "奖池余额不足，无法开始新的一局" : CLOSED_WHY[nx.why]) : "现在不能再来一局");
    t.again[p.seat.side] = true;
    this.tryNext(t);
  }
  /** 网页说它会什么：有「再来一局」按钮 */
  caps(pid: string, m: { again?: unknown }) {
    const p = this.players.get(pid);
    if (p) p.knowsAgain = m.again === true;
  }
  /** 下完的桌：坐着的都愿意再来一局（电脑算愿意），两边都有人，就开下一局 */
  private tryNext(t: Table) {
    if (this.closedKind()) return this.broadcastTable(t);
    const ready = t.seats.every((s, i) => s && (s.kind === "bot" || t.again[i]));
    if (!ready) return this.broadcastTable(t);
    const humans = t.seats.flatMap((s) => (s?.kind === "human" ? [this.players.get(s.id)!] : []));
    if (humans.some((p) => !this.canStart(p))) {
      for (const p of humans) this.err(p.id, "奖池余额不足，无法开始新的一局");
      return this.broadcastTable(t);
    }
    t.game = null;
    for (const side of [RED, BLACK]) {
      const s = t.seats[side];
      if (s?.kind === "bot") {
        const h = t.seats[side ^ 1];
        s.tier = h?.kind === "human" ? this.tierFor(this.players.get(h.id)!) : s.tier;
      }
    }
    this.maybeStart(t);
    this.broadcastTable(t);
  }

  /** 电脑几级：发红包的人选的，所有人一样 */
  private tierFor(_p: PlayerMoney) {
    return this.cfg.level;
  }

  private maybeStart(t: Table) {
    if (t.game && !t.game.outcome) return;
    if (!t.seats[RED] || !t.seats[BLACK] || t.grabs.length) return;
    t.deck = Game.shuffle();
    t.game = new Game(t.deck);
    t.salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    t.commit = sha256hex(t.salt + Game.deckLine(t.deck));
    t.turnStart = this.now();
    t.startedAt = t.turnStart;
    t.log = [];
    t.last = null;
    t.result = null;
    t.advice = [];
    t.touched = new Map();
    t.boxes = [];
    t.lastAdvice = new Map();
    t.moveEvents = [];
    t.bounties = null;
    if (this.cfg.pay.bonus > 0) {
      t.bounties = new TableBounties(t.salt);
      t.bounties.start([]);
    }
    t.reservedBy = [0, 0];
    t.nextAt = 0;
    t.leaveAt = 0;
    t.again = [false, false];
    for (const side of [RED, BLACK]) {
      const s = t.seats[side];
      if (s?.kind === "human") t.reservedBy[side] = this.reserveOf(this.players.get(s.id)!);
    }
    this.broadcastTable(t);
  }

  /** 走一步（人） */
  move(pid: string, no: number, m: Move) {
    const t = this.tables[no - 1];
    const g = t?.game;
    if (!t || !g || g.outcome) return this.err(pid, "这一桌没有在对局");
    const side = g.pos.stm;
    const s = t.seats[side];
    if (!s || s.kind !== "human" || s.id !== pid) return this.err(pid, "现在不是你走");
    if (this.vacantSide(t) !== null) return this.err(pid, "对方座位空着，等人坐下再走");
    if (!g.legalMoves().some((x) => sameMove(x, m))) return this.err(pid, "该棋子不能走到这里");
    this.apply(t, m, true);
  }

  /** 棋手的手停到一个子上（网页拿起这个子时发）：大家看得到；之后推荐这个子的不得盲盒 */
  touch(pid: string, no: number, from: number) {
    const t = this.tables[no - 1];
    const g = t?.game;
    if (!t || !g || g.outcome) return;
    const s = t.seats[g.pos.stm];
    if (!s || s.kind !== "human" || s.id !== pid || !Number.isInteger(from) || from < 0 || from >= 90) return;
    if (!t.touched.has(from)) t.touched.set(from, this.now());
    this.send(`@${t.no}`, { t: "hand", no: t.no, side: g.pos.stm, from });
  }

  /** 认输：随时可以 */
  resign(pid: string) {
    const p = this.players.get(pid);
    if (!p?.seat) return;
    const t = this.tables[p.seat.table - 1];
    const g = t.game;
    if (!g || g.outcome) return this.err(pid, "这一桌没有在对局");
    g.finish(p.seat.side, "Resign");
    this.finish(t);
    this.broadcastTable(t);
  }

  private apply(t: Table, m: Move, byHuman: boolean) {
    const g = t.game!;
    const side = g.pos.stm;
    const now = this.now();
    const before = g.pos.cells[m.from];
    const as = isDark(before) ? homeKind(m.from) : kindOf(before);
    const ply = g.moves.length;
    const gone = g.moves.filter((mi) => mi.captured).length;
    const text = notate(g.pos, m);
    const info = g.play(m);
    t.log.push(text + describe(info));
    t.last = { from: m.from, to: m.to };
    t.turnStart = now;
    // 采用：棋手走的正好是推荐的着法（自己走的正好是也算）
    const seat = t.seats[side];
    if (byHuman && seat?.kind === "human") this.adopt(t, seat.id, side, m, info, stageOf(ply, gone));
    t.advice = [];
    t.touched = new Map();
    // 悬赏
    const e: MoveEvent = {
      side,
      as,
      dark: isDark(before),
      own: info.revealed ? info.revealed[0] === side : true,
      over: !ownHalf(side, rankOf(m.to)),
      cap: info.captured ? [info.captured[0], info.captured[1]] : null,
      win: g.outcome?.winner === side,
    };
    t.moveEvents.push(e);
    if (t.bounties) {
      const bot = seat?.kind !== "human" || !byHuman;
      for (const d of t.bounties.onMove(t.moveEvents, e, bot)) {
        const who = seat?.kind === "human" ? this.players.get(seat.id)!.name : "电脑";
        const value = Math.floor(TIER_PTS[d.tier] * unitOf(this.cfg.pay));
        if (d.bot) this.feed("all", t.no, `${t.no} 号桌：电脑完成悬赏「${d.text}」，本条作废，已补充新悬赏`, { kind: "bounty", side, key: d.key, bot: true });
        else this.feed("all", t.no, `${t.no} 号桌：${who} 完成悬赏「${d.text}」，本局获胜后发放 ${this.fmt(value)}`, { kind: "bounty", side, key: d.key, who: seat?.kind === "human" ? seat.id : null, name: who });
      }
    }
    if (g.outcome) this.finish(t);
    this.broadcastTable(t);
  }

  /** 这一局这一方吃掉对方的车马炮个数 */
  private bigCaptures(g: Game, side: number) {
    return g.moves.filter((mi) => mi.side === side && mi.captured && mi.captured[0] !== side && [N, R, C].includes(mi.captured[1])).length;
  }

  // ---------- 推荐、采用、盲盒 ----------

  /** 这一方现在不能推荐的原因 */
  private adviceBlock(t: Table, side: number): string | null {
    const g = t.game;
    if (!g || g.outcome) return "这一桌没有在对局";
    const s = t.seats[side];
    if (!s) return "座位空着，有人坐下后才能提建议";
    if (s.kind === "bot") return t.thinking ? "电脑正在走棋，请稍候" : "不能给电脑提建议";
    if (t.muted[side]) return "该棋手已关闭观战建议";
    return null;
  }

  /** 推荐一步（同一步再推荐一次就是取消）；一人同时只推荐一步 */
  advise(pid: string, no: number, m: Move) {
    const p = this.players.get(pid);
    const t = this.tables[no - 1];
    const g = t?.game;
    if (!p || !t) return this.err(pid, "没有这张桌子", "advice");
    if (p.seat) return this.err(pid, "对局中不能提建议", "advice");
    if (p.watching !== no) return this.err(pid, `请先前往 ${no} 号桌`, "advice");
    const side = g?.pos.stm ?? RED;
    const block = this.adviceBlock(t, side);
    if (block) return this.err(pid, block, "advice");
    // 扣着的子格子里记的颜色就是谁来走它
    const cell = g!.pos.cells[m.from];
    const mover = cell ? sideOf(cell) : -1;
    if (mover !== side) return this.err(pid, `现在轮到${SIDE_NAME[side]}，只能给${SIDE_NAME[side]}提建议`, "advice");
    if (!g!.legalMoves().some((x) => sameMove(x, m))) return this.err(pid, "该棋子不能走到这里", "advice");
    const same = t.advice.find((a) => a.from === m.from && a.to === m.to);
    if (same?.owners.includes(pid)) {
      this.withdraw(t, pid);
    } else {
      this.withdraw(t, pid);
      const now = this.now();
      if (same) {
        same.owners.push(pid);
        same.at.set(pid, now);
      } else t.advice.push({ from: m.from, to: m.to, text: notate(g!.pos, m), owners: [pid], at: new Map([[pid, now]]), seq: ++t.adviceSeq });
      t.lastAdvice.set(pid, g!.moves.length);
    }
    this.broadcastTable(t);
  }

  /** 收回这个人这一步的推荐 */
  private withdraw(t: Table, pid: string) {
    for (const a of t.advice) {
      const i = a.owners.indexOf(pid);
      if (i >= 0) {
        a.owners.splice(i, 1);
        a.at.delete(pid);
      }
    }
    t.advice = t.advice.filter((a) => a.owners.length);
  }

  /** 棋手关掉（或打开）别人给他的推荐 */
  mute(pid: string, on: boolean) {
    const p = this.players.get(pid);
    if (!p?.seat) return;
    const t = this.tables[p.seat.table - 1];
    t.muted[p.seat.side] = on;
    if (on && t.game && t.game.pos.stm === p.seat.side) t.advice = [];
    this.broadcastTable(t);
  }

  /** 棋手走了一步：和推荐的着法一样就是采用，推荐这一步的观战者各得一个盲盒 */
  private adopt(t: Table, adopter: string, side: number, m: Move, info: MoveInfo, stage: number) {
    const a = t.advice.find((x) => x.from === m.from && x.to === m.to);
    if (!a) return;
    const touched = t.touched.get(m.from);
    const boxed: string[] = [];
    a.owners.forEach((owner, i) => {
      const o = this.players.get(owner);
      if (!o || !this.earns(o) || this.full(o) || o.watching !== t.no) return;
      // 赶在棋手的手第一次停到这个子上之前推荐的才算
      if (touched !== undefined && (a.at.get(owner) ?? Infinity) >= touched) return;
      const cap = !!info.captured;
      const mate = !!info.captured && info.captured[0] !== side && info.captured[1] === K;
      t.boxes.push({ owner, adopter, side, first: i === 0, stage, cap, mate });
      boxed.push(owner);
    });
    const name = this.players.get(adopter)!.name;
    const first = this.players.get(a.owners[0])?.name ?? "";
    const n = a.owners.length;
    // 名字后面空一格，「等 3 人」后面不空：「温酒 采用了 momo 的建议」「采用了 momo 等 3 人的建议」
    const who = n > 1 ? `${first} 等 ${n} 人` : `${first} `;
    const text =
      boxed.length === 0 ? `${name} 采用了 ${who}的建议` : boxed.length === 1 && n === 1 ? `${name} 采用了 ${who}的建议，${first} 获得 1 个盲盒` : `${name} 采用了 ${who}的建议，${boxed.length} 人各获得 1 个盲盒`;
    this.feed(`@${t.no}`, t.no, text, { kind: "adopt", adopter, side, owners: a.owners, boxed });
    for (const o of boxed) {
      this.send(o, { t: "event", no: t.no, kind: "box", text: `${name} 采用了你的建议，你获得 1 个盲盒，${SIDE_NAME[side]}获胜后开启` });
      this.send(o, { t: "you", you: this.me(this.players.get(o)!) });
    }
  }

  /** 去掉一些盲盒（作废），告诉手里少了盲盒的人 */
  private dropBoxes(t: Table, pred: (b: Box) => boolean, why?: string) {
    const out = t.boxes.filter(pred);
    if (!out.length) return;
    t.boxes = t.boxes.filter((b) => !pred(b));
    this.dirty.tables.add(t.no);
    for (const owner of new Set(out.map((b) => b.owner))) {
      if (why) this.send(owner, { t: "event", no: t.no, kind: "box-void", text: why });
      const p = this.players.get(owner);
      if (p) this.send(owner, { t: "you", you: this.me(p) });
    }
  }

  /** 获胜的棋手名下的盲盒当场开；别的（输了、和了、没算数的）作废 */
  private openTableBoxes(t: Table, winner: Player | null, side: number | null, scoop: number) {
    const ply = t.game!.moves.length;
    const holders = new Set(t.boxes.map((b) => b.owner));
    // 下标按这位棋手名下盲盒的先后，参与随机数（谁采用了谁的推荐是公开的，下完能重算）
    const all = t.boxes.filter((b) => winner && b.adopter === winner.id && b.side === side);
    t.boxes = [];
    const refresh = () => {
      for (const o of holders) {
        const p = this.players.get(o);
        if (p) this.send(o, { t: "you", you: this.me(p) });
      }
    };
    const owners = [...new Set(all.map((b) => b.owner))];
    if (!owners.length) return refresh();
    const names = (l: string[]) => l.map((o) => this.players.get(o)?.name ?? "").join("、");
    if (scoop <= 0) {
      this.feed(`@${t.no}`, t.no, `${t.no} 号桌：${winner!.name} 本局不发放奖励，盲盒未开启`, { kind: "boxes" });
      return refresh();
    }
    const gone = owners.filter((o) => this.players.get(o)?.watching !== t.no || !this.earns(this.players.get(o)!));
    const idle = owners.filter((o) => !gone.includes(o) && ply - (t.lastAdvice.get(o) ?? -99) > 10);
    const live = all.map((b, i) => (gone.includes(b.owner) || idle.includes(b.owner) ? -1 : i)).filter((i) => i >= 0);
    const opened = openBoxes(all, live, scoop, t.salt, this.available);
    const parts: string[] = [];
    for (const [o, v] of opened.got) {
      const p = this.players.get(o)!;
      p.frac += v;
      const whole = Math.floor(p.frac);
      p.frac -= whole;
      const give = Math.max(0, Math.min(whole, this.cfg.pay.cap - p.got, this.available));
      p.got += give;
      this.paid += give;
      this.markP(p);
      if (give > 0) this.owed.add(o);
      if (this.full(p)) {
        p.claimed = true;
        this.owed.add(o);
      }
      parts.push(give > 0 ? `${p.name} 获得 ${this.fmt(give)}` : `${p.name} 获得不足 ${this.fmt(1)}，已记入`);
      this.send(o, { t: "box", no: t.no, got: give, n: all.filter((b) => b.owner === o).length });
    }
    const empty = owners.filter((o) => !gone.includes(o) && !idle.includes(o) && !opened.got.has(o));
    for (const o of empty) this.send(o, { t: "box", no: t.no, got: 0, n: all.filter((b) => b.owner === o).length });
    // 开过几个盲盒：中没中都算（作废的不算）
    for (const o of [...opened.got.keys(), ...empty]) {
      const p = this.players.get(o);
      if (!p) continue;
      p.boxes = (p.boxes ?? 0) + all.filter((b) => b.owner === o).length;
      this.markP(p);
    }
    if (empty.length) parts.push(`${names(empty)} 未中奖`);
    if (gone.length) parts.push(`${names(gone)} 中途离开，盲盒作废`);
    if (idle.length) parts.push(`${names(idle)} 最后 5 步没有提建议，盲盒作废`);
    this.feed(`@${t.no}`, t.no, `${t.no} 号桌开启盲盒：${parts.join("；")}`, { kind: "boxes", pot: opened.pot, weight: live.reduce((a, i) => a + boxWeight(all[i]), 0) });
    refresh();
  }

  // ---------- 下完 ----------

  private finish(t: Table) {
    const g = t.game!;
    const o = g.outcome!;
    let pay = 0;
    let payTo: string | null = null;
    const humans = t.seats.map((s) => (s?.kind === "human" ? this.players.get(s.id)! : null));
    const counted = o.reason !== "Aborted";
    let winner: Player | null = null;
    if (o.winner !== null) {
      const w = humans[o.winner];
      const l = humans[o.winner ^ 1];
      if (w && counted) {
        winner = w;
        const q = this.quoteOf(w, this.bigCaptures(g, o.winner), t.bounties?.pts(o.winner) ?? 0);
        t.reservedBy = [0, 0];
        pay = Math.max(0, Math.min(q.total, this.available));
        if (pay > 0 || !q.full) {
          w.got += pay;
          w.wins += 1;
          this.paid += pay;
          payTo = w.id;
          // 赢满、拿满：自动领取
          if (this.quoteOf(w, 0, 0).full) w.claimed = true;
          if (pay > 0 || w.claimed) this.owed.add(w.id);
        }
        w.streak += 1;
        this.markP(w);
        const extra = q.add > 0 && pay > 0 ? `（含加成 ${this.fmt(Math.min(q.add, pay))}）` : "";
        this.feed("all", t.no, pay > 0 ? `${t.no} 号桌：${w.name} 获胜，获得 ${this.fmt(pay)}${extra}` : `${t.no} 号桌：${w.name} 获胜，已达个人上限，本局不发放`, { kind: "win", who: w.id, pay });
      }
      if (l) {
        l.streak = 0;
        this.markP(l);
      }
    }
    t.reservedBy = [0, 0];
    this.openTableBoxes(t, winner, o.winner, pay);
    if (t.deck && g.moves.length)
      this.archive.push({
        no: t.no,
        startedAt: t.startedAt,
        endedAt: this.now(),
        commit: t.commit,
        salt: t.salt,
        deck: Game.deckLine(t.deck),
        moves: g.moves.map((mi) => [mi.move.from, mi.move.to]),
        log: t.log.slice(),
        seats: t.seats.map((s) => (s?.kind === "human" ? { kind: "human" as const, id: s.id, name: this.players.get(s.id)!.name } : s)),
        result: { winner: o.winner, reason: o.reason, pay, payTo },
      });
    t.advice = [];
    t.result = { winner: o.winner, reason: o.reason, pay, payTo, deck: t.deck ? Game.deckLine(t.deck) : undefined, salt: t.salt };
    // 先停一会儿让棋手看清结果，再看要不要让座；之后等棋手点「再来一局」，每步限时那么久不点就离座
    t.nextAt = this.now() + YIELD_MS;
    t.leaveAt = this.now() + this.cfg.moveMs;
    t.again = [false, false];
    for (const h of humans) if (h) this.send(h.id, { t: "you", you: this.me(h) });
  }


  // ---------- 离座、抢座、接手 ----------

  /** 离座：对局中离座，另一边还有人就暂停等人接着下（自己也能坐回去）；另一边没人了这局结束 */
  stand(pid: string) {
    const p = this.players.get(pid);
    if (!p?.seat) return;
    this.leaveSeat(this.tables[p.seat.table - 1], p, "stand");
  }

  /** 棋手离开座位（自己离座、超时） */
  private leaveSeat(t: Table, p: Player, why: "stand" | "timeout") {
    const side = p.seat!.side;
    const g = t.game;
    const running = !!g && !g.outcome;
    t.seats[side] = null;
    p.seat = null;
    t.reservedBy[side] = 0;
    this.send(p.id, { t: "you", you: this.me(p) });
    if (!running) {
      // 没在下：只剩电脑就都散了
      if (t.seats.every((s) => !s || s.kind === "bot")) t.seats = [null, null];
      t.game = g?.outcome ? g : null;
      this.broadcastTable(t);
      return;
    }
    p.streak = 0;
    this.markP(p);
    // 他采用产生的盲盒作废
    this.dropBoxes(t, (b) => b.adopter === p.id, `${p.name} 已离座，其采用产生的盲盒作废`);
    t.advice = g!.pos.stm === side ? [] : t.advice;
    const gone = why === "timeout" ? "超时，已离开座位" : "离开了座位";
    const you = why === "timeout" ? "你超时了，已离开座位" : "你离开了座位";
    if (t.seats[side ^ 1]?.kind === "human") {
      // 另一边还有人：这局暂停，空座位一直开着，谁坐下谁接着下；剩下的人也可以叫电脑
      this.send(p.id, { t: "event", no: t.no, kind: "left", text: `${you}，连胜中断。座位还空着时可以坐回去接着下` });
      this.feed(`@${t.no}`, t.no, `${t.no} 号桌：${p.name} ${gone}`, { kind: "vacant", who: p.id, side });
    } else {
      this.send(p.id, { t: "event", no: t.no, kind: "left", text: `${you}，本局结束，不计胜负` });
      g!.finish(null, "Aborted");
      this.finish(t);
      if (t.seats.every((s) => !s || s.kind === "bot")) t.seats = [null, null];
      this.feed(`@${t.no}`, t.no, `${t.no} 号桌：${p.name} ${gone}，本局结束，不计胜负`);
    }
    this.broadcastTable(t);
  }

  /** 能抢这个座位吗；不能就是原因 */
  private grabBlock(t: Table, side: number, p: Player, exclude: Set<string>): string | null {
    if (p.seat) return `你正在 ${p.seat.table} 号桌对局，前往其他桌前请先离座`;
    if (p.watching !== t.no) return `请先前往 ${t.no} 号桌`;
    if (exclude.has(p.id)) return "本局结束，座位交给观战者。座位再次空出时可抢座";
    if (p.hiddenSince !== null) return "页面不在前台，不能抢座";
    if (p.claimed) return "已经领取，不能抢座";
    if (this.full(p)) return "已达个人上限，不能抢座";
    if (this.reserveOf(p) > this.available) return "奖池余额不足，无法开始新的一局";
    return null;
  }

  /** 开一次抢座；桌边没有能抢的人就不开，回 false */
  private openGrab(t: Table, side: number, exclude: Set<string>): boolean {
    if (this.closedWhy()) return false;
    const can = this.crowd(t).filter((p) => !this.grabBlock(t, side, p, exclude));
    if (!can.length) return false;
    const now = this.now();
    const gr: Grab = { side, opened: now, until: now + GRAB_MS, exclude, clicks: [], decideAt: null };
    t.grabs.push(gr);
    for (const p of can) this.send(p.id, { t: "grab", no: t.no, side, ms: GRAB_MS });
    return true;
  }

  /** 点了抢座 */
  grab(pid: string, no: number, side: number) {
    const p = this.players.get(pid);
    const t = this.tables[no - 1];
    const gr = t?.grabs.find((x) => x.side === side);
    if (!p || !t || !gr) return this.err(pid, "抢座已结束", "grab");
    const block = this.grabBlock(t, side, p, gr.exclude);
    if (block) return this.err(pid, block, "grab");
    if (gr.clicks.some((c) => c.pid === pid)) return;
    // 反应时间 = 收到点击 − 发出按钮 − 一个来回；不到 0.25 秒的不算（人没这么快）
    const reaction = this.now() - gr.opened - p.rtt;
    if (reaction < GRAB_MIN_REACTION) return;
    gr.clicks.push({ pid, reaction });
    gr.decideAt ??= this.now() + GRAB_GRACE;
  }

  /** 到时间了：反应最快的人入座 */
  private settleGrab(t: Table, gr: Grab) {
    t.grabs = t.grabs.filter((x) => x !== gr);
    const valid = gr.clicks
      .filter((c) => !this.grabBlock(t, gr.side, this.players.get(c.pid)!, gr.exclude))
      .sort((a, b) => a.reaction - b.reaction);
    const win = valid[0];
    if (!win) {
      this.afterYield(t);
      this.broadcastTable(t);
      return;
    }
    const p = this.players.get(win.pid)!;
    const secs = (win.reaction / 1000).toFixed(2);
    this.seatHuman(t, gr.side, p);
    this.feed("all", t.no, `${t.no} 号桌：${p.name} 抢到${SIDE_NAME[gr.side]}座位（${secs} 秒）`, { kind: "grab", who: p.id, side: gr.side });
    this.send(p.id, { t: "event", no: t.no, kind: "seated", text: "已入座" });
    for (const c of gr.clicks) if (c.pid !== p.id) this.send(c.pid, { t: "event", no: t.no, kind: "grab-lost", text: `${p.name} 用时 ${secs} 秒，你用时 ${(c.reaction / 1000).toFixed(2)} 秒，未抢到座位` });
    this.afterYield(t);
    this.broadcastTable(t);
  }

  /** 让座的抢座结束以后：两边都有人就开局；只剩一个人：只和电脑下的配电脑，其余等人（有电脑时他自己可以叫）；只剩电脑就散了 */
  private afterYield(t: Table) {
    if (t.grabs.length) return;
    if (t.game?.outcome) t.game = null;
    if (t.seats.every((s) => !s || s.kind === "bot")) {
      t.seats = [null, null];
      return;
    }
    const human = t.seats.find((s) => s?.kind === "human") as { id: string };
    const p = this.players.get(human.id)!;
    if (this.cfg.opponent === "bot" && !t.seats[BLACK]) t.seats[BLACK] = { kind: "bot", tier: this.tierFor(p) };
    for (const side of [RED, BLACK]) {
      const s = t.seats[side];
      if (s?.kind === "bot") s.tier = this.tierFor(p);
    }
    if (!t.seats[RED] || !t.seats[BLACK]) {
      // 坐到红方去等人
      if (!t.seats[RED]) {
        t.seats[RED] = t.seats[BLACK];
        t.seats[BLACK] = null;
        p.seat = { table: t.no, side: RED };
        this.send(p.id, { t: "you", you: this.me(p) });
      }
      return;
    }
    this.maybeStart(t);
  }

  // ---------- 领取、结束 ----------

  /** 领取：之后获胜和盲盒不再发放奖励。对局中不能领 */
  claim(pid: string) {
    const p = this.players.get(pid);
    if (!p) return;
    if (p.claimed) {
      this.owed.add(pid);
      return;
    }
    if (p.got <= 0) return this.err(pid, "还没有获得奖励，无需领取");
    if (p.seat) {
      const t = this.tables[p.seat.table - 1];
      if (t.game && !t.game.outcome) return this.err(pid, "对局中不能领取，请下完这一局再领取");
    }
    p.claimed = true;
    this.markP(p);
    if (p.watching) this.dropBoxes(this.tables[p.watching - 1], (b) => b.owner === pid);
    this.owed.add(pid);
    this.send(pid, { t: "you", you: this.me(p) });
  }

  /** 网页要最新的凭证（比如 hb.myView() 里的累计落后了） */
  resend(pid: string) {
    const p = this.players.get(pid);
    if (p && p.got > 0) this.owed.add(pid);
  }

  /** 红包站说红包结束了，或者到了截止：没下完的局不算，不再开局 */
  end(why: string) {
    if (this.ended) return;
    this.ended = why;
    this.dirty.room = true;
    for (const t of this.tables) {
      t.grabs = [];
      if (t.game && !t.game.outcome) {
        t.game.finish(null, "Aborted");
        this.finish(t);
        this.feed("all", t.no, `${t.no} 号桌：${why}，本局不计胜负`);
      }
      t.nextAt = 0;
      this.broadcastTable(t);
    }
  }

  // ---------- 存档 ----------

  /** 取走要写进存档的（变了的人、变了的桌、下完的局），取走后清空 */
  takeDirty() {
    const d = this.dirty;
    if (!d.room && !d.players.size && !d.tables.size && !this.archive.length) return null;
    this.dirty = { room: false, players: new Set(), tables: new Set() };
    const archive = this.archive;
    this.archive = [];
    return {
      room: { paid: this.paid, pairs: [] as string[], ended: this.ended },
      players: [...d.players].map((id) => this.savePlayer(this.players.get(id)!)).filter(Boolean),
      tables: [...d.tables].map((no) => ({ no, data: this.saveTable(this.tables[no - 1]) })),
      archive,
    };
  }

  private savePlayer(p: Player): SavedPlayer {
    return { id: p.id, name: p.name, wins: p.wins, streak: p.streak, got: p.got, claimed: p.claimed, frac: p.frac };
  }

  /** 一桌存成 JSON：在下的那一局存洗牌、盐、走过的步，恢复时重下一遍 */
  saveTable(t: Table) {
    const g = t.game;
    const now = this.now();
    return {
      seats: t.seats,
      deck: t.deck,
      salt: t.salt,
      commit: t.commit,
      moves: g ? g.moves.map((mi) => [mi.move.from, mi.move.to]) : null,
      outcome: g?.outcome ?? null,
      /** 轮到的一方这一步已经用了多久 */
      elapsed: g && !g.outcome ? now - t.turnStart : 0,
      reservedBy: t.reservedBy,
      log: t.log,
      last: t.last,
      result: t.result,
      waiting: t.nextAt > 0,
      again: t.again,
      startedAt: t.startedAt,
      muted: t.muted,
      boxes: t.boxes,
      lastAdvice: [...t.lastAdvice],
      moveEvents: t.moveEvents,
      bounties: t.bounties?.toJSON() ?? null,
    };
  }

  /** 从存档恢复：人、桌、在下的局（重下一遍）。这一步的时间从现在接着走，停机的时间不算；推荐、抢座清空。
   *  旧存档里的配置（三选一的「和谁下」、棋钟）换成现在的，旧的 pairs、afk 不再用 */
  static restore(id: string, cfg: RoomConfig, saved: { paid: number; pairs?: string[]; ended: string | null; players: SavedPlayer[]; tables: { no: number; data: ReturnType<Room["saveTable"]> }[] }, engine: EnginePool, now: () => number = () => Date.now()): Room {
    const r = new Room(id, upgradeConfig(cfg as Parameters<typeof upgradeConfig>[0]), engine, now);
    r.paid = saved.paid;
    r.ended = saved.ended;
    const at = now();
    for (const sp of saved.players) {
      const { id, name, wins, streak, got, claimed, frac } = sp;
      r.players.set(sp.id, { id, name, wins, streak, got, claimed, frac, seat: null, watching: null, hiddenSince: at, offSince: at, rtt: 0, emotes: [] });
    }
    for (const { no, data: d } of saved.tables) {
      const t = r.tables[no - 1];
      if (!t) continue;
      t.seats = d.seats;
      t.deck = d.deck;
      t.salt = d.salt;
      t.commit = d.commit;
      t.reservedBy = d.reservedBy;
      t.log = d.log;
      t.last = d.last;
      t.result = d.result;
      t.startedAt = d.startedAt;
      t.muted = d.muted;
      t.boxes = d.boxes;
      t.lastAdvice = new Map(d.lastAdvice);
      t.moveEvents = d.moveEvents;
      t.bounties = d.bounties ? TableBounties.from(d.salt, d.bounties) : null;
      if (d.deck && d.moves) {
        const g = new Game(d.deck);
        for (const [from, to] of d.moves) g.play({ from, to });
        if (d.outcome && !g.outcome) g.outcome = d.outcome;
        t.game = g;
      }
      t.turnStart = at - d.elapsed;
      t.nextAt = d.waiting ? at + YIELD_MS : 0;
      // 下完了却没有结果（不该有）：当成空桌，免得网页把它当成在下
      if (t.game?.outcome && !t.result) t.game = null;
      // 下完的局：「再来一局」从现在重新等
      t.again = d.again ?? [false, false];
      t.leaveAt = t.game?.outcome ? at + r.cfg.moveMs : 0;
      for (const [side, s] of t.seats.entries()) {
        if (s?.kind !== "human") continue;
        const p = r.players.get(s.id);
        if (p) {
          p.seat = { table: no, side };
          p.watching = no;
        } else t.seats[side] = null;
      }
    }
    r.dirty = { room: false, players: new Set(), tables: new Set() };
    // 一局中途有座位空着：另一边还有人就接着等人坐下；没有人了（只剩电脑或都空着）这局结束
    for (const t of r.tables) {
      const g = t.game;
      if (g && !g.outcome && t.seats.some((s) => !s) && !t.seats.some((s) => s?.kind === "human")) {
        g.finish(null, "Aborted");
        r.finish(t);
        if (t.seats.every((s) => !s || s.kind === "bot")) t.seats = [null, null];
        r.dirty.tables.add(t.no);
        r.dirty.room = true;
      }
    }
    r.events = [];
    return r;
  }

  // ---------- 表情 ----------

  /** 表情和快捷消息：每 3 秒一条；同一条 10 秒内最多 3 次 */
  emote(pid: string, e: string) {
    const p = this.players.get(pid);
    if (!p || !EMOTE_IDS.has(e)) return;
    const now = this.now();
    p.emotes = p.emotes.filter((x) => now - x.at < 10_000);
    const last = p.emotes[p.emotes.length - 1];
    if (last && now - last.at < 3_000) return this.err(pid, `每 3 秒可发送一条，${Math.ceil((3_000 - (now - last.at)) / 1000)} 秒后可再发送`, "emote");
    if (p.emotes.filter((x) => x.e === e).length >= 3) return this.err(pid, "同一条 10 秒内最多发送 3 次", "emote");
    p.emotes.push({ at: now, e });
    this.send("all", { t: "emote", no: p.seat?.table ?? p.watching, who: pid, name: p.name, e });
  }

  // ---------- 时间 ----------

  /** 每隔一会儿调一次：电脑走棋、棋钟、等人、抢座、下一局、离开页面太久的盲盒 */
  tick() {
    const now = this.now();
    if (this.cfg.deadlineAt != null && now >= this.cfg.deadlineAt) this.end("红包已截止");
    // 离开页面超过 1 分钟：持有的盲盒作废
    for (const p of this.players.values()) {
      if (p.hiddenSince === null || now - p.hiddenSince < HIDDEN_VOID_MS || !p.watching) continue;
      this.dropBoxes(this.tables[p.watching - 1], (b) => b.owner === p.id, "离开页面超过 1 分钟，持有的盲盒已作废");
      // 连接全断了满 1 分钟、又没坐着：从这一桌边上移走，观战人数跟着减（连回来网页会再说一声在看哪一桌）
      if (p.offSince != null && now - p.offSince >= HIDDEN_VOID_MS && !p.seat) {
        const t = this.tables[p.watching - 1];
        p.watching = null;
        this.withdraw(t, p.id);
        this.broadcastTable(t);
      }
    }
    for (const t of this.tables) {
      for (const gr of [...t.grabs]) if (now >= gr.until || (gr.decideAt !== null && now >= gr.decideAt)) this.settleGrab(t, gr);
      const g = t.game;
      if (!g || g.outcome) {
        // 下完以后的说法变了（到了截止前不开新局、红包暂停）：再发一次，坐着的人才知道为什么没开下一局
        if (t.nextKey !== nextKeyOf(this.nextOf(t))) this.broadcastTable(t);
        if (t.grabs.length || !g?.outcome) continue;
        // 下完一局，停一会儿以后：桌边有能抢座的观战者就让座（不开新局时不让）
        if (t.nextAt > 0 && now >= t.nextAt) {
          t.nextAt = 0;
          const freed = this.closedWhy() ? [] : this.yieldSides(t);
          const yielders = new Set(t.seats.flatMap((s) => (s?.kind === "human" ? [s.id] : [])));
          for (const side of freed) {
            const p = this.players.get((t.seats[side] as { id: string }).id)!;
            t.seats[side] = null;
            p.seat = null;
            this.send(p.id, { t: "you", you: this.me(p) });
            this.send(p.id, { t: "event", no: t.no, kind: "yield", text: "本局结束，座位交给观战者。座位再次空出时可抢座" });
          }
          for (const side of freed) this.openGrab(t, side, yielders);
          if (freed.length) {
            if (!t.grabs.length) this.afterYield(t);
            this.broadcastTable(t);
            continue;
          }
          // 旧网页没有「再来一局」按钮：替它点，照旧接着下
          let old = false;
          for (const side of [RED, BLACK]) {
            const s = t.seats[side];
            if (s?.kind === "human" && !this.players.get(s.id)!.knowsAgain && !t.again[side]) t.again[side] = old = true;
          }
          if (old && !this.closedWhy()) {
            this.tryNext(t);
            continue;
          }
        }
        // 下完以后一直没点「再来一局」：离座，桌子空出来
        if (t.leaveAt > 0 && now >= t.leaveAt) {
          t.leaveAt = 0;
          const secs = Math.round(this.cfg.moveMs / 1000);
          for (const side of [RED, BLACK]) {
            const s = t.seats[side];
            if (s?.kind !== "human" || (t.again[side] && !this.closedWhy())) continue;
            const p = this.players.get(s.id)!;
            this.leaveSeat(t, p, "stand");
            this.send(p.id, { t: "event", no: t.no, kind: "left", text: `下完后 ${secs} 秒没有点「再来一局」，已离座` });
          }
          this.broadcastTable(t);
        }
        continue;
      }
      // 对局中空出座位：暂停，等人坐下（或者剩下的人叫电脑）
      if (this.vacantSide(t) !== null) continue;
      const side = g.pos.stm;
      const s = t.seats[side]!;
      if (s.kind === "bot") {
        if (!t.thinking && now - t.turnStart >= 600) this.botMove(t, s.tier);
        continue;
      }
      // 人超时：就是离开座位（和自己点离座一样）
      if (now - t.turnStart > this.cfg.moveMs) this.leaveSeat(t, this.players.get(s.id)!, "timeout");
    }
  }

  private async botMove(t: Table, tier: number) {
    const g = t.game!;
    t.thinking = true;
    const ply = g.moves.length;
    try {
      const th = await this.engine.think({ pos: g.pos.toLine(), tier, history: g.recentHistory(), avoid: g.losingMoves() });
      if (t.game !== g || g.outcome || g.moves.length !== ply) return;
      const m = th.move && g.legalMoves().find((x) => sameMove(x, th.move!));
      if (m) this.apply(t, m, false);
    } catch (e) {
      this.feed(`@${t.no}`, t.no, `${t.no} 号桌：电脑出错（${(e as Error).message}）`);
    } finally {
      t.thinking = false;
    }
  }
}


const KIND_NAMES = [["帅", "仕", "相", "马", "车", "炮", "兵"], ["将", "士", "象", "马", "车", "炮", "卒"]];
const SIDE_NAMES = ["红", "黑"];
/** 记录后面接的说明：吃暗子（红兵）、翻开为红兵 */
function describe(i: MoveInfo): string {
  const parts: string[] = [];
  if (i.captured) parts.push(i.captured[2] ? `吃暗子（${SIDE_NAMES[i.captured[0]]}${KIND_NAMES[i.captured[0]][i.captured[1]]}）` : `吃${SIDE_NAMES[i.captured[0]]}${KIND_NAMES[i.captured[0]][i.captured[1]]}`);
  if (i.revealed) parts.push(`翻开为${SIDE_NAMES[i.revealed[0]]}${KIND_NAMES[i.revealed[0]][i.revealed[1]]}`);
  return parts.length ? " " + parts.join("，") : "";
}

function sha256hex(s: string) {
  return new Bun.CryptoHasher("sha256").update(s).digest("hex");
}

export { isDark, kindOf };
