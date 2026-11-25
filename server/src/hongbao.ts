// 红包信息（开发包 AGENTS.md「红包信息」）：GET <站>/api/hongbao/<编号>。
// 参数开放后不变；status、paused 30 秒读一次。读不到先用上次的，从没读到过就拒绝这一次。
// 再把参数换成房间的配置（设计稿第 1 节「发红包的人能调什么」和参数表）。

import { CLOCKS, type Opponent, type RoomConfig } from "./room";

export interface HongbaoInfo {
  id: string;
  status: "active" | "ended" | "draft";
  paused?: boolean;
  sender?: string;
  judge?: { id: string; version: number } | null;
  params?: Record<string, unknown>;
  unit?: string;
  step?: string;
  units?: { pool: number; unclaimed: number | null };
  openedAt?: string;
  deadlineAt?: string | null;
  scope?: { levels: number[]; users: { username: string }[] } | null;
}

export class HongbaoInfos {
  private kept = new Map<string, { info: HongbaoInfo; at: number }>();
  private fetch: typeof fetch;
  private now: () => number;

  constructor(private site: string, opts: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** 30 秒内用上次读到的；读不到也用上次的；从没读到过是 null。没有这个红包是 "missing" */
  async get(id: string): Promise<HongbaoInfo | "missing" | null> {
    const kept = this.kept.get(id);
    if (kept && this.now() - kept.at < 30_000) return kept.info;
    try {
      const r = await this.fetch(`${this.site}/api/hongbao/${encodeURIComponent(id)}`);
      if (r.status === 404) return "missing";
      if (!r.ok) return kept?.info ?? null;
      const info = (await r.json()) as HongbaoInfo;
      this.kept.set(id, { info, at: this.now() });
      return info;
    } catch {
      return kept?.info ?? null;
    }
  }
}

/** 截止前多久起不开新局（按每局多快） */
export const CLOSE_BEFORE: Record<string, number> = { fast: 12 * 60_000, standard: 20 * 60_000, slow: 40 * 60_000 };

const int = (v: unknown, min: number, max: number, dflt: number) => (Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : dflt);

/** 参数换成房间配置；判定器的 check 已经挡过不合理的，这里只防读到奇怪的值 */
export function roomConfigOf(info: HongbaoInfo): RoomConfig {
  const p = info.params ?? {};
  const pool = info.units?.pool ?? 0;
  const clockKey = typeof p.clock === "string" && p.clock in CLOCKS ? p.clock : "fast";
  let opponent: Opponent = p.opponent === "bot" || p.opponent === "human" ? p.opponent : "human-first";
  const notes: string[] = [];
  // 只和真人下：领取范围要有指定的人，或者不包括 0–1 级（设计稿 3.10 第 2 条）；不满足就按先找真人进行
  if (opponent === "human") {
    const s = info.scope;
    const guarded = !!s && (s.users.length > 0 || !(s.levels.includes(0) || s.levels.includes(1)));
    if (!guarded) {
      opponent = "human-first";
      notes.push("领取范围包括 0–1 级，也没有指定的人，本红包改为先找真人：对面空着等 20 秒，没人入座由电脑对弈。");
    }
  }
  const deadline = info.deadlineAt ? Date.parse(info.deadlineAt) : null;
  return {
    tables: int(p.tables, 1, 8, 8),
    opponent,
    pay: { cap: int(p.cap, 1, pool, Math.floor(pool / 30)), wins: int(p.wins, 1, 10, 5), bonus: int(p.bonus, 0, 3, 1) },
    top: p.top === "2" ? 2 : 3,
    clock: CLOCKS[clockKey],
    pool,
    waitHuman: 20_000,
    advice: p.advice === "pve" || p.advice === "none" ? p.advice : "all",
    step: info.step ?? "0.01",
    unit: info.unit ?? "LDC",
    openedAt: info.openedAt ? Date.parse(info.openedAt) : 0,
    closeAt: deadline === null ? null : deadline - CLOSE_BEFORE[clockKey],
    sender: info.sender ?? null,
    notes,
  };
}
