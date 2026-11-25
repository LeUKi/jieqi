// 网页联调（要先开 jieqi-sim 和 jieqi-svc，见 dev-hb.ts）：node scripts/web-play.mjs；截图在 data/shots/
// 联调：开两个模拟器页面（小李下棋，小明观战推荐），走完入座、走子、电脑回棋、推荐、采用、看局面对不对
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
console.log('用', NO, '号桌');
console.log('小李进了大厅', await li.frame.evaluate(() => window.__jq.NET.room.tables.length), '张桌');
await li.frame.evaluate((no) => { window.__jq.focus(no); window.__jq.act('sit'); }, NO);
await li.frame.waitForFunction(() => { const s = window.__jq.state(); return s && s.myTurn; }, null, { timeout: 15000 });
let s = await st(li.frame);
console.log('开局', JSON.stringify({ turn: s.turn, ply: s.ply, legal: s.legal.length, same: s.same, sheet: s.sheet }));
await shot(li, '1-start');

const ming = await open('小明');
await ming.frame.evaluate((no) => window.__jq.focus(no), NO);
await ming.frame.evaluate(() => { window.__msgs = []; const ws = window.__jq.NET.ws, old = ws.onmessage; ws.onmessage = e => { window.__msgs.push(String(e.data)); old(e); }; });
await sleep(1500);
// 小明推荐一步（取小李能走的第一步）
const adv = s.legal.find(([f, t]) => true);
await ming.frame.evaluate((a) => window.__jq.send({ t: 'advise', table: a[2], from: a[0], to: a[1] }), [...adv, NO]);
await sleep(1200);
console.log('小明收到', (await ming.frame.evaluate(() => window.__msgs.map(m => { const x = JSON.parse(m); return x.t + (x.t === 'table' ? ' advice=' + JSON.stringify(x.advice) + ' crowd=' + JSON.stringify(x.crowd) : x.t === 'error' || x.t === 'event' ? ' ' + (x.message || x.text) : ''); }))).slice(-8).join('\n'));
console.log('ids', await li.frame.evaluate(() => window.__jq.NET.myId), await ming.frame.evaluate(() => [window.__jq.NET.myId, window.__jq.NET.you && window.__jq.NET.you.watching]));
const sl = await st(li.frame), sm = await st(ming.frame);
console.log('推荐后：小李看到箭头', JSON.stringify(sl.marks), '卡片', sl.props, '；小明看到', JSON.stringify(sm.marks), sm.props);
await shot(li, '2-advice-player'); await shot(ming, '2-advice-spectator');
// 小李采用
const ok = await li.frame.evaluate(([f, t]) => window.__jq.play(f, t), adv);
console.log('小李走推荐的那步', ok);
await sleep(4000);
s = await st(li.frame);
console.log('走完、电脑回棋后', JSON.stringify({ turn: s.turn, ply: s.ply, same: s.same, myTurn: s.myTurn }));
const m2 = await st(ming.frame);
console.log('小明：盲盒', m2.boxes, '局面对得上', m2.same, 'ply', m2.ply);
console.log('小明的动态', JSON.stringify((await ming.frame.evaluate(() => window.__jq.feedText())).slice(-4)));
await shot(li, '3-after-player'); await shot(ming, '3-after-spectator');
// 再走几步，看动画和局面
for (let k = 0; k < 4; k++) {
  await li.frame.waitForFunction(() => { const s = window.__jq.state(); return s && s.myTurn; }, null, { timeout: 15000 }).catch(() => {});
  s = await st(li.frame); if (!s.myTurn) break;
  const mv = s.legal[Math.floor(Math.random() * s.legal.length)];
  await li.frame.evaluate(([f, t]) => window.__jq.play(f, t), mv);
  await sleep(3500);
  const a = await st(li.frame), b = await st(ming.frame);
  console.log(`第 ${k + 2} 步后`, JSON.stringify({ ply: a.ply, same: a.same, mingPly: b.ply, mingSame: b.same }));
}
await shot(li, '4-later-player'); await shot(ming, '4-later-spectator');
console.log('报错', logs.length ? logs.slice(0, 20).join('\n') : '无');
await browser.close();
