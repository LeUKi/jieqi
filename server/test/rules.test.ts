// TypeScript 版规则和 Rust 版逐步对照：Rust 随机下的几百局（test/games.jsonl，由
// `cargo run --release --bin dumpgames -- 300` 生成），每一步比合规走法、公开局面、翻开和吃掉的子、
// 将军，最后比结局。
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { Game, Pos } from "../src/rules";

const file = new URL("./games.jsonl", import.meta.url).pathname;

test("开局 44 步", () => {
  const g = new Game(Game.shuffle());
  expect(g.legalMoves().length).toBe(44);
  expect(g.pos.darkCount()).toBe(30);
});

test.skipIf(!existsSync(file))("和 Rust 版逐步一致", () => {
  const lines = readFileSync(file, "utf8").trim().split("\n");
  let plies = 0;
  for (const line of lines) {
    const rec = JSON.parse(line);
    const g = new Game(rec.deck);
    for (const p of rec.plies) {
      expect(g.pos.toLine()).toBe(p.pos);
      const legal = g
        .legalMoves()
        .map((m) => [m.from, m.to])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      expect(legal).toEqual(p.legal);
      const info = g.play({ from: p.move[0], to: p.move[1] });
      expect(info.revealed).toEqual(p.revealed);
      expect(info.captured).toEqual(p.captured);
      expect(info.check).toBe(p.check);
      plies++;
    }
    expect(g.outcome).toEqual(rec.outcome);
  }
  expect(plies).toBeGreaterThan(10000);
});

test("一行字来回", () => {
  const g = new Game(Game.shuffle());
  for (let i = 0; i < 20 && !g.outcome; i++) {
    const l = g.legalMoves();
    g.play(l[Math.floor(Math.random() * l.length)]);
  }
  const line = g.pos.toLine();
  expect(Pos.fromLine(line)!.toLine()).toBe(line);
});
