// 全乱揭棋：游戏在作者的服务上跑（大厅、棋桌、电脑、记账），判定器只验服务签的凭证。
// 做法见开发包 AGENTS.md「中大型游戏：游戏放在自己的服务上」；规则和数见 hb 仓库 docs/jieqi-design.md 第 1 节。
//
// 凭证：jq2.<开放时间毫秒>.<LINUX DO ID>.<累计最小单位>.<胜数>.<领取 0|1>.<钥匙>.<签名>
// - 累计包括获胜的奖励和开中的盲盒，只升不降；每次获胜、每次盲盒开中，网页交一张新的，这里加上差额。
// - 领取 = 1：现在结算（点了「现在领取」、达到个人上限、赢满了）。
// - 签名 ES256（P-256），对前面几段签；公钥按钥匙编号查。

/** @typedef {import("./judge").Submission} Submission */

export const meta = {
  name: "全乱揭棋",
  description: "大厅里 1–8 张棋桌，和电脑或真人下全乱揭棋，赢一局拿一份；观战推荐着法得盲盒",
  page: "https://jieqi.lafi.sh/",
  points: true,
};

export const params = [
  {
    key: "opponent",
    label: "和谁下",
    type: "choice",
    default: "human-first",
    options: [
      { value: "human-first", label: "先找真人", hint: "对面空着等 20 秒，没人来就由电脑对弈", set: { tables: 8, wins: 5, top: "3", clock: "fast", bonus: 1, advice: "all" } },
      { value: "bot", label: "只和电脑下", hint: "随时能开始，不用等人", set: { tables: 8, wins: 5, top: "3", clock: "fast", bonus: 1, advice: "all" } },
      { value: "human", label: "只和真人下", hint: "一直等人，适合约好的棋友；领取范围要写上指定的人", set: { tables: 4, wins: 3, top: "3", clock: "standard", bonus: 1, advice: "none" } },
    ],
  },
  { key: "tables", label: "几张棋桌", hint: "最多 8 张", type: "integer", min: 1, max: 8, default: 8 },
  { key: "wins", label: "每人最多赢几次有奖", hint: "第 1 胜拿得最少，越往后越多", type: "integer", min: 1, max: 10, default: 5 },
  { key: "cap", label: "每人最多拿", hint: "不填就是奖池的 1/30；底价、加成、盲盒加在一起算", type: "money", min: 1, required: false },
  { key: "bonus", label: "加成系数", hint: "连胜、吃车马炮、悬赏的加成；0 就是没有加成", type: "integer", min: 0, max: 3, default: 1 },
  {
    key: "top",
    label: "电脑最强到",
    type: "choice",
    default: "3",
    when: { param: "opponent", is: ["human-first", "bot"] },
    options: [
      { value: "2", label: "2 级", hint: "多数人能赢满" },
      { value: "3", label: "3 级", hint: "要认真下" },
    ],
  },
  {
    key: "clock",
    label: "每局多快",
    type: "choice",
    default: "fast",
    options: [
      { value: "fast", label: "快棋", hint: "每方 3 分钟，每步加 3 秒，一步最多 40 秒" },
      { value: "standard", label: "标准", hint: "每方 5 分钟，每步加 5 秒，一步最多 60 秒" },
      { value: "slow", label: "慢棋", hint: "每方 10 分钟，每步加 10 秒，一步最多 90 秒" },
    ],
  },
  {
    key: "advice",
    label: "观战者能推荐着法",
    type: "choice",
    default: "all",
    options: [
      { value: "all", label: "都能" },
      { value: "pve", label: "只在和电脑下的桌" },
      { value: "none", label: "不能", hint: "没有推荐，也就没有盲盒" },
    ],
  },
];

export const hongbao = {
  deadline: { value: 3, unit: "hours" },
  pageAutoOpen: true,
  note: "[进入全乱揭棋大厅](#附带网页)\n全乱揭棋：除将、帅外的 30 个棋子红黑混合，背面朝上随机摆放。暗子由所在半边的一方走，第一步按所在位置的棋子走法，走后翻开；翻开为哪方的棋子，就归哪方。吃掉对方的将（帅）即获胜。\n每局获胜可得一次奖励，金额在开局前确定，逐次增加；另有连胜、吃子、悬赏加成。观战时推荐的着法被采用，可得盲盒。\n截止时未发放的部分退回发红包的人。",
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

export function explain(params, hb) {
  const cap = capOf(params, hb.total);
  const fmt = (v) => money(hb, v);
  const first = baseFor(cap, params.wins, 1), last = baseFor(cap, params.wins, params.wins);
  const per = { fast: 64, standard: 48, slow: 30 }[params.clock] * params.tables / 8;
  const who = { "human-first": "先找真人，20 秒无人入座由电脑对弈", bot: "只和电脑下", human: "只和真人下" }[params.opponent];
  const summary = [
    `每人最多拿 ${fmt(cap)}。第 1 胜 ${fmt(first)}，逐次增加，第 ${params.wins} 胜 ${fmt(last)}`,
    `${params.bonus ? `另有连胜、吃子、悬赏加成，每局最多 ${fmt(addCap(cap, params.bonus))}；` : ""}奖池发完即结束`,
    `${params.tables} 张棋桌，一小时最多约 ${Math.round(per)} 局。${who}`,
  ];
  const warnings = {};
  if (params.opponent === "human") warnings.opponent = "人少时需要等待对手；没下过象棋的人很难获胜";
  return { summary, warnings };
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
  if (!parts) return { message: "请在全乱揭棋大厅里对局，获胜后网页会自动提交" };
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
  const state = { paid: Math.max(paid, cumulative), wins: Math.max(player.state?.wins ?? 0, wins) };
  const view = { summary: `已获胜 ${state.wins} 次，已获得 ${fmt(state.paid)}`, data: state };
  if (claim) {
    const total = player.pending + Math.min(add, hb.unclaimed);
    const verdict = { add, settle: true, player: { state, view }, message: `领取 ${fmt(total)}` };
    return total > 0 ? { ...verdict, announce: `领取了 ${fmt(total)}` } : verdict;
  }
  if (add === 0) return { player: { state, view }, message: `已经记上了，累计 ${fmt(state.paid)}` };
  const got = Math.min(add, hb.unclaimed);
  return { add, player: { state, view }, message: got < add ? `记上 ${fmt(got)}（奖池只剩这么多），累计 ${fmt(paid + got)}` : `记上 ${fmt(add)}，累计 ${fmt(state.paid)}` };
}
