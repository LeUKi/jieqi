// 红包信息（开发包 AGENTS.md「红包信息」）：GET <站>/api/hongbao/<编号>。
// 参数开放后不变；status、paused 30 秒读一次。读不到先用上次的，从没读到过就拒绝这一次。
// 再把参数换成房间的配置（设计稿第 1 节「发红包的人能调什么」和参数表）。

import { MOVE_LIMITS, type Opponent, type RoomConfig } from "./room";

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

/** 截止前多久起不开新局（按每步限时） */
export const CLOSE_BEFORE: Record<string, number> = { "20": 12 * 60_000, "30": 15 * 60_000, "60": 25 * 60_000 };

/** 和谁下：两个开关「有电脑对手」「只和电脑下」；旧版本判定器的三选一「和谁下」照旧认 */
export function opponentOf(p: Record<string, unknown>): Opponent {
  if (typeof p.bot === "boolean") return !p.bot ? "human" : p.botOnly === true ? "bot" : "either";
  return p.opponent === "bot" || p.opponent === "human" ? p.opponent : "either";
}

/** 每步限时的档：「每步限时」20、30、60 秒；旧版本的「每局多快」快棋按 30 秒，标准、慢棋按 60 秒 */
export function limitOf(p: Record<string, unknown>): string {
  if (typeof p.limit === "string" && p.limit in MOVE_LIMITS) return p.limit;
  return p.clock === "standard" || p.clock === "slow" ? "60" : "30";
}

const int = (v: unknown, min: number, max: number, dflt: number) => (Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : dflt);

/** 参数换成房间配置；判定器的 check 已经挡过不合理的，这里只防读到奇怪的值 */
export function roomConfigOf(info: HongbaoInfo): RoomConfig {
  const p = info.params ?? {};
  const pool = info.units?.pool ?? 0;
  const limit = limitOf(p);
  const deadline = info.deadlineAt ? Date.parse(info.deadlineAt) : null;
  return {
    tables: int(p.tables, 1, 8, 8),
    opponent: opponentOf(p),
    pay: { cap: int(p.cap, 1, pool, Math.floor(pool / 30)), wins: int(p.wins, 1, 10, 5), bonus: int(p.bonus, 0, 3, 1) },
    top: p.top === "2" ? 2 : 3,
    moveMs: MOVE_LIMITS[limit],
    pool,
    advice: p.advice === "pve" || p.advice === "none" ? p.advice : "all",
    step: info.step ?? "0.01",
    unit: info.unit ?? "LDC",
    openedAt: info.openedAt ? Date.parse(info.openedAt) : 0,
    closeAt: deadline === null ? null : deadline - CLOSE_BEFORE[limit],
    sender: info.sender ?? null,
    notes: [],
  };
}
