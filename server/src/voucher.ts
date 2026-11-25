// 凭证（设计稿第 1 节「怎么发」）：
//   jq2.<openedAt 毫秒>.<LINUX DO ID>.<累计最小单位>.<胜数>.<领取 0|1>.<钥匙>.<签名>
// 累计包括获胜的奖励和开中的盲盒，只升不降。每次获胜、每次盲盒开中，服务签一张新的，网页马上交；
// 领取、达到个人上限、赢满时签一张领取 = 1 的。签名 ES256（P-256），对前面几段签，base64url 86 个字。
// 私钥只放在服务的 secret 里（本机是 secrets/k1.jwk，不进仓库）；公钥写在 judge/judge.js。

export interface VoucherBody {
  openedAt: number;
  id: string | number;
  cumulative: number;
  wins: number;
  claim: boolean;
  kid: string;
}

export const VOUCHER = /^jq2\.(\d{1,15})\.(\d{1,15})\.(\d{1,15})\.(\d{1,2})\.([01])\.([a-z0-9]{1,8})\.([A-Za-z0-9_-]{86})$/;

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export class Signer {
  private key: Promise<CryptoKey>;
  constructor(private jwk: JsonWebKey & { kid?: string }, public kid = jwk.kid ?? "k1") {
    const { kid: _, ...k } = jwk;
    this.key = crypto.subtle.importKey("jwk", k, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  }
  static async fromFile(path: string): Promise<Signer> {
    return new Signer(JSON.parse(await Bun.file(path).text()));
  }
  async sign(v: Omit<VoucherBody, "kid">): Promise<string> {
    const body = `jq2.${v.openedAt}.${v.id}.${v.cumulative}.${v.wins}.${v.claim ? 1 : 0}.${this.kid}`;
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await this.key, new TextEncoder().encode(body)));
    return `${body}.${b64url(sig)}`;
  }
}

/** 网页拿到凭证以前先自己核对格式（判定器那边再验签） */
export function parseVoucher(text: string): VoucherBody | null {
  const m = VOUCHER.exec(text);
  if (!m) return null;
  return { openedAt: +m[1], id: m[2], cumulative: +m[3], wins: +m[4], claim: m[5] === "1", kid: m[6] };
}
