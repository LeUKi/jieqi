// 红包信息：缓存 30 秒、读不到用上次的；参数换成房间配置
import { expect, test } from "bun:test";
import { HongbaoInfos, roomConfigOf } from "../src/hongbao";
import { CLOCKS } from "../src/room";
import { info } from "./fake-site";

test("参数换成房间配置", () => {
  const c = roomConfigOf(info({ params: { opponent: "bot", tables: 3, wins: 4, cap: 400, bonus: 2, top: "2", clock: "standard", advice: "pve" } }));
  expect(c.tables).toBe(3);
  expect(c.opponent).toBe("bot");
  expect(c.pay).toEqual({ cap: 400, wins: 4, bonus: 2 });
  expect(c.top).toBe(2);
  expect(c.clock).toBe(CLOCKS.standard);
  expect(c.advice).toBe("pve");
  expect(c.pool).toBe(10_000);
  expect(c.openedAt).toBe(Date.parse("2026-10-24T03:00:00.000Z"));
  expect(c.sender).toBe("10000");
  expect(c.closeAt).toBe(Date.parse(info().deadlineAt!) - 20 * 60_000);
});

test("不填的用默认：每人最多是奖池的 1/30，8 桌、5 胜、快棋", () => {
  const c = roomConfigOf(info({ params: {} }));
  expect(c.pay).toEqual({ cap: 333, wins: 5, bonus: 1 });
  expect(c.tables).toBe(8);
  expect(c.opponent).toBe("human-first");
  expect(c.clock).toBe(CLOCKS.fast);
  expect(c.top).toBe(3);
});

test("只和真人下：领取范围没挡住小号就改成先找真人，并写说明", () => {
  const open = roomConfigOf(info({ params: { opponent: "human" }, scope: { levels: [0, 1, 2, 3, 4], users: [] } }));
  expect(open.opponent).toBe("human-first");
  expect(open.notes!.length).toBe(1);
  const none = roomConfigOf(info({ params: { opponent: "human" }, scope: null }));
  expect(none.opponent).toBe("human-first");
  const named = roomConfigOf(info({ params: { opponent: "human" }, scope: { levels: [0, 1], users: [{ username: "Bob" }] } }));
  expect(named.opponent).toBe("human");
  const l2 = roomConfigOf(info({ params: { opponent: "human" }, scope: { levels: [2, 3, 4], users: [] } }));
  expect(l2.opponent).toBe("human");
  expect(l2.notes).toEqual([]);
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
