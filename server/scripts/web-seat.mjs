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
await li.frame.evaluate((no) => window.__jq.focus(no), NO);
await sleep(800);
const ming = await open('小明');
await ming.frame.evaluate((no) => window.__jq.focus(no), NO);
await sleep(1500);
// 小明发个表情，小李那边头顶冒气泡
await ming.frame.evaluate(() => window.__jq.send({ t: 'emote', e: 'e:good' }));
await sleep(500);
console.log('小李看到的气泡数', await li.frame.evaluate(() => window.__jq.says()));
// 小李认输（和电脑下随时可以）
await li.frame.evaluate(() => window.__jq.send({ t: 'resign' }));
await sleep(1500);
console.log('小李的动态', JSON.stringify((await li.frame.evaluate(() => window.__jq.feedText())).slice(-3)));
await shot(li, '5-resign');
// 3 秒后让座，小明收到抢座按钮
await ming.frame.waitForFunction(() => /抢座/.test(document.getElementById('shActions').textContent), null, { timeout: 8000 }).then(() => console.log('小明看到抢座按钮')).catch(() => console.log('小明没看到抢座按钮'));
await shot(ming, '6-grab-button');
await sleep(400);
await ming.frame.evaluate(() => window.__jq.act('grab'));
await sleep(2500);
console.log('小明入座了吗', await ming.frame.evaluate(() => !!window.__jq.myTable), '小李还坐着吗', await li.frame.evaluate(() => !!window.__jq.myTable));
console.log('小明的动态', JSON.stringify((await ming.frame.evaluate(() => window.__jq.feedText())).slice(-3)));
console.log('小李的动态', JSON.stringify((await li.frame.evaluate(() => window.__jq.feedText())).slice(-2)));
await sleep(1500);
await shot(ming, '7-ming-seated'); await shot(li, '7-li-watching');
console.log('报错', logs.length ? logs.slice(0, 20).join('\n') : '无');
await browser.close();
