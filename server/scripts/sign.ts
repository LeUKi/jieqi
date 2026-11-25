// 给 judge/tests.json 签测试用的凭证（用正式私钥、对测试里的开放时间签）。
// bun run scripts/sign.ts <openedAt 毫秒> <id> <累计> <胜数> <领取 0|1>
import { Signer } from "../src/voucher";
const [openedAt, id, cum, wins, claim] = process.argv.slice(2);
const s = await Signer.fromFile(new URL("../../secrets/k1.jwk", import.meta.url).pathname);
console.log(await s.sign({ openedAt: +openedAt, id, cumulative: +cum, wins: +wins, claim: claim === "1" }));
