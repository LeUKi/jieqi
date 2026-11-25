// 签名钥匙和对应的判定器（部署用）：
// - 钥匙：私钥只放在服务器的一个文件里（KEY_FILE）。没有就生成一把（P-256，编号 KEY_ID，默认 s1），
//   之后一直用它；谁都不用经手私钥。
// - 判定器：拿 judge/judge.js 和 tests.json，把公钥换成这把钥匙的、meta.page 换成这份服务的网页地址，
//   测试里的凭证用这把钥匙重签（改过金额那条照样签不对、不认识的钥匙那条照样不认识），写到网页的 judge/ 下，
//   发布判定器时从 https://<网页>/judge/judge.js、tests.json 取。判定器的代码本来就公开，凭证绑的是测试里的开放时间。

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Signer, VOUCHER } from "./voucher";

type Jwk = JsonWebKey & { kid?: string };

export async function loadOrCreateKey(file: string, kid = "s1", log = (s: string) => console.log(s)): Promise<Jwk> {
  const f = Bun.file(file);
  if (await f.exists()) return JSON.parse(await f.text());
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk: Jwk = { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid };
  mkdirSync(dirname(file), { recursive: true });
  await Bun.write(file, JSON.stringify(jwk));
  await Bun.$`chmod 600 ${file}`.quiet().nothrow();
  log(`生成了签名钥匙 ${kid}，私钥只在 ${file}`);
  return jwk;
}

const publicOf = (jwk: Jwk) => ({ kty: "EC", crv: "P-256", x: jwk.x!, y: jwk.y! });
const unb64 = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/** judge.js 里原来的公钥（PUBLIC_KEYS 那一段） */
function oldKeys(src: string): Record<string, JsonWebKey> {
  const m = /const PUBLIC_KEYS = (\{[\s\S]*?\n\});/.exec(src);
  if (!m) throw new Error("judge.js 里找不到 PUBLIC_KEYS");
  return Function(`return (${m[1]})`)();
}

async function validUnder(voucher: string, keys: Record<string, JsonWebKey>) {
  const m = VOUCHER.exec(voucher);
  if (!m || !keys[m[6]]) return false;
  const key = await crypto.subtle.importKey("jwk", keys[m[6]], { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, unb64(m[7]), new TextEncoder().encode(voucher.slice(0, -m[7].length - 1)));
}

/** 写出这份服务对应的判定器：公钥、网页地址换掉，测试凭证重签 */
export async function writeJudgeBundle(opts: { judgeDir: string; outDir: string; jwk: Jwk; page: string }) {
  const src = await Bun.file(`${opts.judgeDir}/judge.js`).text();
  const tests = JSON.parse(await Bun.file(`${opts.judgeDir}/tests.json`).text());
  const old = oldKeys(src);
  const kid = opts.jwk.kid ?? "s1";
  const signer = new Signer(opts.jwk, kid);
  const pub = publicOf(opts.jwk);
  const page = opts.page.endsWith("/") ? opts.page : opts.page + "/";
  let out = src.replace(/const PUBLIC_KEYS = \{[\s\S]*?\n\};/, `const PUBLIC_KEYS = {\n  ${kid}: ${JSON.stringify(pub).replaceAll('":', '": ').replaceAll(',"', ', "')},\n};`);
  out = out.replace(/page: "https?:\/\/[^"]+"/, `page: "${page}"`);
  // 原来的钥匙签的凭证换成新钥匙签；原来就签不对的（改过金额），换成新钥匙签别的内容，照样签不对
  const resign = async (input: string): Promise<string> => {
    const m = VOUCHER.exec(input);
    if (!m || !old[m[6]]) return input;
    const body = { openedAt: +m[1], id: m[2], cumulative: +m[3], wins: +m[4], claim: m[5] === "1" };
    if (await validUnder(input, old)) return signer.sign(body);
    const wrong = await signer.sign({ ...body, cumulative: body.cumulative + 1 });
    return wrong.replace(`.${body.cumulative + 1}.`, `.${body.cumulative}.`);
  };
  for (const t of tests.tests) {
    if (typeof t.input === "string") t.input = await resign(t.input);
    for (const s of t.steps ?? []) if (typeof s.input === "string") s.input = await resign(s.input);
  }
  mkdirSync(opts.outDir, { recursive: true });
  await Bun.write(`${opts.outDir}/judge.js`, out);
  await Bun.write(`${opts.outDir}/tests.json`, JSON.stringify(tests, null, 2) + "\n");
  return { kid, pub };
}
