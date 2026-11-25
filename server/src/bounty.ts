// 悬赏（设计稿 3.13）：用模板拼出很多条，每条按难度定档；每局开局抽 3 条挂在桌上，
// 两边谁先做到归谁（这一边本局获胜后发放），电脑做到的那条作废；做到一条补一条。
// 抽法用这局公开的盐和第几次抽算（seed.ts），下完谁都能核对。和小样第 28 版的模板一样。

import { BOUNTIES, type MoveEvent, statsOf, TIER_PTS, TIER_W } from "./bounty-defs";
import { rnd } from "./seed";

export { BOUNTIES, type BountyDef, type MoveEvent, type SideStats, statsOf, TIER_PTS, TIER_W } from "./bounty-defs";

export interface OpenBounty {
  key: string;
  text: string;
  tier: number;
}
export interface DoneBounty extends OpenBounty {
  side: number;
  /** 电脑做到的：作废 */
  bot: boolean;
}

/** 一桌这一局的悬赏 */
export class TableBounties {
  open: (OpenBounty | null)[] = [];
  /** 两边做到、本局获胜后发放的 */
  won: [OpenBounty[], OpenBounty[]] = [[], []];
  used = new Set<string>();
  private draws = 0;

  constructor(private salt: string) {}

  /** 开局抽 3 条 */
  start(events: MoveEvent[]) {
    // 一条一条抽：抽到的马上算进「已经挂着的」，三条不会重
    this.open = [];
    for (let i = 0; i < 3; i++) this.open.push(this.draw(events));
  }

  /** 抽一条：先按机会定档，再在这一档里没抽过、还能做到的模板里抽 */
  private draw(events: MoveEvent[]): OpenBounty | null {
    const taken = new Set([...this.open.filter(Boolean).map((b) => b!.key), ...this.used]);
    const sr = statsOf(events, 0), sb = statsOf(events, 1);
    for (let attempt = 0; attempt < 40; attempt++) {
      const i = this.draws++;
      let r = rnd(this.salt, "bounty-tier", i) * 100;
      let tier = 1;
      while (tier < 4 && r >= TIER_W[tier]) {
        r -= TIER_W[tier];
        tier++;
      }
      const c = BOUNTIES.filter((b) => b.tier === tier && !taken.has(b.key) && !(b.count && b.count(sr) >= b.n! && b.count(sb) >= b.n!));
      if (!c.length) continue;
      const b = c[Math.floor(rnd(this.salt, "bounty-pick", i) * c.length)];
      return { key: b.key, text: b.text, tier: b.tier };
    }
    return null;
  }

  /** 走完一步：做到的记在那一边（电脑做到的作废），补上新的。events 已经包括这一步 */
  onMove(events: MoveEvent[], e: MoveEvent, bot: boolean): DoneBounty[] {
    const s = statsOf(events, e.side);
    const done: DoneBounty[] = [];
    this.open = this.open.map((o) => {
      if (!o) return o;
      const def = BOUNTIES.find((b) => b.key === o.key)!;
      if (!def.test(e, s)) return o;
      this.used.add(o.key);
      if (!bot) this.won[e.side].push(o);
      done.push({ ...o, side: e.side, bot });
      return null;
    });
    // 一条一条补，补上的马上算进「已经挂着的」，免得两条抽成同一个
    if (done.length) for (let i = 0; i < this.open.length; i++) if (!this.open[i]) this.open[i] = this.draw(events);
    return done;
  }

  /** 这一边做到的悬赏一共几份 */
  pts(side: number) {
    return this.won[side].reduce((a, b) => a + TIER_PTS[b.tier], 0);
  }

  /** 存档 */
  toJSON() {
    return { open: this.open, won: this.won, used: [...this.used], draws: this.draws };
  }
  static from(salt: string, j: ReturnType<TableBounties["toJSON"]>): TableBounties {
    const b = new TableBounties(salt);
    b.open = j.open;
    b.won = j.won;
    b.used = new Set(j.used);
    b.draws = j.draws;
    return b;
  }
}
