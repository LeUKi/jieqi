// 混乱揭棋：游戏在作者的服务上跑（大厅、棋桌、电脑、记账），判定器只验服务签的凭证。
// 做法见开发包 AGENTS.md「中大型游戏：游戏放在自己的服务上」；规则和数见 hb 仓库 docs/jieqi-design.md 第 1 节。
//
// 凭证：jq2.<开放时间毫秒>.<LINUX DO ID>.<累计最小单位>.<胜数>.<领取 0|1>.<钥匙>.<签名>
// - 累计包括获胜的奖励和开中的盲盒，只升不降；每次获胜、每次盲盒开中，网页交一张新的，这里加上差额。
// - 领取 = 1：现在结算（点了「现在领取」、达到个人上限、赢满了）。
// - 签名 ES256（P-256），对前面几段签；公钥按钥匙编号查。

/** @typedef {import("./judge").Submission} Submission */

export const meta = {
  name: "混乱揭棋",
  description: "大厅里 1–8 张棋桌，和电脑或真人下混乱揭棋，赢一局拿一份；观战提建议得盲盒",
  page: "https://jieqi.lafi.sh/",
  points: true,
};

export const params = [
  { key: "bot", label: "有电脑对手", hint: "坐下的人可以选马上和电脑下", type: "switch", default: true },
  { key: "botOnly", label: "只和电脑下", hint: "不等真人，坐下就和电脑下", type: "switch", default: false, when: { param: "bot", is: true } },
  { key: "tables", label: "几张棋桌", hint: "最多 8 张", type: "integer", min: 1, max: 8, default: 8 },
  { key: "wins", label: "每人最多赢几次有奖", hint: "第 1 胜拿得最少，越往后越多", type: "integer", min: 1, max: 10, default: 5 },
  { key: "cap", label: "每人最多拿", hint: "不填就是奖池的 1/30；底价、加成、盲盒加在一起算", type: "money", min: 1, required: false },
  { key: "bonus", label: "加成系数", hint: "连胜、吃车马炮、悬赏的加成；0 就是没有加成", type: "integer", min: 0, max: 3, default: 1 },
  {
    key: "level",
    label: "电脑难度",
    type: "choice",
    default: "2",
    when: { param: "bot", is: true },
    options: [
      { value: "1", label: "1 级", hint: "随手走也常能赢" },
      { value: "2", label: "2 级", hint: "要想一想" },
      { value: "3", label: "3 级", hint: "下过棋的人也要认真下" },
    ],
  },
  {
    key: "limit",
    label: "每步限时",
    hint: "超时就离开座位，桌边的人可以接着下",
    type: "choice",
    default: "30",
    options: [
      { value: "20", label: "20 秒" },
      { value: "30", label: "30 秒" },
      { value: "60", label: "60 秒" },
    ],
  },
];

export const hongbao = {
  title: "混乱揭棋",
  total: { default: 10000 },
  prompt: "在大厅里下棋，赢了网页会自动替你提交",
  deadline: { value: 3, unit: "hours" },
  pageAutoOpen: true,
  note: "[进入混乱揭棋大厅](#附带网页)\n混乱揭棋：除将、帅外的 30 个棋子红黑混合，背面朝上随机摆放。暗子由所在半边的一方走，第一步按所在位置的棋子走法，走后翻开；翻开为哪方的棋子，就归哪方。双方都可以吃任何暗子，吃掉时翻开，是自己的棋子也照样拿掉。吃掉对方的将（帅）即获胜。\n每局获胜可得一次奖励，金额在开局前确定，逐次增加；另有连胜、吃子、悬赏加成。观战时提的建议被采用，可得盲盒。\n截止时未发放的部分退回发红包的人。",
};

/** 每人最多（最小单位） */
const capOf = (params, total) => params.cap ?? Math.floor(total / 30);
const baseFor = (cap, wins, n) => Math.floor((cap * n) / ((wins * (wins + 1)) / 2));
const addCap = (cap, bonus) => Math.floor(20 * (cap / 100) * bonus);

export function check(params, hb) {
  const out = [];
  const cap = capOf(params, hb.total);
  if (baseFor(cap, params.wins, 1) < 1) out.push({ key: "cap", message: "第 1 胜的底价不到 1 个最小单位，请调高每人最多拿或调低获胜次数" });
  if (cap * 2 > hb.total) out.push({ key: "cap", message: "每人最多拿不能超过奖池的一半" });
  const oneGame = Math.ceil((baseFor(cap, params.wins, 1) + addCap(cap, params.bonus)) * 1.3);
  if (oneGame > hb.total) out.push({ key: "cap", message: "奖池不够预留一局，请调高奖池或调低每人最多拿" });
  return out;
}

/** 按最小单位写金额（explain、check 拿不到 tools） */
const money = (hb, v) => {
  const step = hb.step ?? "0.01";
  const d = step.includes(".") ? step.split(".")[1].length : 0;
  return `${(v * Number(step)).toFixed(d)} ${hb.unit ?? "LDC"}`;
};

/** 截止前多少分钟起不开新局（和服务的 hongbao.ts 一样） */
const CLOSE_MIN = { "20": 12, "30": 15, "60": 25 };

export function explain(params, hb) {
  const cap = capOf(params, hb.total);
  const fmt = (v) => money(hb, v);
  const first = baseFor(cap, params.wins, 1), last = baseFor(cap, params.wins, params.wins);
  const per = ({ "20": 64, "30": 56, "60": 44 }[params.limit] ?? 56) * params.tables / 8;
  const lv = `电脑 ${params.level ?? "2"} 级`;
  const who = params.bot === false ? "只和真人下" : params.botOnly ? `只和电脑下，${lv}` : `坐下的人可以选等真人或和电脑下，${lv}`;
  const close = `截止前 ${CLOSE_MIN[params.limit] ?? 15} 分钟起不开新局`;
  const summary = [
    `每人最多拿 ${fmt(cap)}。第 1 胜 ${fmt(first)}，逐次增加，第 ${params.wins} 胜 ${fmt(last)}`,
    params.bonus ? `另有连胜、吃子、悬赏加成，每局最多 ${fmt(addCap(cap, params.bonus))}；${close}` : `奖池发完即结束；${close}`,
    `${params.tables} 张棋桌，一小时最多约 ${Math.round(per)} 局。${who}`,
  ];
  const hints = {}, warnings = {};
  if (params.cap == null) hints.cap = `不填就是 ${fmt(cap)}（奖池的 1/30），底价、加成、盲盒加在一起算`;
  const people = cap > 0 ? Math.floor(hb.total / cap) : 0;
  if (people > 0 && people < 10) warnings.cap = `大约 ${people} 人赢满就能把奖池领完`;
  if (params.bot === false) warnings.bot = "人少时要等对手；没下过象棋的人很难赢";
  else if (params.level === "1") warnings.level = "1 级电脑随手走也常能赢，奖池会发得很快";
  return { summary, hints, warnings };
}

// 正式公钥。换钥匙要发新版本，旧钥匙留到用它开放的红包都结束
const PUBLIC_KEYS = {
  k1: { kty: "EC", crv: "P-256", x: "ZLgdnDrKu1n__KC0qmTg0n44mCz3LSob42wvhfYm1B4", y: "B724nKFCBopzlPbJlNZr0as2HRkvrjdSi7bv9KkRsv4" },
};
const VOUCHER = /^jq2\.(\d{1,15})\.(\d{1,15})\.(\d{1,15})\.(\d{1,2})\.([01])\.([a-z0-9]{1,8})\.([A-Za-z0-9_-]{86})$/;
const bytes = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/**
 * @param {Submission} submission
 * @param {import("./judge").Tools} tools
 * @returns {Promise<import("./judge").Verdict>}
 */
export async function judge(submission, tools) {
  const { input, user, hongbao: hb, player, params } = submission;
  const fmt = (v) => `${tools.money.format(v)} ${hb.unit ?? "LDC"}`;
  const parts = VOUCHER.exec(input);
  if (!parts) return { message: "请在混乱揭棋大厅里对局，获胜后网页会自动提交" };
  const [, openedAt, id, cumText, winsText, claimText, kid, signature] = parts;
  if (!Object.hasOwn(PUBLIC_KEYS, kid)) return { message: "这张凭证的钥匙已经停用，请回到大厅重新提交" };
  if (Number(openedAt) !== hb.openedAt) return { message: "这张凭证不是这个红包的" };
  if (Number(id) !== user.id) return { message: "这张凭证不是你的" };
  const key = await crypto.subtle.importKey("jwk", PUBLIC_KEYS[kid], { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(input.slice(0, -signature.length - 1));
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes(signature), signed);
  if (!valid) return { message: "凭证核对不上，请回到大厅重新提交" };

  const cumulative = Number(cumText), wins = Number(winsText), claim = claimText === "1";
  const cap = capOf(params, hb.total);
  if (cumulative > cap) return { message: "凭证上的金额超过了每人上限，未记入" };
  if (wins > params.wins) return { message: "凭证上的获胜次数超过了上限，未记入" };
  const paid = player.state?.paid ?? 0;
  const add = Math.max(0, cumulative - paid);
  const before = player.state?.wins ?? 0;
  const state = { paid: Math.max(paid, cumulative), wins: Math.max(before, wins) };
  const view = { summary: `已获胜 ${state.wins} 次，已获得 ${fmt(state.paid)}`, data: state };
  // 红包页的「红包状态」：几人赢过棋、几人已经赢满（只在这两个数变了时写）
  const board = { won: submission.state?.won ?? 0, full: submission.state?.full ?? 0 };
  if (before === 0 && state.wins > 0) board.won++;
  if (before < params.wins && state.wins >= params.wins) board.full++;
  const shared = board.won !== (submission.state?.won ?? 0) || board.full !== (submission.state?.full ?? 0)
    ? { state: board, view: { summary: `${board.won} 人赢过棋${board.full ? `，${board.full} 人已赢满 ${params.wins} 局` : ""}`, data: { v: 1, ...board } } }
    : {};
  if (claim) {
    const total = player.pending + Math.min(add, hb.unclaimed);
    const verdict = { add, settle: true, player: { state, view }, ...shared, message: `领取 ${fmt(total)}` };
    return total > 0 ? { ...verdict, announce: `领取了 ${fmt(total)}` } : verdict;
  }
  if (add === 0) return { player: { state, view }, ...shared, message: `已经记上了，累计 ${fmt(state.paid)}` };
  const got = Math.min(add, hb.unclaimed);
  return { add, player: { state, view }, ...shared, message: got < add ? `记上 ${fmt(got)}（奖池只剩这么多），累计 ${fmt(paid + got)}` : `记上 ${fmt(add)}，累计 ${fmt(state.paid)}` };
}
