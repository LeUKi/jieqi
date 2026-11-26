// 红包信息：缓存 30 秒、读不到用上次的；参数换成房间配置
import { expect, test } from "bun:test";
import { HongbaoInfos, roomConfigOf } from "../src/hongbao";
import { info } from "./fake-site";

test("参数换成房间配置", () => {
  const c = roomConfigOf(info({ params: { bot: true, botOnly: true, tables: 3, wins: 4, cap: 400, bonus: 2, top: "2", limit: "60", advice: "pve" } }));
  expect(c.tables).toBe(3);
  expect(c.opponent).toBe("bot");
  expect(c.pay).toEqual({ cap: 400, wins: 4, bonus: 2 });
  expect(c.top).toBe(2);
  expect(c.moveMs).toBe(60_000);
  expect(c.advice).toBe("pve");
  expect(c.pool).toBe(10_000);
  expect(c.openedAt).toBe(Date.parse("2026-10-24T03:00:00.000Z"));
  expect(c.sender).toBe("10000");
  expect(c.closeAt).toBe(Date.parse(info().deadlineAt!) - 25 * 60_000);
  expect(c.notes).toEqual([]);
});

test("不填的用默认：每人最多是奖池的 1/30，8 桌、5 胜、有电脑、每步 30 秒", () => {
  const c = roomConfigOf(info({ params: {} }));
  expect(c.pay).toEqual({ cap: 333, wins: 5, bonus: 1 });
  expect(c.tables).toBe(8);
  expect(c.opponent).toBe("either");
  expect(c.moveMs).toBe(30_000);
  expect(c.top).toBe(3);
});

test("两个开关：没有电脑、有电脑、只和电脑下；领取范围不改参数", () => {
  expect(roomConfigOf(info({ params: { bot: false, botOnly: true } })).opponent).toBe("human");
  expect(roomConfigOf(info({ params: { bot: true, botOnly: false } })).opponent).toBe("either");
  expect(roomConfigOf(info({ params: { bot: true } })).opponent).toBe("either");
  expect(roomConfigOf(info({ params: { bot: true, botOnly: true } })).opponent).toBe("bot");
  expect(roomConfigOf(info({ params: { bot: false }, scope: { levels: [0, 1, 2, 3, 4], users: [] } })).opponent).toBe("human");
});

test("旧版本判定器的参数照旧认：和谁下三选一、每局多快", () => {
  const old = (params: Record<string, unknown>) => roomConfigOf(info({ params }));
  expect(old({ opponent: "human" }).opponent).toBe("human");
  expect(old({ opponent: "bot" }).opponent).toBe("bot");
  expect(old({ opponent: "human-first" }).opponent).toBe("either");
  expect(old({ clock: "fast" }).moveMs).toBe(30_000);
  expect(old({ clock: "standard" }).moveMs).toBe(60_000);
  expect(old({ clock: "slow" }).moveMs).toBe(60_000);
});

test("缓存 30 秒；读不到用上次的；从没读到是 null；没有是 missing", async () => {
  let t = 0;
  let calls = 0;
  let mode: "ok" | "down" | "404" = "ok";
  const fetchFake = (async () => {
    calls++;
    if (mode === "down") throw new Error("down");
    if (mode === "404") return new Response("{}", { status: 404 });
    return Response.json(info({ status: calls > 1 ? "ended" : "active" }));
  }) as unknown as typeof fetch;
  const infos = new HongbaoInfos("http://x", { fetch: fetchFake, now: () => t });
  expect((await infos.get("hb1")) as any).toMatchObject({ status: "active" });
  t = 10_000;
  expect((await infos.get("hb1")) as any).toMatchObject({ status: "active" });
  expect(calls).toBe(1);
  t = 31_000;
  expect((await infos.get("hb1")) as any).toMatchObject({ status: "ended" });
  mode = "down";
  t = 70_000;
  expect((await infos.get("hb1")) as any).toMatchObject({ status: "ended" });
  expect(await infos.get("other")).toBeNull();
  mode = "404";
  expect(await infos.get("gone")).toBe("missing");
});
