// 本机联调：服务接开发包的模拟器（npm run page -- --port 8770：红包页 http://127.0.0.1:8770，网页 http://localhost:8771）。
// 判定器里是正式公钥，所以这里用正式私钥（secrets/k1.jwk，不进仓库）。
// 服务在 8792；另开 8793 端口给联调用：POST /win?id=<LINUX DO ID> 让这个人「赢一局」（按下一胜的底价记上），
// POST /finish?table=n&winner=0|1 让这一桌马上分出胜负（走正式的结算：获胜金额、开盲盒、凭证），
// 不用真下赢电脑也能走通「记上 → 领取」。这个口子只在这个脚本里，正式的 server.ts 没有。
import { quote } from "../src/pricing";
import { startServer } from "../src/server";
import { Store } from "../src/store";
import { Signer } from "../src/voucher";

await Bun.write(new URL("../../data/.keep", import.meta.url).pathname, "");
await (await import("./build-web")).buildWeb();
const signer = await Signer.fromFile(new URL("../../secrets/k1.jwk", import.meta.url).pathname);
const s = startServer({
  port: Number(process.env.PORT ?? 8792),
  engines: 1,
  site: process.env.SITE ?? "http://127.0.0.1:8770",
  page: process.env.PAGE ?? "http://localhost:8771",
  judge: process.env.JUDGE_ID ?? "test",
  signer,
  dev: false,
  // 联调的存档单独一个文件，删掉就从头来
  store: new Store(process.env.DB ?? new URL("../../data/jieqi-dev.sqlite", import.meta.url).pathname),
  // 模拟器的开放、截止时间是假的（2026-10-24），这里用真时间会以为早就截止了
  adjust: (cfg) => ({ ...cfg, closeAt: null, deadlineAt: null }),
});
Bun.serve({
  port: Number(process.env.WIN_PORT ?? 8793),
  fetch(req) {
    const url = new URL(req.url);
    // POST /finish?table=n&winner=0|1：让这一桌马上分出胜负（另一方认输），测获胜、开盲盒、记上
    if (req.method === "POST" && url.pathname === "/finish") {
      const no = Number(url.searchParams.get("table")), winner = Number(url.searchParams.get("winner") ?? 0);
      for (const room of s.rooms.values()) {
        const t = room.tables[no - 1];
        if (!t?.game || t.game.outcome) continue;
        t.game.finish(winner ^ 1, "Resign");
        (room as any).finish(t);
        (room as any).broadcastTable(t);
        return Response.json({ room: room.id, result: t.result });
      }
      return new Response("这一桌没有在下", { status: 404 });
    }
    if (req.method !== "POST" || url.pathname !== "/win") return new Response("POST /win?id= 或 POST /finish?table=&winner=", { status: 404 });
    const id = url.searchParams.get("id") ?? "";
    for (const room of s.rooms.values()) {
      const p = room.players.get(id);
      if (!p) continue;
      const q = quote(room.cfg.pay, p, 0, 0);
      if (q.full || p.claimed) return new Response("已拿满或已领取", { status: 409 });
      p.got += q.total;
      p.wins += 1;
      room.paid += q.total;
      if (quote(room.cfg.pay, p, 0, 0).full) p.claimed = true;
      room.owed.add(id);
      // 标记要存档（正式流程里获胜时房间自己标）
      room.dirty.players.add(id);
      room.dirty.room = true;
      return Response.json({ room: room.id, got: p.got, wins: p.wins, claimed: p.claimed });
    }
    return new Response("这个人不在任何房间", { status: 404 });
  },
});
console.log("联调服务：ws://127.0.0.1:8792/ws；POST http://127.0.0.1:8793/win?id=");
