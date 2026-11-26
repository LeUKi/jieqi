// 网页联调（要先开 jieqi-sim 和 jieqi-svc，见 dev-hb.ts；存档要是新的：删掉 data/jieqi-dev.sqlite 再开 jieqi-svc）：
// node scripts/web-timeout.mjs；截图在 data/shots/
// 联调（试玩反馈 2026-11-26）：坐下等真人、桌边流光、最后几秒、超时离座（这局暂停）、坐回去接着下、将军的弧线
import { chromium } from 'playwright-core';
const OUT = new URL('../../data/shots', import.meta.url).pathname;
await import('node:fs').then(fs => fs.mkdirSync(OUT, { recursive: true }));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const logs = [];
const step = (...a) => console.log('·', ...a);
async function open(person, vp = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport: vp });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') logs.push(`[${person}] ${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => logs.push(`[${person}] pageerror: ${e.message}`));
  await page.goto('http://127.0.0.1:8770/');
  if (person !== '小李') { await page.selectOption('select', { label: person }); await sleep(500); }
  await page.getByRole('button', { name: '打开', exact: true }).click().catch(() => {});
  let frame;
  for (let i = 0; i < 60 && !frame; i++) { frame = page.frames().find(f => f.url().includes(':8771')); await sleep(200); }
  await frame.waitForFunction(() => window.__jq && !document.getElementById('gateBtn').hidden, null, { timeout: 20000 });
  await frame.click('#gateBtn');
  await page.getByRole('button', { name: '允许', exact: true }).click({ timeout: 5000 }).catch(() => {});
  await frame.waitForFunction(() => window.__jq.NET.room, null, { timeout: 10000 });
  return { page, frame, person };
}
const ev = (p, f, a) => p.frame.evaluate(f, a);
const shot = (p, name) => p.page.screenshot({ path: `${OUT}/${name}.png` });
const sheet = p => ev(p, () => window.__jq.sheet());

const li = await open('小李');
const NO = await ev(li, () => (window.__jq.NET.room.tables.find(t => !t.seats[0] && !t.seats[1]) || { no: 1 }).no);
step('用', NO, '号桌');
await ev(li, no => { window.__jq.focus(no); window.__jq.act('sit'); }, NO);
await sleep(1500);
step('小李坐下等人', JSON.stringify(await sheet(li)));
await shot(li, '01-waiting');

const ming = await open('小明');
await ev(ming, no => window.__jq.focus(no), NO);
await sleep(1500);
step('小明观战看到', JSON.stringify(await sheet(ming)), 'guide', await ev(ming, () => window.__jq.guide()));
await shot(ming, '02-ming-sees-waiting');
await ev(ming, () => window.__jq.act('sit'));
await li.frame.waitForFunction(() => window.__jq.state() && window.__jq.state().myTurn, null, { timeout: 15000 });
await sleep(1200);
step('开局，小李的流光', JSON.stringify(await ev(li, () => window.__jq.ring())));
await shot(li, '03-start-ring-red');
// 小李走一步：流光流到对面
const mv = await ev(li, () => window.__jq.state().legal.find(([f, t]) => true));
await ev(li, ([f, t]) => window.__jq.play(f, t), mv);
await sleep(380);
step('流动中', JSON.stringify(await ev(li, () => window.__jq.ring())));
await shot(li, '04-flowing');
await sleep(1500);
step('轮到黑方', JSON.stringify(await ev(ming, () => window.__jq.ring())));
await shot(ming, '05-black-full');
// 等到小明最后 5 秒
await sleep(24000);
step('小明最后几秒', JSON.stringify(await ev(ming, () => window.__jq.ring())));
await shot(ming, '06-black-hurry');
await sleep(2600);
await shot(ming, '07-black-hurry-2s');
// 超时：小明离座，这局暂停
await sleep(4500);
step('超时后 小李', JSON.stringify(await sheet(li)));
step('超时后 小明', JSON.stringify(await sheet(ming)));
step('小明动态', JSON.stringify((await ev(ming, () => window.__jq.feedText())).slice(-3)));
await shot(li, '08-li-vacant');
await shot(ming, '09-ming-vacant');
// 小明坐回去
await ev(ming, () => window.__jq.act('sit'));
await sleep(1500);
step('坐回去 小明', JSON.stringify(await sheet(ming)), JSON.stringify(await ev(ming, () => window.__jq.ring())));
await shot(ming, '10-ming-back');
// 小明走一步，小李拿起一个子再右键取消
const mv2 = await ev(ming, () => window.__jq.state().legal[0]);
await ev(ming, ([f, t]) => window.__jq.play(f, t), mv2);
await li.frame.waitForFunction(() => window.__jq.state().myTurn, null, { timeout: 10000 });
await sleep(800);
// 将军的样子：在小李这边摆一个被将军的局面看看（只在网页里摆，不发给服务）
const board = Array(90).fill('.');
board[4] = 'K'; board[85] = 'k'; board[4 + 9 * 5] = 'r'; board[1 * 9 + 2] = 'N'; board[7 * 9 + 6] = 'c'; board[3 + 9 * 0] = 'A';
const line = board.join('') + ' r 0 0 0 0 0 0 0 0 0 0 0 0';
await ev(li, l => window.__jq.setLine(l), line);
await sleep(900);
step('将军', JSON.stringify(await ev(li, () => window.__jq.checks())));
await shot(li, '11-check');
await sleep(500);
await shot(li, '12-check-b');
console.log('errors:', JSON.stringify(logs));
await browser.close();
