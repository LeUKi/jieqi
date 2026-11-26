// 测试用的“红包站”：签网页的令牌（ES256 JWT），答公钥（JWKS）和红包信息。
import type { HongbaoInfo } from "../src/hongbao";

const b64url = (b: Uint8Array | string) =>
  btoa(typeof b === "string" ? unescape(encodeURIComponent(b)) : String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export async function fakeSite(opts: { page: string; judge?: string }) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const infos = new Map<string, HongbaoInfo>();
  let reads = 0;
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/page-identity/keys") return Response.json({ keys: [{ ...pub, kid: "s1", use: "sig", alg: "ES256" }] });
      const m = /^\/api\/hongbao\/(.+)$/.exec(url.pathname);
      if (m) {
        reads++;
        const info = infos.get(decodeURIComponent(m[1]));
        return info ? Response.json(info) : new Response("{}", { status: 404 });
      }
      return new Response("", { status: 404 });
    },
  });
  const site = `http://127.0.0.1:${server.port}`;
  const now = () => Math.floor(Date.now() / 1000);
  return {
    site,
    infos,
    reads: () => reads,
    stop: () => server.stop(true),
    /** 签一张网页的令牌；over 里的字段覆盖默认的 */
    async token(over: Record<string, unknown> = {}, signKey: CryptoKey = pair.privateKey, kid = "s1") {
      const header = b64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid }));
      const claims = { iss: site, aud: opts.page, sub: "20001", username: "Alice", name: "爱丽丝", level: 2, hongbao: "hb1", sender: "10000", judge: opts.judge ?? "jq", judgeVersion: 1, iat: now(), exp: now() + 600, jti: "j1", ...over };
      const body = b64url(JSON.stringify(claims));
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signKey, new TextEncoder().encode(`${header}.${body}`)));
      return `${header}.${body}.${b64url(sig)}`;
    },
  };
}

export function info(over: Partial<HongbaoInfo> = {}): HongbaoInfo {
  return {
    id: "hb1",
    status: "active",
    paused: false,
    sender: "10000",
    judge: { id: "jq", version: 1 },
    params: { bot: true, botOnly: true, tables: 2, wins: 5, bonus: 1, top: "3", limit: "30", advice: "all" },
    unit: "LDC",
    step: "0.01",
    units: { pool: 10_000, unclaimed: 10_000 },
    openedAt: "2026-10-24T03:00:00.000Z",
    deadlineAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
    scope: { levels: [2, 3, 4], users: [{ username: "Bob" }] },
    ...over,
  };
}
