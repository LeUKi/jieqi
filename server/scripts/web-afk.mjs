// 网页联调（要先开 jieqi-sim 和 jieqi-svc，见 dev-hb.ts）：node scripts/web-play.mjs；截图在 data/shots/
// 联调：挂机。坐着不动，剩不到 15 秒开始转圈、头顶聚云；超时落一道闪电，电脑代走一步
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
let s = await st(li.frame);
if (!s || !s.myTurn) {
  const NO = await li.frame.evaluate(() => (window.__jq.NET.room.tables.find(t => !t.seats[0] && !t.seats[1]) || { no: 1 }).no);
  await li.frame.evaluate((no) => { window.__jq.focus(no); window.__jq.act('sit'); }, NO);
}
await li.frame.waitForFunction(() => { const s = window.__jq.state(); return s && s.myTurn; }, null, { timeout: 20000 });
const left = await li.frame.evaluate(() => { const t = window.__jq.myTable; return t.moveLeft - (performance.now() - t.moveAt); });
console.log('这一步还剩', Math.round(left / 1000), '秒；等到剩 10 秒');
await sleep(Math.max(0, left - 10000));
console.log('转圈', await li.frame.evaluate(() => window.__jq.orbits()));
await shot(li, 'a1-orbit');
await li.frame.waitForFunction(() => window.__jq.feedText().some(x => /本步超时/.test(x)), null, { timeout: 20000 }).then(() => console.log('超时动态到了')).catch(() => console.log('没等到超时'));
await sleep(150); await shot(li, 'a2-strike');
await sleep(2500);
console.log('动态', JSON.stringify((await li.frame.evaluate(() => window.__jq.feedText())).slice(-2)), '转圈', await li.frame.evaluate(() => window.__jq.orbits()));
console.log('报错', logs.filter(x => !/404/.test(x)).slice(0, 20).join('\n') || '无');
await browser.close();
