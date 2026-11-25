// 存档：SQLite（bun:sqlite，WAL）。一个红包一行 rooms，每人一行 players，每桌一行 tables，下完的局一行 games。
// 服务每次发消息前先把变了的写进去（flush 里，同步写），再签凭证：凭证上的累计一定已经存下了，
// 重启以后不会比交给判定器的少。
// 恢复：启动时把没结束的红包都读回来（在下的局要接着走钟、电脑要接着下）；结束了的有人来时再读。

import { Database } from "bun:sqlite";
import type { EnginePool } from "./engine";
import { type ArchivedGame, Room, type RoomConfig, type SavedPlayer } from "./room";

export class Store {
  db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        cfg TEXT NOT NULL,
        paid INTEGER NOT NULL DEFAULT 0,
        pairs TEXT NOT NULL DEFAULT '[]',
        ended TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS players (
        room TEXT NOT NULL REFERENCES rooms(id),
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (room, id)
      );
      CREATE TABLE IF NOT EXISTS tables (
        room TEXT NOT NULL REFERENCES rooms(id),
        no INTEGER NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (room, no)
      );
      CREATE TABLE IF NOT EXISTS games (
        room TEXT NOT NULL REFERENCES rooms(id),
        no INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS games_room ON games (room, ended_at);
    `);
  }

  /** 新房间先登记配置（配置开放后不变） */
  create(room: Room) {
    const now = Date.now();
    this.db.query("INSERT OR IGNORE INTO rooms (id, cfg, created_at, updated_at) VALUES (?, ?, ?, ?)").run(room.id, JSON.stringify(room.cfg), now, now);
  }

  /** 写进变了的；没变什么就不写 */
  save(room: Room) {
    const d = room.takeDirty();
    if (!d) return;
    const now = Date.now();
    this.db.transaction(() => {
      this.db.query("UPDATE rooms SET paid = ?, pairs = ?, ended = ?, updated_at = ? WHERE id = ?").run(d.room.paid, JSON.stringify(d.room.pairs), d.room.ended, now, room.id);
      const p = this.db.query("INSERT INTO players (room, id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (room, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at");
      for (const sp of d.players) p.run(room.id, sp.id, JSON.stringify(sp), now);
      const t = this.db.query("INSERT INTO tables (room, no, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (room, no) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at");
      for (const x of d.tables) t.run(room.id, x.no, JSON.stringify(x.data), now);
      const g = this.db.query("INSERT INTO games (room, no, started_at, ended_at, data) VALUES (?, ?, ?, ?, ?)");
      for (const a of d.archive) g.run(room.id, a.no, a.startedAt, a.endedAt, JSON.stringify(a));
    })();
  }

  /** 读回一个房间；没有是 null */
  load(id: string, engine: EnginePool, now?: () => number): Room | null {
    const row = this.db.query("SELECT cfg, paid, pairs, ended FROM rooms WHERE id = ?").get(id) as { cfg: string; paid: number; pairs: string; ended: string | null } | null;
    if (!row) return null;
    const players = (this.db.query("SELECT data FROM players WHERE room = ?").all(id) as { data: string }[]).map((r) => JSON.parse(r.data) as SavedPlayer);
    const tables = (this.db.query("SELECT no, data FROM tables WHERE room = ?").all(id) as { no: number; data: string }[]).map((r) => ({ no: r.no, data: JSON.parse(r.data) }));
    return Room.restore(id, JSON.parse(row.cfg) as RoomConfig, { paid: row.paid, pairs: JSON.parse(row.pairs), ended: row.ended, players, tables }, engine, now);
  }

  /** 没结束的红包（启动时恢复） */
  openRooms(): string[] {
    return (this.db.query("SELECT id FROM rooms WHERE ended IS NULL").all() as { id: string }[]).map((r) => r.id);
  }

  /** 一个红包下完的局（公开核对用） */
  games(id: string): ArchivedGame[] {
    return (this.db.query("SELECT data FROM games WHERE room = ? ORDER BY ended_at").all(id) as { data: string }[]).map((r) => JSON.parse(r.data));
  }

  close() {
    this.db.close();
  }
}
