// 网页联调（要先开 jieqi-sim 和 jieqi-svc，见 dev-hb.ts）：node scripts/web-play.mjs；截图在 data/shots/
// 联调：手机布局（模拟器的「手机」）：棋手、观战者、大厅各拍一张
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
  await page.getByRole('button', { name: '手机', exact: true }).click(); await sleep(600);
  if (person !== '小李') { await page.selectOption('select', { label: person }); await sleep(500); }
  await page.getByRole('button', { name: '打开', exact: true }).click().catch(() => {});
  let frame;
  for (let i = 0; i < 60 && !frame; i++) { frame = page.frames().find(f => f.url().includes(':8771')); await sleep(200); }
  await frame.waitForFunction(() => window.__jq && !document.getElementById('gateBtn').hidden, null, { timeout: 20000 });
  await frame.evaluate(() => document.getElementById('gateBtn').click());
  // 第一次要许可
  await page.getByRole('button', { name: '允许', exact: true }).click({ timeout: 5000 }).catch(() => {});
  await frame.waitForFunction(() => window.__jq.NET.room, null, { timeout: 10000 });
  return { page, frame, person };
}
const st = f => f.evaluate(() => window.__jq.state());
const shot = (p, name) => p.page.screenshot({ path: OUT + name + '.png' });

const li = await open('小李');
const NO = await li.frame.evaluate(() => (window.__jq.NET.room.tables.find(t => !t.seats[0] && !t.seats[1]) || { no: 1 }).no);
await li.frame.evaluate((no) => { window.__jq.focus(no); window.__jq.act('sit'); }, NO);
await li.frame.waitForFunction(() => { const s = window.__jq.state(); return s && s.myTurn; }, null, { timeout: 15000 });
const ming = await open('小明');
await ming.frame.evaluate((no) => window.__jq.focus(no), NO);
await sleep(1500);
const s = await st(li.frame);
await ming.frame.evaluate((a) => window.__jq.send({ t: 'advise', table: a[2], from: a[0], to: a[1] }), [...s.legal[3], NO]);
await sleep(2500);
await shot(li, 'p1-phone-player'); await shot(ming, 'p1-phone-spectator');
await ming.frame.evaluate(() => window.__jq.zoom(2)); await sleep(2500); await shot(ming, 'p2-phone-hall');
console.log('报错', logs.filter(x => !/404/.test(x)).slice(0, 20).join('\n') || '无');
await browser.close();
