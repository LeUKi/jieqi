// 网页联调（要先开 jieqi-sim 和 jieqi-svc，见 dev-hb.ts）：node scripts/web-play.mjs；截图在 data/shots/
// 联调：获胜、开盲盒、红包站记上、现在领取、大厅远处的桌、手机布局
import { chromium } from 'playwright-core';
const OUT = new URL('../../data/shots/', import.meta.url).pathname;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const logs = [];
async function open(person) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${person}] ${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => logs.push(`[${person}] pageerror: ${e.message}`));
  await page.goto('http://127.0.0.1:8770/');
  if (person !== '小李') { await page.selectOption('select', { label: person }); await sleep(500); }
  await page.getByRole('button', { name: '打开', exact: true }).click().catch(() => {});
  let frame;
  for (let i = 0; i < 60 && !frame; i++) { frame = page.frames().find(f => f.url().includes(':8771')); await sleep(200); }
  await frame.waitForFunction(() => window.__jq && !document.getElementById('gateBtn').hidden, null, { timeout: 20000 });
  await frame.click('#gateBtn');
  // 第一次要许可
  await page.getByRole('button', { name: '允许', exact: true }).click({ timeout: 5000 }).catch(() => {});
  await frame.waitForFunction(() => window.__jq.NET.room, null, { timeout: 10000 });
  return { page, frame, person };
}
const st = f => f.evaluate(() => window.__jq.state());
const shot = (p, name) => p.page.screenshot({ path: OUT + name + '.png' });

const li = await open('小李');
const NO = await li.frame.evaluate(() => (window.__jq.NET.room.tables.find(t => !t.seats[0] && !t.seats[1]) || { no: 1 }).no);
console.log('用', NO, '号桌；开局用了', await li.frame.evaluate(() => window.__jq.bootMs), '毫秒');
await li.frame.evaluate((no) => { window.__jq.focus(no); window.__jq.act('sit'); }, NO);
await li.frame.waitForFunction(() => { const s = window.__jq.state(); return s && s.myTurn; }, null, { timeout: 15000 });
const ming = await open('小明');
await ming.frame.evaluate((no) => window.__jq.focus(no), NO);
await sleep(1500);
let s = await st(li.frame);
const adv = s.legal[0];
await ming.frame.evaluate((a) => window.__jq.send({ t: 'advise', table: a[2], from: a[0], to: a[1] }), [...adv, NO]);
await sleep(1000);
console.log('卡片第二行', await li.frame.evaluate(() => [...document.querySelectorAll('#props .ptx small')].map(x => x.textContent).join(' | ')));
await li.frame.evaluate((a) => window.__jq.play(a[0], a[1]), adv);
await sleep(3500);
console.log('小明的盲盒', (await st(ming.frame)).boxes);
// 红方获胜
const r = await fetch(`http://127.0.0.1:8793/finish?table=${NO}&winner=0`, { method: 'POST' });
console.log('分胜负', r.status, JSON.stringify((await r.json()).result));
await sleep(700);
await shot(li, 'w1-paying'); await shot(ming, 'w1-ming');
await sleep(2500);
console.log('小李的动态', JSON.stringify((await li.frame.evaluate(() => window.__jq.feedText())).slice(-3)));
console.log('小明的动态', JSON.stringify((await ming.frame.evaluate(() => window.__jq.feedText())).slice(-3)), '盲盒弹窗', await ming.frame.evaluate(() => window.__jq.bag()));
await sleep(2000);
const hostLi = await li.page.textContent('body');
console.log('红包页（小李）', /已获胜 1 次，已获得 [\d.]+ LDC/.exec(hostLi)?.[0] || '没找到', /待结算 [\d.]+ LDC/.exec(hostLi)?.[0] || '');
// 现在领取：规则面板 → 我的奖励 → 现在领取 → 领取
await li.frame.click('#btnRules'); await sleep(500);
await shot(li, 'w2-rules');
await li.frame.click('#btnClaim'); await sleep(400); await li.frame.click('#leaveYes');
await sleep(3000);
const hostLi2 = await li.page.textContent('body');
await sleep(1500);
console.log('领取后红包页', /结算了 [\d.]+ LDC/.exec(hostLi2)?.[0] || /领取了 [\d.]+ LDC/.exec(hostLi2)?.[0] || '没找到', '；网页', JSON.stringify((await li.frame.evaluate(() => window.__jq.feedText())).slice(-1)));
await li.frame.click('#rulesClose').catch(() => {});
// 大厅远处的桌：小明去别的桌、退到大厅，看小李那桌走子
const other = await ming.frame.evaluate((no) => window.__jq.NET.room.tables.find(t => t.no !== no && !t.seats[0] && !t.seats[1]).no, NO);
await ming.frame.evaluate((o) => { window.__jq.focus(o); window.__jq.zoom(2); }, other);
await sleep(1500);
// 小李重新入座（领取过也能下，只是不拿奖励）
await li.frame.evaluate((no) => { window.__jq.focus(no); window.__jq.act('sit'); }, NO);
await li.frame.waitForFunction(() => { const s = window.__jq.state(); return s && s.myTurn; }, null, { timeout: 15000 }).catch(() => console.log('小李没轮到'));
s = await st(li.frame);
console.log('领取后重新入座，对局卡', s && s.sheet);
if (s.myTurn) { await li.frame.evaluate((m) => window.__jq.play(m[0], m[1]), s.legal[Math.floor(s.legal.length / 2)]); }
await sleep(300); await shot(ming, 'w3-hall-moving');
await sleep(2500);
console.log('小明在大厅看小李那桌', JSON.stringify(await ming.frame.evaluate((no) => { const t = window.__jq.tables[no - 1]; return { ply: t.ply, pieces: t.pieces.length, posLine: !!t.posLine }; }, NO)));
await shot(ming, 'w3-hall');
// 手机布局
await li.page.getByRole('button', { name: '手机', exact: true }).click(); await sleep(2500); await shot(li, 'w4-phone-li');
await ming.page.getByRole('button', { name: '手机', exact: true }).click(); await sleep(2500); await shot(ming, 'w4-phone-ming');
console.log('报错', logs.filter(x => !/404/.test(x)).slice(0, 20).join('\n') || '无');
await browser.close();
