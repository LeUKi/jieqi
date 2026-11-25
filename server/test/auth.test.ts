// 认人：令牌的签名、iss、aud、过期、判定器、nonce；领取范围
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Auth, inScope, newNonce } from "../src/auth";
import { fakeSite } from "./fake-site";

const PAGE = "https://jieqi.example";
let site: Awaited<ReturnType<typeof fakeSite>>;
let auth: Auth;
beforeAll(async () => {
  site = await fakeSite({ page: PAGE });
  auth = new Auth({ site: site.site, page: PAGE, judge: "jq" });
});
afterAll(() => site.stop());

test("对的令牌：认出 sub 和用户名", async () => {
  const nonce = newNonce();
  const v = await auth.verify(await site.token({ nonce }), nonce);
  expect("claims" in v && v.claims.sub).toBe("20001");
  expect("claims" in v && v.claims.username).toBe("Alice");
});

test("每样不对都不认", async () => {
  const nonce = newNonce();
  const why = async (over: Record<string, unknown>, n: string | null = nonce) => {
    const v = await auth.verify(await site.token({ nonce, ...over }), n);
    return "why" in v ? v.why : "ok";
  };
  expect(await why({ aud: "https://other.example" })).toBe("aud");
  expect(await why({ iss: `${site.site}/judge` })).toBe("iss");
  expect(await why({ exp: Math.floor(Date.now() / 1000) - 60 })).toBe("过期");
  expect(await why({ exp: Math.floor(Date.now() / 1000) - 10 })).toBe("ok"); // 留 30 秒
  expect(await why({ judge: "other" })).toBe("判定器");
  expect(await why({ judge: undefined })).toBe("判定器");
  expect(await why({}, "another-nonce-123")).toBe("nonce");
  expect(await why({}, null)).toBe("nonce");
  expect(await why({ nonce: undefined })).toBe("nonce");
});

test("签名不对、钥匙不认识、改过内容都不认", async () => {
  const nonce = newNonce();
  const other = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const forged = await site.token({ nonce }, other.privateKey);
  expect(await auth.verify(forged, nonce)).toEqual({ why: "签名" });
  const unknown = await site.token({ nonce }, other.privateKey, "zz");
  expect(await auth.verify(unknown, nonce)).toEqual({ why: "钥匙" });
  const good = await site.token({ nonce });
  const [h, , s] = good.split(".");
  const body = btoa(JSON.stringify({ sub: "1", nonce })).replace(/=+$/, "");
  expect(await auth.verify(`${h}.${body}.${s}`, nonce)).toEqual({ why: "签名" });
  expect(await auth.verify("abc", nonce)).toEqual({ why: "格式" });
});

test("领取范围：等级或者指定的人（用户名不分大小写）", () => {
  const scope = { levels: [2, 3, 4], users: [{ username: "Bob" }] };
  expect(inScope(null, { level: 0, username: "x" })).toBe(true);
  expect(inScope(scope, { level: 2, username: "x" })).toBe(true);
  expect(inScope(scope, { level: 1, username: "x" })).toBe(false);
  expect(inScope(scope, { level: 0, username: "bob" })).toBe(true);
  expect(inScope({ levels: [], users: [] }, { level: 4, username: "x" })).toBe(false);
});
