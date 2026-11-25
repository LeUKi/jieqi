// 端到端：网页连上来先拿 nonce，用红包站的令牌认人；挡来源、挡领取范围外的、挡用过的 nonce；
// 赢了推凭证（判定器能验）；现在领取推领取 = 1 的；发红包的人不拿奖励。
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startServer } from "../src/server";
import { parseVoucher, Signer } from "../src/voucher";
import { fakeSite, info } from "./fake-site";

const PAGE = "https://jieqi.example";
let site: Awaited<ReturnType<typeof fakeSite>>;
let srv: ReturnType<typeof startServer>;
let pub: JsonWebKey;
const port = 19790 + Math.floor(Math.random() * 1000);

beforeAll(async () => {
  site = await fakeSite({ page: PAGE });
  site.infos.set("hb1", info());
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const signer = new Signer({ ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid: "t1" });
  srv = startServer({ port, engines: 1, site: site.site, page: PAGE, judge: "jq", signer, dev: false, log: () => {} });
});
afterAll(() => {
  srv.stop();
  site.stop();
});

function client(origin = PAGE) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { Origin: origin } } as any);
  const inbox: any[] = [];
  const waiters: { pred: (m: any) => boolean; res: (m: any) => void }[] = [];
  let closed = false;
  ws.onclose = () => (closed = true);
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    inbox.push(m);
    for (let i = waiters.length - 1; i >= 0; i--)
      if (waiters[i].pred(m)) {
        waiters[i].res(m);
        waiters.splice(i, 1);
      }
  };
  const until = (pred: (m: any) => boolean, ms = 5_000) =>
    new Promise<any>((res, rej) => {
      const hit = [...inbox].reverse().find(pred);
      if (hit) return res(hit);
      waiters.push({ pred, res });
      setTimeout(() => rej(new Error("等不到消息")), ms);
    });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const opened = new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  return { ws, inbox, until, send, opened, closed: () => closed };
}

async function login(over: Record<string, unknown> = {}) {
  const c = client();
  await c.opened;
  const { nonce } = await c.until((m) => m.t === "nonce");
  c.send({ t: "auth", token: await site.token({ nonce, ...over }) });
  return { c, nonce };
}

async function verifies(voucher: string) {
  const key = await crypto.subtle.importKey("jwk", pub, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const sig = voucher.slice(voucher.lastIndexOf(".") + 1);
  const bytes = Uint8Array.from(atob(sig.replaceAll("-", "+").replaceAll("_", "/")), (ch) => ch.charCodeAt(0));
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes, new TextEncoder().encode(voucher.slice(0, -sig.length - 1)));
}

test("别的来源连不上", async () => {
  const c = client("https://evil.example");
  await expect(c.opened).rejects.toBeDefined();
});

test("令牌对、在范围里：进房间，用 sub 认人", async () => {
  const { c } = await login();
  const hello = await c.until((m) => m.t === "hello");
  expect(hello.you.id).toBe("20001");
  expect(hello.you.name).toBe("Alice");
  expect(hello.room.tables.length).toBe(2);
  c.ws.close();
});

test("不在领取范围：回 not_in_scope 并断开；指定的人能进", async () => {
  const { c } = await login({ sub: "20002", username: "carol", level: 1 });
  const d = await c.until((m) => m.t === "denied");
  expect(d.why).toBe("not_in_scope");
  await Bun.sleep(100);
  expect(c.closed()).toBe(true);
  const b = await login({ sub: "20003", username: "bob", level: 0 });
  expect((await b.c.until((m) => m.t === "hello")).you.id).toBe("20003");
  b.c.ws.close();
});

test("nonce 只能用一次，也不能拿别的连接的", async () => {
  const a = client();
  await a.opened;
  const { nonce } = await a.until((m) => m.t === "nonce");
  const token = await site.token({ nonce });
  const b = client();
  await b.opened;
  await b.until((m) => m.t === "nonce");
  b.send({ t: "auth", token });
  const d = await b.until((m) => m.t === "denied");
  expect(d.why).toBe("token");
  expect(d.nonce).toBeString();
  a.send({ t: "auth", token });
  await a.until((m) => m.t === "hello");
  a.send({ t: "nonce" });
  await a.until((m) => m.t === "nonce" && m.nonce !== nonce);
  a.ws.close();
  b.ws.close();
});

test("别的判定器、没有的红包：不进", async () => {
  site.infos.set("hb2", info({ id: "hb2", judge: { id: "other", version: 1 } }));
  const { c } = await login({ hongbao: "hb2" });
  expect((await c.until((m) => m.t === "denied")).why).toBe("missing");
  const g = await login({ hongbao: "nope" });
  expect((await g.c.until((m) => m.t === "denied")).why).toBe("missing");
  c.ws.close();
  g.c.ws.close();
});

test("赢了推凭证；没奖励不能领；领取推领取 = 1 的；重连补发最新的", async () => {
  const { c } = await login({ sub: "20010", username: "Dora" });
  await c.until((m) => m.t === "hello");
  c.send({ t: "claim" });
  expect((await c.until((m) => m.t === "error")).message).toBe("还没有获得奖励，无需领取");
  const room = srv.rooms.get("hb1")!;
  const p = room.players.get("20010")!;
  p.got = 22;
  p.wins = 1;
  room.owed.add("20010");
  const v1 = await c.until((m) => m.t === "voucher");
  expect(parseVoucher(v1.voucher)).toEqual({ openedAt: Date.parse(info().openedAt!), id: "20010", cumulative: 22, wins: 1, claim: false, kid: "t1" });
  expect(await verifies(v1.voucher)).toBe(true);
  c.send({ t: "claim" });
  const v2 = await c.until((m) => m.t === "voucher" && m.claim);
  expect(parseVoucher(v2.voucher)!.claim).toBe(true);
  expect((await c.until((m) => m.t === "you" && m.you.claimed)).you.role).toBe("claimed");
  c.ws.close();
  const again = await login({ sub: "20010", username: "Dora" });
  const v3 = await again.c.until((m) => m.t === "voucher");
  expect(parseVoucher(v3.voucher)).toMatchObject({ cumulative: 22, claim: true });
  again.c.ws.close();
});

test("发红包的人能进，不拿奖励", async () => {
  const { c } = await login({ sub: "10000", username: "Sender" });
  const hello = await c.until((m) => m.t === "hello");
  expect(hello.you.role).toBe("sender");
  expect(hello.you.full).toBe(true);
  c.ws.close();
});
