// 网页联调（要先开 jieqi-sim 和 jieqi-svc，见 dev-hb.ts；存档要是新的）：node scripts/web-guide.mjs；截图在 data/shots/
// 联调（试玩反馈 2026-11-26）：手机样式坐下、叫电脑；宽屏观战看提建议的引导、点「知道了」
import { chromium } from 'playwright-core';
const OUT = new URL('../../data/shots', import.meta.url).pathname;
await import('node:fs').then(fs => fs.mkdirSync(OUT, { recursive: true }));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const logs = [];
async function open(person, phone) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => logs.push(`[${person}] ${e.message}`));
  await page.goto('http://127.0.0.1:8770/');
  if (person !== '小李') { await page.selectOption('select', { label: person }); await sleep(500); }
  if (phone) { await page.getByRole('button', { name: '手机', exact: true }).click(); await sleep(500); }
  await page.getByRole('button', { name: '打开', exact: true }).click().catch(() => {});
  if (phone) await page.getByRole('button', { name: '🌐 附带网页' }).click().catch(() => {});
  let frame; for (let i = 0; i < 60 && !frame; i++) { frame = page.frames().find(f => f.url().includes(':8771')); await sleep(200); }
  await frame.waitForFunction(() => window.__jq && !document.getElementById('gateBtn').hidden, null, { timeout: 20000 });
  await frame.evaluate(() => document.getElementById('gateBtn').click());
  await page.getByRole('button', { name: '允许', exact: true }).click({ timeout: 5000 }).catch(() => {});
  try { await frame.waitForFunction(() => window.__jq.NET.room, null, { timeout: 10000 }); }
  catch (e) { await page.screenshot({ path: `${OUT}/fail-${person}.png` }); throw e; }
  return { page, frame };
}
const li = await open('小李', true);
await li.frame.evaluate(() => { window.__jq.focus(1); window.__jq.act('sit'); });
await sleep(1200);
await li.page.screenshot({ path: `${OUT}/p1-phone-waiting.png` });
await li.frame.evaluate(() => window.__jq.act('bot'));
await li.frame.waitForFunction(() => window.__jq.state() && window.__jq.state().myTurn, null, { timeout: 15000 });
await sleep(1500);
await li.page.screenshot({ path: `${OUT}/p2-phone-vs-bot.png` });
const ming = await open('小明', false);
await ming.frame.evaluate(() => window.__jq.focus(1));
await sleep(3000);
console.log('guide', await ming.frame.evaluate(() => window.__jq.guide()));
await ming.page.screenshot({ path: `${OUT}/p3-guide.png` });
await sleep(1300);
await ming.page.screenshot({ path: `${OUT}/p4-guide-arrow.png` });
await ming.frame.evaluate(() => document.getElementById('guideOk') && document.getElementById('guideOk').click());
await sleep(600);
console.log('guide after ok', await ming.frame.evaluate(() => window.__jq.guide()), await ming.frame.evaluate(() => localStorage.getItem('jq.guide.advice')));
console.log('errors', JSON.stringify(logs));
await browser.close();
