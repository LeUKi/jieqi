// 混乱揭棋：棋房网页。画面（白模大厅、橡皮泥小人、能拉长的手、棋桌、镜头、停靠条）来自小样第 34 版；
// 状态全听服务的（WebSocket）：谁坐哪、局面、走子、建议、悬赏、盲盒、抢座、表情。设计稿：hb 仓库 docs/jieqi-design.md 第 1、3 节。
import { Pos, sq, fileOf, rankOf, homeKind, NO_CAPTURE_PLIES } from './rules.js';
import { BOUNTIES, statsOf } from './bounty.js';
const BOOT_AT = performance.now();
(() => {
'use strict';
const T = window.THREE;
const $ = id => document.getElementById(id);
const stageEl = $('stage');
const fail = () => { $('fallback').hidden = false; };
if (!T) { fail(); return; }

// ---------- helpers ----------
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const ease = k => k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
const easeOut = k => 1 - Math.pow(1 - k, 3);
const linear = k => k;
const wait = ms => new Promise(r => setTimeout(r, ms));
const lerpAngle = (a, b, k) => { const d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * k; };
// 金额：服务给的都是最小单位（LDC 的 0.01 记成 1），按红包的最小单位写
const NETCFG = { step: '0.01', unit: 'LDC', pay: { cap: 330, wins: 5, bonus: 1 }, opponent: 'either', level: 2 };
const fmt = v => { const st = NETCFG.step, d = st.includes('.') ? st.split('.')[1].length : 0; return (v * Number(st)).toFixed(d); };
const fmtS = fmt;
const V3 = (x, y, z) => new T.Vector3(x, y, z);
const other = s => (s === 'r' ? 'b' : 'r');
const hash = i => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
// ---------- 过渡（Motion，motion.dev）：每个组件一个「藏起来的样子」。出来从它动到正常样子；收起从当前样子动回去，
// 怎么来怎么回，半路反悔就从半路掉头。系统要求减少动画、或者库没加载上时，一律直接出现、消失 ----------
const MO = !reduceMotion && window.Motion && window.Motion.animate ? window.Motion : null;
const EASE = [.22, 1, .36, 1], EASE_IN = [.4, 0, .9, .6], SPRING = { type: 'spring', stiffness: 520, damping: 40 };
const POSE = {
  drop: { opacity: 0, scale: .96, y: -8 }, // 从上面的按钮落下来：规则、问一声
  rise: { opacity: 0, y: 18 }, // 从底边升上来：回到 n 号桌
  tip: { opacity: 0, scale: .9, y: 8 }, // 从下面的按钮冒出来：确认走
  pop: { opacity: 0, scale: .86 }, // 原地放大：盲盒、转向按钮
  hang: { opacity: 0, y: -8 }, // 从上面挂下来：悬赏告示
  fab: { opacity: 0, scale: .6, y: 12 }, // 从右下角的圆按钮里弹出来：表情和消息
};
const SHOWN = { opacity: 1, scale: 1, x: 0, y: 0 };
const isShown = el => !el.hidden && !el._out;
const whenDone = (a, f) => { const p = a && (a.finished || a); if (p && p.then) p.then(f, () => {}); else f(); };
function settle(el) { el.style.transform = ''; el.style.opacity = ''; }
function showEl(el, pose, o) {
  if (!el.hidden && !el._out) return;
  const fromHidden = el.hidden; el._out = false; el.hidden = false;
  if (!MO) return;
  // 从藏着出来：写明起点；半路掉头：只给终点，从当前样子接着动
  const kf = {}; for (const k in pose) kf[k] = fromHidden ? [pose[k], SHOWN[k]] : SHOWN[k];
  if (el._an) el._an.stop();
  const a = el._an = MO.animate(el, kf, Object.assign({ duration: .24, ease: EASE }, o));
  whenDone(a, () => { if (el._an === a) settle(el); });
}
function hideEl(el, pose, o, done) {
  if (el.hidden) { if (done) done(); return; }
  if (el._out) return;
  el._out = true;
  if (!MO) { el.hidden = true; el._out = false; if (done) done(); return; }
  if (el._an) el._an.stop();
  const a = el._an = MO.animate(el, pose, Object.assign({ duration: .18, ease: EASE_IN }, o));
  whenDone(a, () => { if (el._an === a && el._out) { el.hidden = true; el._out = false; settle(el); if (done) done(); } });
}
const setShown = (el, on, pose, o) => (on ? showEl(el, pose, o) : hideEl(el, pose, o));
// 只在出现时淡进来，消失时直接收（顶栏里左右挨着的几样，两样同时在会挤）
function appear(el, on) { if (on === !el.hidden) return; el.hidden = !on; if (on && MO) MO.animate(el, { opacity: [0, 1] }, { duration: .22 }); }
const FONT = '"Noto Sans SC","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif';
const COL = { white: '#f3f2ef', red: '#d0453a', black: '#2b2e33', blue: '#3b7be0', amber: '#e8930c', ink: '#22262b' };
// 看棋的人一人一个颜色（每桌按先来后到分；同时画的超过 5 人，后来的用灰色，靠名字认）。
// 避开红黑棋子、提醒用的橙、奖池的绿；色弱时蓝和紫靠得近，所以每个箭头都挂着名字。
const INK = ['#3b82f6', '#0e9f8d', '#a16207', '#c4246b', '#7c3aed'], INK_X = '#6b7280';

// ---------- renderer / scene ----------
let renderer;
try { renderer = new T.WebGLRenderer({ antialias: true }); } catch (e) { fail(); return; }
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.shadowMap.enabled = false; // 不算实时影子：它让整个场景每帧多画一遍；脚下、桌下贴一块软影子就够
stageEl.appendChild(renderer.domElement);
const canvasEl = renderer.domElement;
const scene = new T.Scene();
scene.background = new T.Color('#e4e7eb');
scene.fog = new T.Fog('#e4e7eb', 32, 80);
const camera = new T.PerspectiveCamera(34, 1, .3, 240);
const probe = new T.PerspectiveCamera(34, 1, .3, 240);
scene.add(new T.HemisphereLight('#ffffff', '#c3c9d2', .62));
const sun = new T.DirectionalLight('#fffaf2', 1.0);
sun.castShadow = false;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 70;
scene.add(sun, sun.target);

const std = (c, o) => new T.MeshStandardMaterial(Object.assign({ color: new T.Color(c), roughness: .9, metalness: 0, flatShading: true }, o || {}));
// 橡皮泥：平滑着色、略带暖的白、哑光
const clay = o => std('#f4f1ea', Object.assign({ flatShading: false, roughness: .78 }, o || {}));
const M = {
  white: std('#f3f2ef'), off: std('#e7e6e2'), table: std('#493223'), leg: std('#d2cec6'), edge: std('#4d3323'), tableLeg: std('#3f2a1d'), boardSide: std('#bfa276'),
  floor: std('#8b929b', { flatShading: false }), hall: std('#939aa3', { flatShading: false }),
  dark: std('#3b3f45'), mid: std('#a3a9b1'), pieceSide: std('#e9e8e3'),
  amber: new T.MeshBasicMaterial({ color: COL.amber }),
  line: new T.LineBasicMaterial({ color: '#b3bac3' }),
};

// ---------- canvas textures ----------
function mkCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
function tex(c) { const t = new T.CanvasTexture(c); t.anisotropy = 4; return t; }
function fitFont(x, text, maxW, size, weight) { let s = size; for (;;) { x.font = `${weight} ${s}px ${FONT}`; if (x.measureText(text).width <= maxW || s <= 14) return s; s -= 2; } }
function rr(x, a, b, w, h, r) { x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r); x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath(); }
const shortName = n => [...n].length > 9 ? [...n].slice(0, 8).join('') + '…' : n;
// 头顶的名字气泡：白底、尖角朝下；“你”是蓝底；刚提了方案的人描一圈自己的颜色
function bubbleTexture(text, ring, mine, bags, away) {
  const px = 34, font = `700 ${px}px ${FONT}`, [, x0] = mkCanvas(8, 8); x0.font = font;
  // 手里有盲盒的人，名字后面挂一个小盲盒（多个写 ×2）
  // 离开页面的人：名字后面灰色的「暂时离开」
  const tag = away ? ' 暂时离开' : '', sf = `600 ${Math.round(px * .72)}px ${FONT}`;
  x0.font = sf; const tagW = tag ? x0.measureText(tag).width : 0; x0.font = font;
  const cnt = bags > 1 ? `×${bags}` : '', tw = x0.measureText(text).width + tagW, iw = bags ? px * .62 + 8 + (cnt ? x0.measureText(cnt).width * .8 + 2 : 0) : 0;
  const w = Math.max(70, Math.ceil(tw + iw + px * 1.1)), bh = Math.ceil(px * 1.6), tail = 11, h = bh + tail + 6;
  const [c, x] = mkCanvas(w, h); x.font = font;
  const a = 3, b = 3, r = (bh - 6) / 2, cx = w / 2;
  x.beginPath(); x.moveTo(a + r, b); x.lineTo(w - a - r, b); x.arc(w - a - r, b + r, r, -Math.PI / 2, Math.PI / 2);
  x.lineTo(cx + 9, b + 2 * r); x.lineTo(cx, b + 2 * r + tail); x.lineTo(cx - 9, b + 2 * r); x.lineTo(a + r, b + 2 * r); x.arc(a + r, b + r, r, Math.PI / 2, Math.PI * 1.5); x.closePath();
  x.fillStyle = mine ? COL.blue : '#ffffff'; x.fill();
  if (ring || !mine) { x.strokeStyle = ring || '#d3d8de'; x.lineWidth = ring ? 5 : 2.5; x.stroke(); }
  const x1 = (w - tw - iw) / 2, cy = b + r + 2;
  x.fillStyle = mine ? '#ffffff' : COL.ink; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText(text, x1, cy);
  if (tag) { x.font = sf; x.fillStyle = '#9aa0a8'; x.fillText(tag, x1 + tw - tagW, cy + 1); x.font = font; }
  if (bags) {
    const bx = x1 + tw + 8, bw = px * .62, top = cy - px * .4, bot = cy + px * .42, lid = top + bw * .36;
    x.fillStyle = '#c8372d'; x.fillRect(bx + 2, lid, bw - 4, bot - lid);
    x.fillStyle = '#e04a3e'; x.fillRect(bx, top + bw * .06, bw, bw * .32);
    x.fillStyle = '#f2c14e'; x.fillRect(bx, lid - 1, bw, 3); x.fillRect(bx + bw / 2 - 2, lid + 2, 4, bot - lid - 2);
    if (cnt) { x.font = `700 ${Math.round(px * .8)}px ${FONT}`; x.fillStyle = mine ? '#ffffff' : '#c8372d'; x.fillText(cnt, bx + bw + 2, cy + 1); }
  }
  const t = tex(c); t.userData = { w, h, bh }; return t;
}
const shadowTex = (() => { const [c, x] = mkCanvas(64, 64); const g = x.createRadialGradient(32, 32, 2, 32, 32, 31); g.addColorStop(0, 'rgba(40,48,60,.34)'); g.addColorStop(.55, 'rgba(40,48,60,.16)'); g.addColorStop(1, 'rgba(40,48,60,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); return tex(c); })();
M.blob = new T.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false });
const S = .15, BW = 1.36, BH = 1.52, BOARD_Y = .745, PIECE_Y = .767, MARK_Y = .795;
// 定价（设计稿 3.13，和服务的 pricing.ts 一样）：金额都是最小单位。每人最多、几胜有奖、加成系数由发红包的人定，服务在 hello 里给
const LEVELS = () => NETCFG.pay.wins, PER_HEAD = () => NETCFG.pay.cap, UNIT = () => (NETCFG.pay.cap / 100) * NETCFG.pay.bonus, ADD_MAX = 20, TIER_PTS = [0, 3, 6, 10, 20];
const winCap = n => Math.floor((PER_HEAD() * n) / ((LEVELS() * (LEVELS() + 1)) / 2));
// 原木配色（作者 2026-11-26 选的 A，青石看着奇怪）。灯光把朝上的面提亮约 1.45 倍（实测），贴图和台面按这个压暗，画出来才是样稿的木色棋盘 #ecd2a2、褐色线 #7b5634、台面 #6e4a33
function boardTexture(dim) {
  const W = 544, H = 608, px = W / BW, sp = S * px, ox = (BW - 8 * S) / 2 * px, oy = (BH - 9 * S) / 2 * px;
  const [c, x] = mkCanvas(W, H);
  x.fillStyle = dim ? '#998a6e' : '#a49474'; x.fillRect(0, 0, W, H);
  x.strokeStyle = dim ? '#6b5640' : '#553d25'; x.lineCap = 'round';
  const Ln = (a, b, cc, d) => { x.beginPath(); x.moveTo(a, b); x.lineTo(cc, d); x.stroke(); };
  x.lineWidth = 5; x.strokeRect(ox - 14, oy - 14, 8 * sp + 28, 9 * sp + 28);
  x.lineWidth = 2.4;
  for (let r = 0; r < 10; r++) Ln(ox, oy + r * sp, ox + 8 * sp, oy + r * sp);
  for (let f = 0; f < 9; f++) { if (f === 0 || f === 8) Ln(ox + f * sp, oy, ox + f * sp, oy + 9 * sp); else { Ln(ox + f * sp, oy, ox + f * sp, oy + 4 * sp); Ln(ox + f * sp, oy + 5 * sp, ox + f * sp, oy + 9 * sp); } }
  [[3, 0, 5, 2], [5, 0, 3, 2], [3, 7, 5, 9], [5, 7, 3, 9]].forEach(([a, b, cc, d]) => Ln(ox + a * sp, oy + b * sp, ox + cc * sp, oy + d * sp));
  x.fillStyle = dim ? '#7c6c59' : '#755f45'; x.font = `700 ${Math.round(sp * .5)}px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText('楚 河', ox + 2 * sp, oy + 4.5 * sp); x.fillText('汉 界', ox + 6 * sp, oy + 4.5 * sp);
  return tex(c);
}
const CH = { r: { K: '帅', A: '仕', B: '相', N: '马', R: '车', C: '炮', P: '兵' }, b: { K: '将', A: '士', B: '象', N: '马', R: '车', C: '炮', P: '卒' } };
const BACK = '#5b3a29'; // 胡桃木色
function pieceTexture(side, id) {
  const [c, x] = mkCanvas(128, 128); const col = side === 'r' ? COL.red : COL.black;
  x.fillStyle = '#e9e8e3'; x.fillRect(0, 0, 128, 128);
  x.beginPath(); x.arc(64, 64, 63, 0, 7); x.fillStyle = '#fbfaf7'; x.fill();
  if (id) {
    x.lineWidth = 5; x.strokeStyle = col; x.beginPath(); x.arc(64, 64, 52, 0, 7); x.stroke();
    x.fillStyle = col; x.font = `900 62px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(CH[side][id], 64, 67);
  } else {
    // 暗子背面：红黑一个样，看不出是谁的。胡桃木色底、一圈细边、中间一个菱形，和米白的棋盘、棋子正面一眼分得开，也不和谁的箭头撞色
    x.beginPath(); x.arc(64, 64, 63, 0, 7); x.fillStyle = BACK; x.fill();
    x.strokeStyle = 'rgba(250,244,230,.8)'; x.lineWidth = 3; x.beginPath(); x.arc(64, 64, 51, 0, 7); x.stroke();
    x.save(); x.translate(64, 64); x.rotate(Math.PI / 4); x.lineWidth = 3; x.strokeRect(-15, -15, 30, 30); x.fillStyle = 'rgba(250,244,230,.85)'; x.fillRect(-5, -5, 10, 10); x.restore();
  }
  return tex(c);
}
function screenTexture(text, top) {
  const [c, x] = mkCanvas(256, 176);
  x.fillStyle = '#9ca2aa'; x.fillRect(0, 0, 256, 176);
  rr(x, 10, 10, 236, 156, 26); x.fillStyle = '#2b2e33'; x.fill();
  x.fillStyle = top ? COL.amber : '#eef0f2'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `900 ${text.length > 1 ? 64 : 104}px ${FONT}`; x.fillText(text, 128, 92);
  return tex(c);
}
// 钞票：浅玉色纸，中间一道白腰封（两边细橙线），右边一个“奖”字圆章。不仿任何真实的票面。
function billTexture() {
  const [c, x] = mkCanvas(256, 124);
  x.fillStyle = '#d3eadb'; x.fillRect(0, 0, 256, 124);
  x.strokeStyle = '#8cc09d'; x.lineWidth = 3; rr(x, 7, 7, 242, 110, 9); x.stroke();
  x.lineWidth = 1.2; rr(x, 13, 13, 230, 98, 6); x.stroke();
  x.strokeStyle = 'rgba(70,140,98,.28)';
  for (let k = 0; k < 6; k++) { x.beginPath(); for (let u = 18; u <= 238; u += 3) { const v = 62 + Math.sin(u / 11 + k * .9) * (10 + k * 4); if (u === 18) x.moveTo(u, v); else x.lineTo(u, v); } x.stroke(); }
  x.fillStyle = '#eef7f1'; x.beginPath(); x.arc(200, 62, 30, 0, 7); x.fill(); x.strokeStyle = '#5f9f78'; x.lineWidth = 3; x.stroke();
  x.fillStyle = '#3f8a5f'; x.font = `900 32px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('奖', 200, 64);
  x.fillStyle = '#fbfaf6'; x.fillRect(110, 0, 36, 124); x.fillStyle = COL.amber; x.fillRect(110, 0, 3, 124); x.fillRect(143, 0, 3, 124);
  return tex(c);
}
function billEdge(band) {
  const [c, x] = mkCanvas(256, 32);
  for (let y = 0; y < 32; y += 2) { x.fillStyle = (y / 2) % 2 ? '#c4dccb' : '#e8f3eb'; x.fillRect(0, y, 256, 2); }
  if (band) { x.fillStyle = '#fbfaf6'; x.fillRect(110, 0, 36, 32); x.fillStyle = COL.amber; x.fillRect(110, 0, 3, 32); x.fillRect(143, 0, 3, 32); }
  return tex(c);
}
// 牌子：一行是胶囊；带换行的是两行（手机全厅的桌牌：上面桌号，下面小一号写几个人在看），高出来的往上长，底边不动
function pillTexture(text, style) {
  const [line1, line2] = text.split('\n');
  const [, x0] = mkCanvas(8, 8); const px = 40; const font = `700 ${px}px ${FONT}`, font2 = `700 ${Math.round(px * .72)}px ${FONT}`; x0.font = font;
  let tw = x0.measureText(line1).width; if (line2) { x0.font = font2; tw = Math.max(tw, x0.measureText(line2).width); }
  const h1 = Math.ceil(px * 1.75), w = Math.max(56, Math.ceil(tw + px * 1.3)), h = line2 ? Math.ceil(px * 2.75) : h1;
  const [c, x] = mkCanvas(w, h); x.font = font;
  const st = style && style[0] === '#' ? [style, '#ffffff', null] : { normal: ['#ffffff', COL.ink, '#d7dce2'], hover: [COL.ink, '#ffffff', null], top: [COL.amber, '#ffffff', null], empty: ['#ffffff', '#8d939b', '#d7dce2'], amber: [COL.amber, '#ffffff', null], tag: [COL.blue, '#ffffff', null], me: [COL.blue, '#ffffff', null] }[style] || ['#ffffff', COL.ink, '#d7dce2'];
  rr(x, 3, 3, w - 6, h - 6, Math.min((h - 6) / 2, (h1 - 6) / 2)); x.fillStyle = st[0]; x.fill(); if (st[2]) { x.strokeStyle = st[2]; x.lineWidth = 3; x.stroke(); }
  x.fillStyle = st[1]; x.textAlign = 'center'; x.textBaseline = 'middle';
  if (!line2) x.fillText(line1, w / 2, h / 2 + 2);
  else { x.fillText(line1, w / 2, px * .95); x.font = font2; x.globalAlpha = .72; x.fillText(line2, w / 2, px * 2.0); x.globalAlpha = 1; }
  const t = tex(c); t.userData = { w, h, k: h / h1 }; return t;
}
const LABEL_H = .024;
function makeLabel(text, style, h) {
  const tx = pillTexture(text, style);
  const s = new T.Sprite(new T.SpriteMaterial({ map: tx, sizeAttenuation: false, depthTest: false, transparent: true }));
  s.userData.h = h || LABEL_H; s.userData.key = text + '|' + style; fitLabel(s, tx); s.renderOrder = 900; return s;
}
function setLabel(s, text, style) {
  const key = text + '|' + style; if (s.userData.key === key) return; s.userData.key = key;
  s.material.map.dispose(); const tx = pillTexture(text, style); s.material.map = tx; s.material.needsUpdate = true; fitLabel(s, tx);
}
function fitLabel(s, tx) { const k = tx.userData.k || 1, hh = s.userData.h * k; s.scale.set(hh * tx.userData.w / tx.userData.h, hh, 1); s.center.set(.5, .5 / k); }
function dropLabel(s) { scene.remove(s); s.material.map.dispose(); s.material.dispose(); }

// ---------- layout：3×3 九宫格，八张桌围着正中的奖池；手机竖屏和电脑一样 ----------
const TALL = innerWidth / Math.max(1, innerHeight) < .85;
const L = {
  cells: [[-5.2, -5], [0, -5], [5.2, -5], [-5.2, 0], [5.2, 0], [-5.2, 5], [0, 5], [5.2, 5]],
  hw: 10.8, north: -9.7, south: 9.7, AX: [-7.8, -2.6, 2.6, 7.8], AZ: [-7.6, -2.5, 2.5, 7.6],
  me: [0, 8.2], door: [0, -9.2], gate: 7.8,
};
L.pool = [0, 0];

// ---------- tweens (one frame clock for everything) ----------
const tweens = new Set();
function tween(ms, fn, ez) { return new Promise(res => tweens.add({ t: 0, ms: reduceMotion ? Math.min(ms, 150) : Math.max(1, ms), fn, ez: ez || ease, res })); }
const pause = ms => tween(ms, () => {}, linear);
function stepTweens(dt) { for (const tw of tweens) { tw.t += dt * 1000; const k = Math.min(1, tw.t / tw.ms); tw.fn(tw.ez(k), k); if (k >= 1) { tweens.delete(tw); tw.res(); } } }

// ---------- geometry ----------
const BUN_W = .8, BUN_H = .1, BUN_D = .38, PLINTH_H = .32, BUNDLE = 100 / 150, PER_LAYER = 6, MAX_BUN = 150;
const G = {
  blob: new T.CircleGeometry(.38, 16).rotateX(-Math.PI / 2), piece: new T.CylinderGeometry(.066, .066, .04, 18),
  stool: new T.CylinderGeometry(.2, .22, .42, 10), sphere: new T.SphereGeometry(1, 10, 8), ball: new T.SphereGeometry(1, 20, 14), ico: new T.IcosahedronGeometry(1, 0),
  ring: new T.RingGeometry(.068, .09, 28).rotateX(-Math.PI / 2),
  dot: new T.CircleGeometry(.024, 14).rotateX(-Math.PI / 2), capRing: new T.RingGeometry(.072, .086, 28).rotateX(-Math.PI / 2),
  meRing: new T.RingGeometry(.3, .37, 32).rotateX(-Math.PI / 2), bundle: new T.BoxGeometry(BUN_W, BUN_H, BUN_D),
};
function shadowy(o) { o.traverse(m => { if (m.isMesh && m.material !== M.blob) { m.castShadow = true; m.receiveShadow = true; } }); return o; }

// ---------- 一体的橡皮泥小人 ----------
// 头、身子、四肢先写成距离场，用光滑并集揉在一起，再网格化：整个人是一块，没有接缝。
// 骨头：身子、头、两条腿、左臂，右臂是一串 5 节，能像橡皮筋一样拉长，手是末端那一团。
// 所有小人共用这一份网格，各有各的骨头。小人脸朝 +z，右手在 -x 那边。
const FIG = (() => {
  const v = (x, y, z) => new T.Vector3(x, y, z);
  // 第 10 版：瘦一圈；身子前后扁、左右宽，肚子微微往前，脖子处收一道软褶，脚往前伸，一眼看得出朝哪边。脸上什么都没有
  const SL = v(.15, .72, 0), WL = v(.31, .45, .02), HL = v(.322, .405, .03), SR = v(-.15, .72, 0), WR = v(-.31, .45, .02), HR = v(-.322, .405, .03);
  const HIP_L = v(-.088, .36, 0), FOOT_L = v(-.088, .1, 0), HIP_R = v(.088, .36, 0), FOOT_R = v(.088, .1, 0);
  const TOE_L0 = v(-.088, .062, -.008), TOE_L1 = v(-.092, .056, .085), TOE_R0 = v(.088, .062, -.008), TOE_R1 = v(.092, .056, .085);
  const NECK = v(0, .8, 0), HEAD_C = v(0, .98, .015), HEAD_RX = .185, HEAD_RY = .2, HEAD_RZ = .18, HAND_R = .056, T0 = v(0, .43, .018), T1 = v(0, .66, -.004), DEPTH = .8;
  const _a = v(0, 0, 0), _b = v(0, 0, 0), _e = v(0, 0, 0);
  // 两头半径不同的胶囊（近似距离，够网格化用）
  const cap = (p, a, b, ra, rb) => { _a.subVectors(p, a); _b.subVectors(b, a); const h = clamp(_a.dot(_b) / _b.lengthSq(), 0, 1); return _a.addScaledVector(_b, -h).length() - (ra + (rb - ra) * h); };
  const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * .25; };
  // 身子：前后压扁的胶囊；头：略高的椭球
  const torso = p => cap(_e.set(p.x, p.y, p.z / DEPTH), T0, T1, .165, .14) * (1 + DEPTH) / 2;
  const headD = p => { _e.set((p.x - HEAD_C.x) / HEAD_RX, (p.y - HEAD_C.y) / HEAD_RY, (p.z - HEAD_C.z) / HEAD_RZ); return (_e.length() - 1) * HEAD_RZ; };
  const leg = (p, h, f, t0, t1) => smin(cap(p, h, f, .07, .064), cap(p, t0, t1, .056, .054), .045);
  const parts = p => [torso(p), headD(p), leg(p, HIP_L, FOOT_L, TOE_L0, TOE_L1), leg(p, HIP_R, FOOT_R, TOE_R0, TOE_R1),
    smin(cap(p, SL, WL, .05, .04), p.distanceTo(HL) - HAND_R, .04), smin(cap(p, SR, WR, .05, .04), p.distanceTo(HR) - HAND_R, .04)];
  const sdf = p => { const d = parts(p); let x = smin(d[0], d[1], .05); x = smin(x, Math.min(d[2], d[3]), .06); x = smin(x, d[4], .04); return smin(x, d[5], .04); };
  // 网格化：surface nets，每个跨过表面的小格子放一个点，再沿梯度推到表面上
  const H = .022, MIN = v(-.5, -.03, -.27), NX = 47, NY = 60, NZ = 26, F = new Float32Array(NX * NY * NZ), at = (i, j, k) => i + NX * (j + NY * k), P = v(0, 0, 0);
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) F[at(i, j, k)] = sdf(P.set(MIN.x + i * H, MIN.y + j * H, MIN.z + k * H));
  const CN = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]], ED = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cid = (i, j, k) => i + (NX - 1) * (j + (NY - 1) * k), CV = new Int32Array((NX - 1) * (NY - 1) * (NZ - 1)).fill(-1), pos = [];
  for (let k = 0; k < NZ - 1; k++) for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const val = CN.map(c => F[at(i + c[0], j + c[1], k + c[2])]); let neg = 0; for (const x of val) if (x < 0) neg++;
    if (!neg || neg === 8) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [e0, e1] of ED) { const a = val[e0], b = val[e1]; if ((a < 0) === (b < 0)) continue; const t = a / (a - b), c0 = CN[e0], c1 = CN[e1]; sx += c0[0] + (c1[0] - c0[0]) * t; sy += c0[1] + (c1[1] - c0[1]) * t; sz += c0[2] + (c1[2] - c0[2]) * t; n++; }
    CV[cid(i, j, k)] = pos.length / 3; pos.push(MIN.x + (i + sx / n) * H, MIN.y + (j + sy / n) * H, MIN.z + (k + sz / n) * H);
  }
  const idx = [], quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d); };
  for (let k = 1; k < NZ - 1; k++) for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const in0 = F[at(i, j, k)] < 0;
    if (in0 !== (F[at(i + 1, j, k)] < 0)) quad(CV[cid(i, j - 1, k - 1)], CV[cid(i, j, k - 1)], CV[cid(i, j, k)], CV[cid(i, j - 1, k)], !in0);
    if (in0 !== (F[at(i, j + 1, k)] < 0)) quad(CV[cid(i - 1, j, k - 1)], CV[cid(i - 1, j, k)], CV[cid(i, j, k)], CV[cid(i, j, k - 1)], !in0);
    if (in0 !== (F[at(i, j, k + 1)] < 0)) quad(CV[cid(i - 1, j - 1, k)], CV[cid(i, j - 1, k)], CV[cid(i, j, k)], CV[cid(i - 1, j, k)], !in0);
  }
  const nv = pos.length / 3, NOR = new Float32Array(nv * 3), POS = new Float32Array(pos), e = .0015, g = v(0, 0, 0), q = v(0, 0, 0);
  const grad = p => g.set(sdf(q.copy(p).setX(p.x + e)) - sdf(q.copy(p).setX(p.x - e)), sdf(q.copy(p).setY(p.y + e)) - sdf(q.copy(p).setY(p.y - e)), sdf(q.copy(p).setZ(p.z + e)) - sdf(q.copy(p).setZ(p.z - e))).divideScalar(2 * e);
  // 骨头：0 身子 1 头 2 左腿 3 右腿 4 左臂 5–9 右臂一串
  const NB = 10, SI = new Uint16Array(nv * 4), SW = new Float32Array(nv * 4), axR = v(0, 0, 0).subVectors(WR, SR), axL2 = axR.lengthSq(), w = new Float32Array(NB);
  for (let n = 0; n < nv; n++) {
    P.fromArray(POS, n * 3);
    for (let it = 0; it < 4; it++) { const d = sdf(P); grad(P); const l2 = g.lengthSq(); if (l2 < 1e-8) break; P.addScaledVector(g, -d / l2); }
    grad(P).normalize(); P.toArray(POS, n * 3); g.toArray(NOR, n * 3);
    const d = parts(P), dm = Math.min(...d); w.fill(0);
    const r = d.map(x => Math.exp(-(x - dm) / .03));
    w[0] = r[0]; w[1] = r[1]; w[2] = r[2]; w[3] = r[3]; w[4] = r[4];
    const t = _a.subVectors(P, SR).dot(axR) / axL2;
    if (t <= 0) w[5] += r[5]; else if (t >= 1) w[9] += r[5]; else { const f = t * 4, j = Math.floor(f), fr = f - j; w[5 + j] += r[5] * (1 - fr); w[6 + j] += r[5] * fr; }
    const top = [...w.keys()].sort((a, b) => w[b] - w[a]).slice(0, 4), sum = top.reduce((a, b) => a + w[b], 0);
    top.forEach((b, m) => { SI[n * 4 + m] = b; SW[n * 4 + m] = w[b] / sum; });
  }
  // 三角形朝外：和表面法线反着的就翻过来
  const A = v(0, 0, 0), B = v(0, 0, 0), C = v(0, 0, 0), Nf = v(0, 0, 0), Nv = v(0, 0, 0);
  for (let f = 0; f < idx.length; f += 3) {
    A.fromArray(POS, idx[f] * 3); B.fromArray(POS, idx[f + 1] * 3); C.fromArray(POS, idx[f + 2] * 3);
    Nf.crossVectors(B.sub(A), C.sub(A)); Nv.fromArray(NOR, idx[f] * 3).add(q.fromArray(NOR, idx[f + 1] * 3)).add(q.fromArray(NOR, idx[f + 2] * 3));
    if (Nf.dot(Nv) < 0) { const x = idx[f + 1]; idx[f + 1] = idx[f + 2]; idx[f + 2] = x; }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(POS, 3)); geo.setAttribute('normal', new T.BufferAttribute(NOR, 3));
  geo.setAttribute('skinIndex', new T.Uint16BufferAttribute(SI, 4)); geo.setAttribute('skinWeight', new T.Float32BufferAttribute(SW, 4)); geo.setIndex(idx);
  // 骨头的静止姿势和逆矩阵；手臂网格是张开的，摆动作时先往里收 18°，垂下来像原来那样
  const DOWN = v(0, -1, 0), dirR = axR.clone().normalize(), Q0 = new T.Quaternion().setFromUnitVectors(DOWN, dirR), M4 = () => new T.Matrix4();
  const chain = [0, 1, 2, 3, 4].map(j => M4().compose(SR.clone().lerp(WR, j / 4), Q0, v(1, 1, 1)));
  const rest = [M4(), M4().makeTranslation(NECK.x, NECK.y, NECK.z), M4().makeTranslation(HIP_L.x, HIP_L.y, HIP_L.z), M4().makeTranslation(HIP_R.x, HIP_R.y, HIP_R.z), M4().makeTranslation(SL.x, SL.y, SL.z), ...chain];
  const C18 = 18 * Math.PI / 180, rcL = M4().makeRotationZ(-C18), rcR = M4().makeRotationZ(C18);
  const kR = chain.map(m => M4().multiplyMatrices(rcR, M4().makeTranslation(-SR.x, -SR.y, -SR.z)).multiply(m));
  const handLen = WR.distanceTo(HR) + HAND_R, tipR = HR.clone().addScaledVector(dirR, HAND_R).sub(SR).applyMatrix4(rcR);
  return { geo, rest, inv: rest.map(m => m.clone().invert()), rcL, kR, SL, SR, HIP_L, HIP_R, NECK, headTop: HEAD_C.y + HEAD_RY - NECK.y, tipR, handLen, armLen: SR.distanceTo(WR), tris: idx.length / 3 };
})();
const humans = [];
function makeHuman(name) {
  const root = new T.Group(); root.rotation.order = 'YXZ';
  const mat = clay({ transparent: true });
  const pivot = p => { const g = new T.Group(); g.position.copy(p); return g; };
  // 这几个空组只记动作（转多少），每帧照着摆骨头
  const head = pivot(FIG.NECK), armL = pivot(FIG.SL), armR = pivot(FIG.SR), legL = pivot(FIG.HIP_L), legR = pivot(FIG.HIP_R), headTop = new T.Object3D();
  headTop.position.y = FIG.headTop; head.add(headTop);
  const bones = FIG.rest.map(m => { const b = new T.Bone(); b.matrixAutoUpdate = false; b.matrix.copy(m); return b; });
  const body = new T.SkinnedMesh(FIG.geo, mat); body.frustumCulled = false; body.castShadow = true; body.receiveShadow = true;
  root.add(body, ...bones, head, armL, armR, legL, legR);
  body.bind(new T.Skeleton(bones, FIG.inv.map(m => m.clone())), new T.Matrix4());
  const blob = new T.Mesh(G.blob, M.blob); blob.position.y = .006; root.add(blob);
  root.userData = { kind: 'human', level: 1 + Math.floor(Math.random() * 4), name, body, bones, head, headTop, armL, armR, legL, legR, blob, mats: [mat], state: 'stand', phase: Math.random() * 10, walkT: 0, opacity: 1, wantOpacity: 1, point: 0, reach: 0, think: 0, s0: 1 };
  scene.add(root); humans.push(root); return root;
}
// 按那几个空组的转动摆骨头；右臂伸出去拿子时，stepHand 再把那一串骨头沿弧线摆一遍
function poseHuman(f) {
  const u = f.userData, B = u.bones;
  for (const d of [u.head, u.armL, u.armR, u.legL, u.legR]) d.updateMatrix();
  B[1].matrix.copy(u.head.matrix); B[2].matrix.copy(u.legL.matrix); B[3].matrix.copy(u.legR.matrix);
  B[4].matrix.multiplyMatrices(u.armL.matrix, FIG.rcL);
  for (let j = 0; j < 5; j++) B[5 + j].matrix.multiplyMatrices(u.armR.matrix, FIG.kR[j]);
  for (const b of B) b.matrixWorldNeedsUpdate = true;
}
function setState(f, state) {
  const u = f.userData; u.state = state;
  if (u.kind === 'human') { f.position.y = state === 'sit' ? .14 : 0; u.blob.visible = state !== 'sit' && state !== 'fly'; if (state !== 'fly') f.rotation.x = 0; }
}
function animHuman(f, dt, time, now) {
  const u = f.userData, ph = u.phase;
  u.opacity += (u.wantOpacity - u.opacity) * Math.min(1, dt * 10);
  f.visible = u.opacity > .03; if (!f.visible) return;
  u.mats.forEach(m => { m.opacity = u.opacity; m.depthWrite = u.opacity > .97; });
  if (u.state === 'walk') {
    u.walkT += dt * 9; const s = Math.sin(u.walkT);
    u.legL.rotation.x = s * .75; u.legR.rotation.x = -s * .75; u.armL.rotation.set(-s * .7, 0, -.15); u.armR.rotation.set(s * .7, 0, .15);
    f.rotation.z = s * .09; f.position.y = Math.abs(Math.cos(u.walkT)) * .06; u.head.rotation.set(0, 0, 0);
  } else if (u.state === 'sit') {
    const act = u.hand && u.hand.on ? 1 : 0;
    u.reach += (act - u.reach) * Math.min(1, dt * 10);
    u.legL.rotation.x = -1.45; u.legR.rotation.x = -1.45;
    const br = Math.sin(time * 1.6 + ph) * .04, th = u.think ? 1 : 0;
    u.armL.rotation.set(-1.05 + br, 0, -.1); u.armR.rotation.set(lerp(-1.05 - br, -1.9, u.reach), 0, lerp(.1, -.2, u.reach));
    f.rotation.x = u.reach * .2; f.rotation.z = Math.sin(time * .9 + ph) * .02 + th * Math.sin(time * 1.4 + ph) * .04;
    u.head.rotation.set(.32 + th * Math.sin(time * 2.2 + ph) * .08, Math.sin(time * .5 + ph) * .12 + th * Math.sin(time * 1.1 + ph) * .32, 0);
  } else if (u.state === 'fly') {
    u.armL.rotation.set(Math.sin(time * 22) * .9, 0, -1.9); u.armR.rotation.set(-Math.sin(time * 22) * .9, 0, 1.9);
    u.legL.rotation.x = Math.sin(time * 18) * .9; u.legR.rotation.x = -Math.sin(time * 18) * .9;
  } else {
    u.legL.rotation.x = 0; u.legR.rotation.x = 0;
    const sway = Math.sin(time * 1.3 + ph);
    const want = (u.hand && u.hand.on) || (u.pointUntil && now < u.pointUntil) ? 1 : 0;
    u.point += (want - u.point) * Math.min(1, dt * 10);
    f.rotation.z = sway * .035 * (1 - u.point); f.rotation.x = u.point * .12;
    u.armL.rotation.set(Math.sin(time * 1.3 + ph + 1) * .06, 0, -.12 - sway * .03);
    u.armR.rotation.set(lerp(Math.sin(time * 1.3 + ph) * .06, -1.95, u.point), 0, lerp(.12 + sway * .03, -.05, u.point));
    u.head.rotation.set(lerp(.18 + Math.sin(time * .7 + ph) * .05, .42, u.point), Math.sin(time * .45 + ph) * .35 * (1 - u.point), 0);
  }
  // 上面的张开角度是按左右手对调前写的，这里统一翻过来
  u.armL.rotation.z *= -1; u.armR.rotation.z *= -1;
  poseHuman(f);
}

// ---------- 手：右臂能拉长，伸到棋盘上拿子、挪子、指点 ----------
// 棋手的手是白的（真走子）；看棋的人劝的时候手上是自己的颜色。
// 身子让开（淡掉）时手臂照样看得见：近处的人像是从屏幕边上伸手进来。
const ARM_SEG = 22, ARM_RAD = 14, ARM_CAP = 6, ARM_RINGS = ARM_SEG + 1 + ARM_CAP, _sh = V3(), _rest = V3(), _mid = V3(), _tg = V3(), _nn = V3(), _bb = V3(), _pp = V3(), _dir = V3(), _end = V3();
const armMat = clay({ side: T.DoubleSide });
function makeHand() {
  const g = new T.BufferGeometry(), n = ARM_RINGS * ARM_RAD;
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('normal', new T.BufferAttribute(new Float32Array(n * 3), 3));
  const idx = []; for (let i = 0; i < ARM_RINGS - 1; i++) for (let j = 0; j < ARM_RAD; j++) { const a = i * ARM_RAD + j, b = i * ARM_RAD + (j + 1) % ARM_RAD; idx.push(a, a + ARM_RAD, b, b, a + ARM_RAD, b + ARM_RAD); }
  g.setIndex(idx);
  const arm = new T.Mesh(g, armMat); arm.frustumCulled = false; arm.castShadow = true;
  const cap = new T.Mesh(G.ball, armMat);
  arm.visible = cap.visible = false; scene.add(arm, cap);
  return { arm, cap, cur: V3(), target: null, lock: false, on: false, grip: 0, gripWant: 0 };
}
// 一整根：从肩膀沿一条弧线伸出去，越拉越细，到手腕收一点，再鼓成一团手，末端是圆的
function shapeArm(mesh, a, c, b, r0, r1, rH, grip) {
  const P = mesh.geometry.attributes.position, N = mesh.geometry.attributes.normal, pos = P.array, nor = N.array;
  const len = a.distanceTo(b), hs = clamp(.11 / Math.max(.11, len), .06, .5);
  const ring = (i, px, py, pz, r, tx, ty, tz, along) => {
    for (let j = 0; j < ARM_RAD; j++) {
      const th = j / ARM_RAD * Math.PI * 2, cs = Math.cos(th), sn = Math.sin(th), k = (i * ARM_RAD + j) * 3;
      const rx = _nn.x * cs + _bb.x * sn, ry = _nn.y * cs + _bb.y * sn, rz = _nn.z * cs + _bb.z * sn, ca = Math.sqrt(1 - along * along);
      pos[k] = px + rx * r; pos[k + 1] = py + ry * r; pos[k + 2] = pz + rz * r;
      nor[k] = rx * ca + tx * along; nor[k + 1] = ry * ca + ty * along; nor[k + 2] = rz * ca + tz * along;
    }
  };
  for (let i = 0; i <= ARM_SEG; i++) {
    const s = 1 - Math.pow(1 - i / ARM_SEG, 1.6), u = 1 - s; // 手那头取样密一点
    _pp.set(u * u * a.x + 2 * u * s * c.x + s * s * b.x, u * u * a.y + 2 * u * s * c.y + s * s * b.y, u * u * a.z + 2 * u * s * c.z + s * s * b.z);
    _tg.set(2 * u * (c.x - a.x) + 2 * s * (b.x - c.x), 2 * u * (c.y - a.y) + 2 * s * (b.y - c.y), 2 * u * (c.z - a.z) + 2 * s * (b.z - c.z)).normalize();
    _nn.crossVectors(_tg, UP); if (_nn.lengthSq() < 1e-6) _nn.set(1, 0, 0); _nn.normalize(); _bb.crossVectors(_nn, _tg);
    const w = 1 - hs, r = s < w ? lerp(r0, r1, s / w) : r1 + (rH - r1) * Math.sin((s - w) / hs * Math.PI / 2);
    ring(i, _pp.x, _pp.y, _pp.z, r, _tg.x, _tg.y, _tg.z, 0);
  }
  // 末端半个球封口；捏住棋子时手团扁一点、宽一点
  const capL = rH * (1 - .3 * grip), rr = rH * (1 + .12 * grip);
  for (let k = 1; k <= ARM_CAP; k++) {
    const ph = k / ARM_CAP * Math.PI / 2, i = ARM_SEG + k;
    ring(i, b.x + _tg.x * capL * Math.sin(ph), b.y + _tg.y * capL * Math.sin(ph), b.z + _tg.z * capL * Math.sin(ph), rr * Math.cos(ph), _tg.x, _tg.y, _tg.z, Math.sin(ph));
  }
  P.needsUpdate = true; N.needsUpdate = true;
}
// 右臂那一串骨头沿“肩膀 → 手”的弧线摆：前四节按弧长拉长、越往外越细，最后一节是手，不拉长，捏住时扁一点
const _q = new T.Quaternion(), _sc = V3(), _m4 = new T.Matrix4(), _inv = new T.Matrix4(), _hb = V3(), DOWN = V3(0, -1, 0);
function armBones(f, thin, grip) {
  const u = f.userData, B = u.bones, s0 = u.s0 || 1;
  _dir.copy(h_cur(u)).sub(_mid).normalize(); _hb.copy(h_cur(u)).addScaledVector(_dir, -FIG.handLen * s0);
  let len = 0; { let px = _sh.x, py = _sh.y, pz = _sh.z; for (let i = 1; i <= 8; i++) { bez(_sh, _mid, _hb, i / 8, _pp); len += Math.hypot(_pp.x - px, _pp.y - py, _pp.z - pz); px = _pp.x; py = _pp.y; pz = _pp.z; } }
  const sy = len / (FIG.armLen * s0); _inv.copy(f.matrixWorld).invert();
  for (let j = 0; j <= 4; j++) {
    const s = j / 4; bez(_sh, _mid, _hb, s, _pp); bezT(_sh, _mid, _hb, s, _tg);
    _q.setFromUnitVectors(DOWN, _tg);
    const c = j < 4 ? lerp(1, thin, j / 3) : 1 + .1 * grip; _sc.set(c * s0, (j < 4 ? sy : 1 - .15 * grip) * s0, c * s0);
    B[5 + j].matrix.multiplyMatrices(_inv, _m4.compose(_pp, _q, _sc)); B[5 + j].matrixWorldNeedsUpdate = true;
  }
}
const h_cur = u => u.hand.cur;
function bez(a, c, b, s, out) { const u = 1 - s; return out.set(u * u * a.x + 2 * u * s * c.x + s * s * b.x, u * u * a.y + 2 * u * s * c.y + s * s * b.y, u * u * a.z + 2 * u * s * c.z + s * s * b.z); }
function bezT(a, c, b, s, out) { const u = 1 - s; return out.set(2 * u * (c.x - a.x) + 2 * s * (b.x - c.x), 2 * u * (c.y - a.y) + 2 * s * (b.y - c.y), 2 * u * (c.z - a.z) + 2 * s * (b.z - c.z)).normalize(); }
function reach(f, pos, ink, lock) {
  const u = f.userData, h = u.hand || (u.hand = makeHand());
  if (!pos) { h.target = null; h.lock = false; h.gripWant = 0; return h; }
  h.target = (h.target || V3()).copy(pos); h.lock = !!lock; return h;
}
async function arrive(h, ms) { const end = performance.now() + (ms || 500); while (h.target && h.cur.distanceTo(h.target) > .025 && performance.now() < end) await pause(16); }
function stepHand(f, dt) {
  const u = f.userData, h = u.hand; if (!h) return;
  if (u.state === 'walk' || u.state === 'fly') h.target = null;
  if (!h.on && !h.target) return;
  f.updateMatrixWorld(true);
  u.armR.localToWorld(_sh.set(0, 0, 0)); u.armR.localToWorld(_rest.copy(FIG.tipR));
  if (!h.on) { h.on = true; h.cur.copy(_rest); }
  if (h.target) { if (h.lock) h.cur.copy(h.target); else h.cur.lerp(h.target, 1 - Math.exp(-dt * 13)); }
  else { h.cur.lerp(_rest, 1 - Math.exp(-dt * 11)); if (h.cur.distanceTo(_rest) < .035) { h.on = false; h.arm.visible = false; return; } }
  // 身子看得见时，伸出去的就是身子上那条右臂（骨头拉长）；身子让开时才用单独的一根管子
  const tube = u.opacity < .5; h.arm.visible = tube; h.cap.visible = false;
  // 身子让开时，手臂从肩膀再往后延一截，伸出屏幕边，不露出断口
  if (u.opacity < .5) { _dir.copy(_sh).sub(h.cur).setY(0).normalize(); _sh.addScaledVector(_dir, .9); _sh.y += .2; }
  // 拉得越长越细，像橡皮筋；长胳膊横过棋盘时少挡几个子
  const len = _sh.distanceTo(h.cur), thin = clamp(Math.sqrt(.42 / Math.max(.42, len)), .5, 1);
  _mid.copy(_sh).lerp(h.cur, .5); _mid.y += .04 + len * .06;
  h.grip += (h.gripWant - h.grip) * Math.min(1, dt * 16);
  // 手团的最前面停在 cur（棋子靠自己那一边），不盖住棋子
  if (tube) {
    const rH = .046; _dir.copy(h.cur).sub(_mid).normalize(); _end.copy(h.cur).addScaledVector(_dir, -rH * .85);
    shapeArm(h.arm, _sh, _mid, _end, .05 * thin, .038 * thin, rH, h.grip);
  }
  armBones(f, thin, h.grip);
}

// ---------- robots ----------
const bots = [];
// 电脑分 3 档（设计稿 1.4）：服务告诉是几级
function makeBot(tier) {
  const level = tier, top = tier >= 3;
  const root = new T.Group(); root.rotation.order = 'YXZ';
  const base = new T.Mesh(new T.CylinderGeometry(.2, .24, .16, 10), M.dark); base.position.y = .1;
  const neck = new T.Mesh(new T.CylinderGeometry(.06, .06, .14, 6), M.mid); neck.position.y = .24;
  const torso = new T.Mesh(new T.BoxGeometry(.5, .4, .34), M.off); torso.position.y = .5;
  const head = new T.Group(); head.position.y = .9;
  const skull = new T.Mesh(new T.BoxGeometry(.44, .32, .32), M.off);
  const screen = new T.Mesh(new T.PlaneGeometry(.34, .234), new T.MeshBasicMaterial({ map: screenTexture(String(tier), top) })); screen.position.z = .162;
  const ant = new T.Mesh(new T.CylinderGeometry(.012, .012, .2, 5), M.mid); ant.position.y = .25;
  const bulbMat = new T.MeshStandardMaterial({ color: top ? COL.amber : '#d7dbe0', roughness: .5, flatShading: true });
  const bulb = new T.Mesh(new T.SphereGeometry(.045, 8, 6), bulbMat); bulb.position.y = .36;
  head.add(skull, screen, ant, bulb);
  const shR = new T.Mesh(new T.SphereGeometry(.07, 8, 6), M.mid); shR.position.set(.3, .62, 0);
  const shL = shR.clone(); shL.position.x = -.3;
  root.add(base, neck, torso, head, shR, shL); shadowy(root);
  const blob = new T.Mesh(G.blob, M.blob); blob.position.y = .006; root.add(blob);
  root.scale.setScalar(.88 + level * .05);
  root.userData = { kind: 'bot', level, head, bulbMat, top, phase: Math.random() * 10, think: 0, state: 'stand', name: `电脑 ${tier} 级`, tier };
  scene.add(root); bots.push(root); return root;
}
function animBot(b, dt, time) {
  const u = b.userData;
  u.head.rotation.y = Math.sin(time * .6 + u.phase) * .15 + (u.think ? Math.sin(time * 14) * .08 : 0);
  b.position.y = (u.state === 'walk' ? .03 : .015) + Math.sin(time * 2.2 + u.phase) * .015;
  u.bulbMat.emissive.set(u.think && Math.sin(time * 16) > 0 ? COL.amber : '#000000');
}
function removeBot(b) { scene.remove(b); const i = bots.indexOf(b); if (i >= 0) bots.splice(i, 1); }
function shoulderOf(b) { const s = b.scale.x; return V3(b.position.x + .3 * s * Math.cos(b.rotation.y), b.position.y + .62 * s, b.position.z - .3 * s * Math.sin(b.rotation.y)); }
function makeClaw() {
  const g = new T.Group();
  const hub = new T.Mesh(new T.BoxGeometry(.13, .06, .13), M.mid);
  const f1 = new T.Mesh(new T.BoxGeometry(.03, .1, .05), M.dark); f1.position.set(-.055, -.06, 0);
  const f2 = f1.clone(); f2.position.x = .055; g.add(hub, f1, f2);
  const rod = new T.Mesh(new T.CylinderGeometry(.02, .02, 1, 6), M.mid);
  shadowy(g); rod.castShadow = true; g.visible = rod.visible = false; scene.add(g, rod);
  return { g, rod, f1, f2 };
}
const UP = V3(0, 1, 0);
function clawRod(c, from) { const to = c.g.position.clone().add(V3(0, .03, 0)); const d = to.clone().sub(from); const len = Math.max(.01, d.length()); c.rod.position.copy(from).addScaledVector(d, .5); c.rod.scale.set(1, len, 1); c.rod.quaternion.setFromUnitVectors(UP, d.normalize()); }

// ---------- hall ----------
const hitTables = [], hallLabels = [];
function buildHall() {
  const ground = new T.Mesh(new T.PlaneGeometry(260, 260), M.floor); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const W = L.hw * 2, Dz = L.south - L.north, cz = (L.north + L.south) / 2;
  const hall = new T.Mesh(new T.PlaneGeometry(W, Dz), M.hall); hall.rotation.x = -Math.PI / 2; hall.position.set(0, .004, cz); hall.receiveShadow = true; scene.add(hall);
  const pts = [], nx = Math.round(W / 1.8), nz = Math.round(Dz / 1.9);
  for (let i = 0; i <= nx; i++) { const x = -L.hw + i * W / nx; pts.push(x, .008, L.north, x, .008, L.south); }
  for (let i = 0; i <= nz; i++) { const z = L.north + i * Dz / nz; pts.push(-L.hw, .008, z, L.hw, .008, z); }
  const lg = new T.BufferGeometry(); lg.setAttribute('position', new T.Float32BufferAttribute(pts, 3)); scene.add(new T.LineSegments(lg, M.line));
  const box = (w, h, d, x, z, mat, y) => { const m = new T.Mesh(new T.BoxGeometry(w, h, d), mat || M.white); m.position.set(x, (y || 0) + h / 2, z); shadowy(m); scene.add(m); return m; };
  box(W + .6, .5, .3, 0, L.north - .15); box(.3, .5, Dz, -L.hw - .15, cz); box(.3, .5, Dz, L.hw + .15, cz);
  const g2 = L.gate / 2;
  [[-L.hw - .15, L.north - .15], [L.hw + .15, L.north - .15], [-L.hw - .15, cz], [L.hw + .15, cz], [-L.hw - .15, L.south], [L.hw + .15, L.south], [-g2, L.north - .15], [g2, L.north - .15]].forEach(([x, z]) => box(.6, 2.6, .6, x, z));
  box(L.gate + .6, .4, .7, 0, L.north - .15, M.white, 2.6);
  // 远处的白模块
  for (let i = 0; i < 16; i++) { const h = rand(2, 11); const m = box(rand(1.5, 5), h, rand(1.5, 5), rand(-34, 34), rand(L.north - 21, L.north - 6), i % 3 ? M.white : M.off); m.rotation.y = rand(-.3, .3); }
  for (let i = 0; i < 6; i++) { const r = rand(1, 2.4), h = rand(3, 9); const m = new T.Mesh(new T.CylinderGeometry(r, r, h, 10), M.white); m.position.set(rand(-30, 30), h / 2, rand(L.north - 19, L.north - 7)); shadowy(m); scene.add(m); }
  // 白色的盆栽
  [[-L.hw + .6, L.north + .6], [L.hw - .6, L.north + .6], [-L.hw + .6, L.south - .7], [L.hw - .6, L.south - .7]].forEach(([x, z]) => {
    const pot = new T.Mesh(new T.CylinderGeometry(.32, .24, .5, 8), M.off); pot.position.set(x, .25, z);
    const b1 = new T.Mesh(G.ico, M.white); b1.scale.setScalar(.55); b1.position.set(x, .95, z);
    const b2 = new T.Mesh(G.ico, M.white); b2.scale.setScalar(.38); b2.position.set(x + .25, 1.35, z + .1);
    [pot, b1, b2].forEach(m => { shadowy(m); scene.add(m); });
  });
}

// ---------- 奖池：开放时整个奖池码在台子上，谁赢了就从上面拿走；发完就结束 ----------
// 小样里奖池 100，已经发出去一些。真做时每盘开局先把这盘最多能拿的留出来（heldPool），留不出来就开不了新的一盘
let pool = 0; // 奖池余额（最小单位），服务的大厅摘要给
const bundles = []; let poolLabel = null, dropAt = 0;
function slot(i) {
  const layer = Math.floor(i / PER_LAYER), k = i % PER_LAYER, rot = layer % 2 === 1;
  const a = (k % 2 - .5) * BUN_W * 1.03, b = (Math.floor(k / 2) - 1) * BUN_D * 1.05;
  const jx = (hash(i) - .5) * .035, jz = (hash(i + 99) - .5) * .035, jr = (hash(i + 7) - .5) * .09;
  return { x: L.pool[0] + (rot ? b : a) + jx, y: PLINTH_H + BUN_H / 2 + layer * BUN_H * 1.01, z: L.pool[1] + (rot ? a : b) + jz, ry: (rot ? Math.PI / 2 : 0) + jr };
}
const stackTarget = () => Math.min(MAX_BUN, Math.ceil(MAX_BUN * pool / Math.max(1, NET.room ? NET.room.pool : 1) - 1e-6));
const stackTop = () => PLINTH_H + Math.ceil(bundles.length / PER_LAYER) * BUN_H * 1.01;
function newBundleMesh() { const m = new T.Mesh(G.bundle, M.bill); m.castShadow = true; m.receiveShadow = true; scene.add(m); return m; }
function addBundle(anim) {
  const i = bundles.length, s = slot(i), m = newBundleMesh();
  m.position.set(s.x, s.y, s.z); m.rotation.y = s.ry; bundles.push(m);
  if (anim && !reduceMotion) {
    const y1 = s.y, y0 = y1 + 1.5, r0 = s.ry + rand(-.5, .5);
    m.position.y = y0; m.rotation.y = r0;
    tween(430, k => { m.position.y = lerp(y0, y1, k * k); m.rotation.y = lerp(r0, s.ry, k); }, linear).then(() => {
      m.position.y = y1; m.rotation.y = s.ry;
      tween(170, k => { const q = Math.sin(k * Math.PI); m.scale.set(1 + q * .06, 1 - q * .28, 1 + q * .06); }, linear).then(() => m.scale.set(1, 1, 1));
    });
  }
}
function syncStack(now) {
  const n = stackTarget();
  if (bundles.length < n && now > dropAt) { dropAt = now + 120; addBundle(true); }
  else if (bundles.length > n + 1 && now > dropAt) { dropAt = now + 80; const m = bundles.pop(); tween(240, k => m.scale.setScalar(Math.max(.01, 1 - k))).then(() => scene.remove(m)); }
}
function buildPool() {
  const [px, pz] = L.pool;
  M.bill = [std('#ffffff', { map: billEdge(false), flatShading: false }), null, std('#ffffff', { map: billTexture(), flatShading: false, roughness: .75 }), null, std('#ffffff', { map: billEdge(true), flatShading: false }), null];
  M.bill[1] = M.bill[0]; M.bill[3] = M.bill[0]; M.bill[5] = M.bill[4];
  const plinth = new T.Mesh(new T.CylinderGeometry(1.25, 1.36, PLINTH_H, 18), M.white); plinth.position.set(px, PLINTH_H / 2, pz);
  const step = new T.Mesh(new T.CylinderGeometry(1.55, 1.6, .08, 18), M.off); step.position.set(px, .04, pz);
  shadowy(plinth); shadowy(step); scene.add(plinth, step);
  poolLabel = makeLabel('奖池', 'normal', .026); scene.add(poolLabel); hallLabels.push(poolLabel);
  for (let i = 0, n = stackTarget(); i < n; i++) addBundle(false);
}
// 拿走最上面的 n 沓，一沓接一沓画弧线飞向 target()，到了就收进去
function payFly(target) { return flyBundles(Math.max(0, bundles.length - stackTarget()), target); }
async function flyBundles(n, target) {
  const take = bundles.splice(Math.max(0, bundles.length - n)).reverse();
  if (!take.length) { const s = slot(bundles.length), m = newBundleMesh(); m.position.set(s.x, s.y, s.z); m.rotation.y = s.ry; take.push(m); }
  await Promise.all(take.map(async (m, i) => {
    await pause(i * 60);
    const from = m.position.clone(), r0 = m.rotation.y;
    await tween(820, k => { const to = target(), h = 1.2 + from.distanceTo(to) * .12; m.position.lerpVectors(from, to, k); m.position.y = lerp(from.y, to.y, k) + Math.sin(k * Math.PI) * h; m.rotation.y = r0 + k * 2.4; m.rotation.x = Math.sin(k * Math.PI) * .7; m.scale.setScalar(lerp(1, .35, k * k)); }, linear);
    scene.remove(m);
  }));
}
// 赢的人要是正好被藏着（看桌时近处那一方），就飞到棋盘靠自己这一边
const hiddenNear = f => view.mode === 'table' && !!view.table && (view.table.redFig === f || view.table.blackFig === f) && f.userData.opacity < .5;
const payTarget = f => () => (hiddenNear(f) ? V3(view.table.x + Math.sin(goal.yaw) * (BH / 2), PIECE_Y + .12, view.table.z + Math.cos(goal.yaw) * (BH / 2)) : f.position.clone().add(V3(0, .85, 0)));
function popAt(f) {
  if (hiddenNear(f)) return;
  const s0 = f.userData.s0 || 1;
  tween(320, k => { const q = Math.sin(k * Math.PI); f.scale.set(s0 * (1 + q * .08), s0 * (1 + q * .14), s0 * (1 + q * .08)); }, linear).then(() => f.scale.setScalar(s0));
}

// ---------- tables ----------
// 看棋的人站在四角和两侧；两侧正中留给排队的（红方的队在红方右手边，黑方的在黑方右手边）
// 狗头军师围着桌子站，不排队，哪有空站哪。和电脑下时大家都帮红方，先站红方那边，站满了再站到另一边
const SPOTS = { r1: [1.32, .62], r2: [1.32, -.08], r3: [1.32, -.78], r4: [1.92, .28], r5: [1.92, -.45], r6: [.98, 1.45],
  b1: [-1.32, -.62], b2: [-1.32, .08], b3: [-1.32, .78], b4: [-1.92, -.28], b5: [-1.92, .45], b6: [-.98, -1.45] };
const SPOT_ORDER = ['r1', 'b1', 'r2', 'b2', 'r6', 'b6', 'r3', 'b3', 'r4', 'b4', 'r5', 'b5'];
const spotSide = k => k[0];
// 桌子按服务给的张数摆（1–8 张），坐的人、看的人都照服务的状态来
let boardTex, boardTexDim;
const pieceMats = {};
const topMat = (side, id) => pieceMats[side + (id || '_')] || (pieceMats[side + (id || '_')] = new T.MeshStandardMaterial({ map: pieceTexture(side, id), roughness: .7 }));
const tables = [];
// 桌子横着摆：全厅里每张桌红方坐西边、黑方坐东边，从全厅看过去就是横着坐的，点开一张桌不用转镜头。
// 下面的坐标先按桌子自己的方向算（红方在 +z 那头），再用 tw 转到全厅里；tl 反过来
const TURN = -Math.PI / 2, cT = Math.cos(TURN), sT = Math.sin(TURN);
const tw = (t, lx, y, lz) => V3(t.x + lx * cT + lz * sT, y, t.z - lx * sT + lz * cT);
const tl = (t, p) => { const dx = p.x - t.x, dz = p.z - t.z; return { x: dx * cT - dz * sT, z: dx * sT + dz * cT }; };
const bpos = (t, f, r, y) => tw(t, (f - 4) * S, y == null ? PIECE_Y : y, (4.5 - r) * S);
const spotPos = (t, k) => tw(t, SPOTS[k][0], 0, SPOTS[k][1]);
// 吃掉的子缩小一点，在棋盘左右两条长边外各排一列：红方吃的在红方右手边（从红方那头排起），黑方的在黑方右手边
const TABLE_Y = .73, CAP_S = .72, CAP_X = BW / 2 + .066 * CAP_S + .012, CAP_STEP = .09, TOP_W = 2 * (CAP_X + .066 * CAP_S + .045), TOP_D = BH + .1, SEAT_Z = TOP_D / 2 + .24, BOT_Z = TOP_D / 2 + .3;
const redSeat = t => tw(t, 0, .14, SEAT_Z);
const blackSeat = t => tw(t, 0, .14, -SEAT_Z);
// 坐下时脸朝棋盘
const seatYaw = sd => (sd === 'r' ? Math.PI : 0) + TURN;
const figOf = (t, side) => (side === 'r' ? t.redFig : t.blackFig);
function makeTable(t) {
  const g = new T.Group(); g.position.set(t.x, 0, t.z); g.rotation.y = TURN;
  // 桌面只比棋盘宽出两边各一列吃掉的子，前后留一道边
  const top = new T.Mesh(new T.BoxGeometry(TOP_W, .07, TOP_D), [M.edge, M.edge, M.table, M.edge, M.edge, M.edge]); top.position.y = .695;
  const apron = new T.Mesh(new T.BoxGeometry(TOP_W - .2, .1, TOP_D - .2), M.tableLeg); apron.position.y = .61;
  g.add(top, apron);
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => { const l = new T.Mesh(new T.BoxGeometry(.09, .6, .09), M.tableLeg); l.position.set(a * (TOP_W / 2 - .12), .3, b * (TOP_D / 2 - .12)); g.add(l); });
  // 棋盘不要高光：俯视时太阳的反光会把米灰的棋盘照成一片白
  t.boardMat = new T.MeshLambertMaterial({ map: t.mode === 'empty' ? boardTexDim : boardTex });
  const board = new T.Mesh(new T.BoxGeometry(BW, .016, BH), [M.boardSide, M.boardSide, t.boardMat, M.boardSide, M.boardSide, M.boardSide]); board.position.y = BOARD_Y - .008;
  g.add(board);
  t.stoolR = new T.Mesh(G.stool, M.leg); t.stoolR.position.set(0, .21, SEAT_Z);
  t.stoolB = new T.Mesh(G.stool, M.leg); t.stoolB.position.set(0, .21, -SEAT_Z);
  g.add(t.stoolR, t.stoolB); shadowy(g); board.castShadow = false;
  const tb = new T.Mesh(G.blob, M.blob); tb.scale.set(2.7, 1, 2.6); tb.position.y = .005; g.add(tb);
  for (const z of [SEAT_Z, -SEAT_Z]) { const sb = new T.Mesh(G.blob, M.blob); sb.scale.setScalar(.7); sb.position.set(0, .006, z); g.add(sb); }
  // 点桌子的范围：桌子、凳子和围着的人都算（一个看不见的盒子），桌牌也算；都没点中时，按点到的那一格地面算
  // 盒子不高：太高了会在镜头里挡住后面那张桌前面的地，点那里就会算成前面这张
  const hb = new T.Mesh(new T.BoxGeometry(3.0, 1.1, 3.7), new T.MeshBasicMaterial({ visible: false })); hb.position.y = .55; g.add(hb);
  scene.add(g); t.group = g; for (const m of [top, board, hb]) { m.userData.table = t; hitTables.push(m); }
  t.label = makeLabel(' ', 'normal'); t.label.position.set(t.x, 2.05, t.z - .2); scene.add(t.label); t.label.userData.table = t; hitTables.push(t.label);
}
function tableLabelText(t) {
  const no = D.portrait ? `${t.no} 号桌\n` : `${t.no} 号桌 · `;
  if (t.mode === 'empty') return [`${no}空桌`, 'empty'];
  if (t === lockT) return [`${no}当前所在`, 'me'];
  if (vacantOf(t)) return [`${no}座位空着，可以接着下`, 'empty'];
  const n = t.watchers || 0;
  return [`${no}${n ? `${n} 人观战` : '无人观战'}`, 'normal'];
}
// 对局中空出来的座位（'r'、'b'）：这局暂停，桌边的人坐下接着下；没有是 null
function vacantOf(t) {
  if (t.view) return t.view.vacant == null || t.view.result ? null : t.view.vacant === 0 ? 'r' : 'b';
  const s = t.sum; if (!s || !s.playing) return null;
  return !s.seats[0] && s.seats[1] ? 'r' : !s.seats[1] && s.seats[0] ? 'b' : null;
}
// 鼠标悬停时桌牌后面加一句「点一下过去」；手指按着时只变深色，不加字
function refreshLabel(t) { const [txt, st] = tableLabelText(t); setLabel(t.label, t === hoverT && !hoverTouch ? txt + (t === lockT ? ' · 点击返回' : t.mode === 'empty' ? ' · 点击入座' : ' · 点击前往') : txt, t === hoverT ? 'hover' : st); }

// ---------- 棋子：照服务给的局面串摆（公开的局面，扣着的子是 x）；能走哪些格子用服务那份规则（rules.js）算 ----------
const onB = (f, r) => f >= 0 && f <= 8 && r >= 0 && r <= 9;
function pieceAt(t, f, r) { return t.pieces.find(p => !p.captured && p.f === f && p.r === r); }
// 扣着的子在谁那半边就谁走；翻开以后按真正的颜色
const who = p => (p.revealed ? p.side : p.half);
const KC = 'KABNRCP';
function movesOf(t, p) {
  if (!t.posObj || !t.legal) return [];
  const from = sq(p.f, p.r);
  return t.legal.filter(m => m.from === from).map(m => { const f = fileOf(m.to), r = rankOf(m.to), q = pieceAt(t, f, r); return q ? { p, f, r, cap: q } : { p, f, r }; });
}
// 吃掉的子：服务的走子记录里写着（吃红兵、吃暗子（红兵））
const KIND_OF = { 帅: 'K', 将: 'K', 仕: 'A', 士: 'A', 相: 'B', 象: 'B', 马: 'N', 车: 'R', 炮: 'C', 兵: 'P', 卒: 'P' };
function parseCap(text) { const m = /吃(?:暗子（)?(红|黑)(帅|将|仕|士|相|象|马|车|炮|兵|卒)/.exec(text || ''); return m ? { side: m[1] === '红' ? 'r' : 'b', id: KIND_OF[m[2]] } : null; }
const capturesOf = log => (log || []).map((x, i) => { const c = parseCap(x); return c ? Object.assign(c, { by: i % 2 ? 'b' : 'r' }) : null; }).filter(Boolean);
// 吃掉的子摆在吃的人那一边（不管什么颜色），看得出是谁吃的；吃到自己的子，自己那边就摆着自己的颜色
function capturedSlot(t, by, i) { const s = by === 'r' ? 1 : -1, k = i % 16, layer = Math.floor(i / 16); return tw(t, s * CAP_X, TABLE_Y + .04 * CAP_S / 2 + .001 + layer * .03, s * (BH / 2 - .055 - k * CAP_STEP)); }
// 棋子上的字朝着镜头：看着的这一桌跟着镜头慢慢转，一直是正的；别的桌朝南（全厅镜头的方向）
let turnT = null;
const pieceYaw = t => Math.PI / 2 + (t === turnT ? cam.yaw : 0);
function makePiece(t, p) { const m = new T.Mesh(G.piece, [M.pieceSide, topMat(p.revealed ? p.side : 'x', p.revealed ? p.real : null), M.pieceSide]); m.rotation.y = pieceYaw(t); m.receiveShadow = true; return m; }
function setFace(p) { p.mesh.material[1] = topMat(p.revealed ? p.side : 'x', p.revealed ? p.real : null); }
function faceSouth(t) { for (const p of t.pieces) p.mesh.rotation.y = Math.PI / 2; }
function stepTurn() {
  if (lockT && lockT !== turnT) { if (turnT) faceSouth(turnT); turnT = lockT; }
  if (!turnT) return;
  const y = Math.PI / 2 + cam.yaw; for (const p of turnT.pieces) p.mesh.rotation.y = y;
  if (!lockT && Math.abs(lerpAngle(cam.yaw, 0, 1) - cam.yaw) < .004) { faceSouth(turnT); turnT = null; }
}
function charPiece(ch, s) {
  const f = fileOf(s), r = rankOf(s), half = r <= 4 ? 'r' : 'b';
  if (ch === 'x') return { side: null, half, home: KC[homeKind(s)], real: null, revealed: false, f, r, captured: false };
  const up = ch === ch.toUpperCase();
  return { side: up ? 'r' : 'b', half, home: ch.toUpperCase(), real: ch.toUpperCase(), revealed: true, f, r, captured: false };
}
function setPos(t, line) { t.posLine = line || null; t.posObj = line ? Pos.fromLine(line) : null; t.legal = t.posObj ? t.posObj.legalMoves() : []; t.turn = t.posObj && t.posObj.stm === 1 ? 'b' : 'r'; }
// 整盘照局面串重摆（开局、跳了好几步、对不上的时候）；吃掉的子按走子记录摆在吃的人那一边
function setPieces(t, line, log) {
  (t.pieces || []).forEach(p => scene.remove(p.mesh)); t.pieces = [];
  setPos(t, line); if (!t.posObj) return;
  const board = line.split(' ')[0];
  for (let s = 0; s < 90; s++) if (board[s] !== '.') t.pieces.push(charPiece(board[s], s));
  for (const c of capturesOf(log)) t.pieces.push({ side: c.side, half: c.side, home: c.id, real: c.id, revealed: true, f: -9, r: -9, captured: true, by: c.by });
  const cc = { r: 0, b: 0 };
  for (const p of t.pieces) { p.mesh = makePiece(t, p); p.mesh.position.copy(p.captured ? capturedSlot(t, p.by, cc[p.by]++) : bpos(t, p.f, p.r)); if (p.captured) p.mesh.scale.setScalar(CAP_S); scene.add(p.mesh); }
}
const pieceChar = p => (p.revealed ? (p.side === 'r' ? p.real : p.real.toLowerCase()) : 'x');
function sameBoard(t, line) { const board = line.split(' ')[0]; for (let s = 0; s < 90; s++) { const p = pieceAt(t, fileOf(s), rankOf(s)); if ((p ? pieceChar(p) : '.') !== board[s]) return false; } return true; }

// ---------- effects ----------
function flash(op) { if (reduceMotion) return; const el = $('flash'); el.style.transition = 'none'; el.style.opacity = op; requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = 'opacity .55s ease-out'; el.style.opacity = 0; })); }
function puff(pos, n, color, size) {
  for (let i = 0; i < (n || 7); i++) {
    const mat = std(color || '#c7ccd3', { transparent: true, opacity: .9 }); const m = new T.Mesh(G.ico, mat); const s0 = (size || 1) * rand(.07, .13);
    const st = pos.clone().add(V3(rand(-.15, .15), rand(-.05, .1), rand(-.15, .15))); const v = V3(rand(-.4, .4), rand(.4, 1), rand(-.4, .4)).multiplyScalar(size || 1);
    m.position.copy(st); m.scale.setScalar(s0); m.rotation.set(rand(0, 3), rand(0, 3), 0); scene.add(m);
    tween(rand(900, 1400), k => { m.position.copy(st).addScaledVector(v, k); m.scale.setScalar(s0 * (1 + 2 * k)); mat.opacity = .9 * (1 - k); }, easeOut).then(() => { scene.remove(m); mat.dispose(); });
  }
}
function splash(pos, color, big, sz) {
  const mat = new T.MeshBasicMaterial({ color: color || COL.blue, transparent: true, opacity: .6, depthWrite: false });
  const m = new T.Mesh(new T.RingGeometry(.12, .2, 28).rotateX(-Math.PI / 2), mat); m.position.copy(pos); if (sz) m.geometry.scale(sz, 1, sz); scene.add(m);
  tween(big ? 900 : 600, k => { m.scale.setScalar(1 + (big ? 6 : 3) * k); mat.opacity = .6 * (1 - k); }, easeOut).then(() => { scene.remove(m); m.geometry.dispose(); mat.dispose(); });
}
function floatText(pos, text, style, ms) {
  const s = makeLabel(text, style || 'amber', .034); s.position.copy(pos); scene.add(s);
  const y0 = pos.y;
  return tween(ms || 1800, k => { s.position.y = y0 + k * .5; s.material.opacity = k < .7 ? 1 : 1 - (k - .7) / .3; }, easeOut).then(() => dropLabel(s));
}
function followLabel(fig, text, style, ms) {
  const s = makeLabel(text, style || 'amber', .034); scene.add(s);
  const place = () => s.position.copy(fig.position).add(V3(0, 1.75, 0)); place();
  return tween(ms || 2400, place, linear).then(() => tween(400, k => { place(); s.material.opacity = 1 - k; })).then(() => dropLabel(s));
}

// ---------- piece moves：电脑用机械臂；人用能拉长的手 ----------
async function clawMove(t, p, to, b) {
  b = b || t.blackFig; const c = t.claw || (t.claw = makeClaw());
  const from = p.mesh.position.clone(), sh = shoulderOf(b); const above = from.clone().add(V3(0, .12, 0));
  c.g.visible = c.rod.visible = true; c.g.position.copy(sh); clawRod(c, sh);
  await tween(300, k => { c.g.position.lerpVectors(sh, above, k); clawRod(c, shoulderOf(b)); c.f1.position.x = -.07; c.f2.position.x = .07; });
  c.f1.position.x = -.05; c.f2.position.x = .05;
  await tween(420, k => { p.mesh.position.lerpVectors(from, to, k); p.mesh.position.y = to.y + Math.sin(k * Math.PI) * .2; c.g.position.copy(p.mesh.position).add(V3(0, .1, 0)); clawRod(c, shoulderOf(b)); });
  const end = c.g.position.clone(); c.f1.position.x = -.07; c.f2.position.x = .07;
  await tween(280, k => { c.g.position.lerpVectors(end, shoulderOf(b), k); clawRod(c, shoulderOf(b)); });
  c.g.visible = c.rod.visible = false;
}
function capture(t, q, by) {
  q.captured = true; q.by = by; if (!q.revealed) { q.revealed = true; setFace(q); }
  const n = t.pieces.filter(p => p.captured && p.by === by).length - 1; const from = q.mesh.position.clone(), to = capturedSlot(t, by, n);
  puff(from.clone().setY(PIECE_Y + .05), 4, '#d6dadf', .35);
  tween(520, k => { q.mesh.position.lerpVectors(from, to, k); q.mesh.position.y = to.y + Math.sin(k * Math.PI) * .3; q.mesh.scale.setScalar(lerp(1, CAP_S, k)); });
}
async function flip(p) { let sw = false; const y0 = p.mesh.position.y; await tween(260, k => { p.mesh.scale.x = Math.max(.02, Math.abs(1 - 2 * k)); p.mesh.position.y = y0 + Math.sin(k * Math.PI) * .07; if (!sw && k >= .5) { sw = true; setFace(p); } }, linear); p.mesh.scale.x = 1; p.mesh.position.y = y0; }
// 手捏在棋子靠自己的那一边，不盖住字
const gripAt = (f, p, lift) => { const d = V3(f.position.x - p.x, 0, f.position.z - p.z).normalize(); return p.clone().addScaledVector(d, .088).add(V3(0, .028 + (lift || 0), 0)); };
// 人走子：手伸过去、捏住、提起来、挪到落点、放下、松手、收回。吃子在放下的那一下。
async function armMove(t, fig, p, to, land, hesitate) {
  if (hesitate) for (const q of hesitate) { reach(fig, gripAt(fig, q.mesh.position, .07), COL.white); await pause(rand(300, 480)); }
  const from = p.mesh.position.clone();
  const h = reach(fig, gripAt(fig, from), COL.white); await arrive(h, 560);
  h.gripWant = 1; await pause(90); h.lock = true;
  const lifted = from.clone().setY(PIECE_Y + .07), dest = to.clone().setY(PIECE_Y + .07), dist = from.distanceTo(to);
  await tween(120, k => { p.mesh.position.lerpVectors(from, lifted, k); h.target.copy(gripAt(fig, p.mesh.position)); });
  await tween(260 + dist * 280, k => { p.mesh.position.lerpVectors(lifted, dest, k); p.mesh.position.y += Math.sin(k * Math.PI) * (.04 + dist * .06); h.target.copy(gripAt(fig, p.mesh.position)); });
  if (land) land();
  await tween(110, k => { p.mesh.position.lerpVectors(dest, to, k); h.target.copy(gripAt(fig, p.mesh.position)); });
  h.gripWant = 0; h.lock = false; await pause(70); reach(fig, null);
}
// 服务给了新局面：正好多走了一步就播动画（人用手，电脑用机械臂，远处的桌直接挪），别的情况直接重摆。一桌的动画排着队一个一个播
// 落后不止一步（后面还排着）、页面在后台、刚重连：不播动画，直接摆成最新局面
function syncBoard(t, line, last, log, ply) {
  t.qn = (t.qn || 0) + 1;
  t.q = (t.q || Promise.resolve()).then(() => applyBoard(t, line, last, log, ply)).catch(e => { console.error(e); t.moving = false; setPieces(t, line, t.log); refreshBoard(t); }).finally(() => { t.qn--; });
}
async function applyBoard(t, line, last, log, ply) {
  if (log) t.log = log;
  const quick = t.snap || t.qn > 1 || document.hidden; t.snap = false;
  if (line === t.posLine && ply === t.ply) return;
  const prev = t.ply; t.ply = ply;
  const p = !quick && last && line && t.posObj && prev != null && ply === prev + 1 ? pieceAt(t, fileOf(last.from), rankOf(last.from)) : null;
  if (!p) { t.expect = null; setPieces(t, line, t.log); refreshBoard(t); return; }
  const f1 = fileOf(last.to), r1 = rankOf(last.to), cap = pieceAt(t, f1, r1), mover = who(p), board = line.split(' ')[0];
  const c = cap && !cap.revealed ? parseCap(log && log[log.length - 1]) : null;
  if (c) { cap.side = c.side; cap.real = c.id; }
  const fig = figOf(t, mover), to = bpos(t, f1, r1), near = shown(t);
  // 吃子：看得清的放到吃的人那一边；远处的桌不知道扣着的子是什么，直接拿走
  const mine = t.expect && t.expect.from === last.from && t.expect.to === last.to;
  const land = () => { if (near) { if (cap) SND.capture(); else if (!mine) SND.place(); } if (!cap) return; if (cap.revealed || cap.real) capture(t, cap, mover); else { cap.captured = true; cap.by = mover; puff(cap.mesh.position.clone(), 3, '#d6dadf', .3); scene.remove(cap.mesh); } };
  t.moving = true;
  try {
    if (mine) land(); // 自己走的：子已经放到落点了
    else if (near && fig && fig.userData.kind === 'bot') { fig.userData.think = 0; land(); await clawMove(t, p, to, fig); }
    else if (near && fig && fig.userData.kind === 'human') await armMove(t, fig, p, to, land, null);
    else { land(); const from = p.mesh.position.clone(); await tween(near ? 360 : 300, k => { p.mesh.position.lerpVectors(from, to, k); p.mesh.position.y = to.y + Math.sin(k * Math.PI) * .16; }); }
    p.mesh.position.copy(to); p.f = f1; p.r = r1;
    if (!p.revealed) {
      const ch = board[last.to]; p.side = ch === ch.toUpperCase() ? 'r' : 'b'; p.real = ch.toUpperCase(); p.revealed = true; p.flipBy = mover;
      // 暗子翻开是对方的颜色，当场归对方：下棋的人说一句，免得下一步以为子走不动
      if (t === myTable && p.side !== mover) {
        const got = `${sideName(p.side)[0]}${CH[p.side][p.real]}`;
        if (mover === mySide) feed(`你的暗${CH[mover][p.home]}翻开是${got}，归${sideName(p.side)}`, 'me');
        else feed(`对方的暗${CH[mover][p.home]}翻开是${got}，归你`, 'me');
      }
      if (near) SND.flip();
      await flip(p);
    }
  } finally { t.moving = false; t.expect = null; }
  setPos(t, line);
  if (!sameBoard(t, line)) setPieces(t, line, t.log);
  refreshBoard(t);
}
// 局面换了：能走的格子、方案卡片、停靠条跟着重画
function refreshBoard(t) { if (t === myTable) { clearDots(); selected = null; legal = []; } propsDirty = true; if (t === view.table) { logDirty = true; renderSheet(true); } refreshLabel(t); }
const shown = t => t === view.table || t === myTable;
const nameOf = f => (f === me ? '你' : f ? f.userData.name : '');
// 走子记录：按象棋记法（红方用一二三，黑方用１２３），扣着的子按它站的位置记，前面加“暗”
const NUM_R = '〇一二三四五六七八九', NUM_B = '０１２３４５６７８９';
function notate(side, type, dark, f0, r0, f1, r1) {
  const file = f => (side === 'r' ? 9 - f : f + 1), n = k => (side === 'r' ? NUM_R : NUM_B)[k], fwd = side === 'r' ? r1 - r0 : r0 - r1;
  const act = f0 !== f1 && fwd === 0 ? '平' : fwd > 0 ? '进' : '退', straight = 'RCPK'.includes(type);
  return (dark ? '暗' : '') + CH[side][type] + n(file(f0)) + act + n(straight && f0 === f1 ? Math.abs(fwd) : file(f1));
}

// ---------- 行棋方案：只有箭头（路线），所有人都看得到。一人一个颜色 ----------
// 只能给轮到的那一边、照规矩能走的步提；一人同时一个；这一边走了，方案就清掉（被走的那个亮一下再收）。
// 刚提的或者有人跟着提时，箭头清楚 3.5 秒，然后淡到几乎看不见，不挡棋盘；点下面的方案按钮时再亮起来。
const marks = [], MARK_TTL = 3500, GHOST = .12;
let markSeq = 0;
function arrowGeo(len, w) { const hl = Math.min(.1, len * .45), hw = w * 2.2; const s = new T.Shape(); s.moveTo(0, -w * .5); s.lineTo(len - hl, -w * .5); s.lineTo(len - hl, -hw); s.lineTo(len, 0); s.lineTo(len - hl, hw); s.lineTo(len - hl, w * .5); s.lineTo(0, w * .5); s.closePath(); return new T.ShapeGeometry(s).rotateX(-Math.PI / 2); }
// 系统口吻（作者 2026-11-25 定，设计稿 3.14）：名字不加 @；句子里名字前后空一格，「你」不空（feed 里统一收拾空格）
const atn = n => n;
const atOwners = o => { const a = [...o]; if (a.includes('你')) return a.length > 1 ? `你和另外 ${a.length - 1} 人` : '你'; return atn(a[0]) + (a.length > 1 ? ` 等 ${a.length} 人` : ''); };
function ownersText(set) { const a = [...set]; if (a.includes('你')) return a.length > 1 ? `你等 ${a.length} 人` : '你'; return a[0] + (a.length > 1 ? ` 等 ${a.length} 人` : ''); }
// 颜色按桌分：先来的先挑，人走了颜色空出来
// 颜色按桌分：先来的先挑，人走了颜色空出来（按人的 ID 记）
const atTable = (t, id) => (id === NET.myId ? lockT === t && !myTable : !!(t.view && t.view.crowd.some(c => c.id === id)));
function inkOf(t, id) {
  if (!t.inks) t.inks = new Map();
  if (t.inks.has(id)) return INK[t.inks.get(id)] || INK_X;
  const used = new Set(); for (const [n, i] of t.inks) { if (atTable(t, n)) used.add(i); else t.inks.delete(n); }
  let i = 0; while (used.has(i) && i < INK.length) i++;
  t.inks.set(id, i < INK.length ? i : 99); return INK[i] || INK_X;
}
const firstOwner = m => [...m.owners][0];
const markInk = m => (m.preview ? m.ink : inkOf(m.table, firstOwner(m)));
function buildArrow(m) {
  if (m.mesh) { scene.remove(m.mesh); m.mesh.geometry.dispose(); }
  const a = bpos(m.table, m.from[0], m.from[1], MARK_Y), b = bpos(m.table, m.to[0], m.to[1], MARK_Y);
  const dx = b.x - a.x, dz = b.z - a.z, full = Math.hypot(dx, dz), st = .05, g = m.grow == null ? 1 : easeOut(m.grow);
  if (!m.mat) m.mat = new T.MeshBasicMaterial({ color: markInk(m), transparent: true, depthWrite: false, opacity: 0 });
  // 半透明、细一点，头停在落点棋子的边上：盖着棋子也看得清字
  m.base = m.preview ? .35 : m.adopted ? .72 : Math.min(.62, .5 + .04 * m.owners.size);
  m.mesh = new T.Mesh(arrowGeo(Math.max(.04, (full - st - .035) * g), .02 * (1 + .3 * Math.min(3, m.owners.size - 1)) * (m.adopted ? 1.3 : 1)), m.mat); m.mesh.renderOrder = 6;
  m.mesh.rotation.y = Math.atan2(-dz, dx); m.mesh.position.set(a.x + dx / full * st, a.y, a.z + dz / full * st); scene.add(m.mesh);
}
// 棋盘上不挂名字（名字在下面的方案按钮上），箭头用最早提的人的颜色
function placeTag(m) { m.mat.color.set(markInk(m)); }
function killMark(m, fast) { if (m.dying) return; m.dying = true; m.dieAt = performance.now(); m.dieMs = fast ? 400 : 800; m.from0 = m.mat.opacity; propsDirty = true; }
function dropMark(m) { scene.remove(m.mesh); m.mesh.geometry.dispose(); m.mat.dispose(); const i = marks.indexOf(m); if (i >= 0) marks.splice(i, 1); }
const same = (m, a, b) => m.from[0] === a[0] && m.from[1] === a[1] && m.to[0] === b[0] && m.to[1] === b[1];
// 合不合规矩：轮到这一边、起点是这一边能走的子、落点是它能走到的地方
function legalProp(t, from, to, side) { if (t.turn !== side || !t.pieces.length || t.moving) return null; const p = pieceAt(t, from[0], from[1]); if (!p || who(p) !== side) return null; return movesOf(t, p).find(x => x.f === to[0] && x.r === to[1]) ? p : null; }
// 推荐的箭头照服务给的推荐列表画：新的长出来，人数变了重画，没了就收掉；棋手正好走了那一步，就亮一下再收
function syncMarks(t, list, last, side) {
  const keep = new Set(), now = performance.now();
  for (const a of list || []) {
    const from = [fileOf(a.from), rankOf(a.from)], to = [fileOf(a.to), rankOf(a.to)], ids = a.owners.map(o => o.id);
    let m = marks.find(x => x.kind === 'arrow' && !x.dying && !x.adopted && x.table === t && same(x, from, to));
    if (!m) { m = { table: t, kind: 'arrow', from, to, side, owners: new Set(ids), names: a.owners, born: now, first: ++markSeq, grow: ids.includes(NET.myId) ? 1 : 0, mine: ids.includes(NET.myId), text: a.text }; buildArrow(m); placeTag(m); marks.push(m); }
    else { const was = [...m.owners].join(','); m.owners = new Set(ids); m.names = a.owners; m.mine = ids.includes(NET.myId); if (was !== ids.join(',')) { m.born = now; buildArrow(m); placeTag(m); } }
    keep.add(m);
  }
  for (const m of marks.slice()) {
    if (m.table !== t || m.kind !== 'arrow' || m.dying || m.adopted || m.preview || keep.has(m)) continue;
    if (last && m.from[0] === fileOf(last.from) && m.from[1] === rankOf(last.from) && m.to[0] === fileOf(last.to) && m.to[1] === rankOf(last.to)) adopt(m); else killMark(m, true);
  }
  propsDirty = true;
}
// 棋手照着走了：箭头变粗、名字前打个勾，一会儿就收掉
function adopt(m) {
  m.adopted = true; m.born = performance.now(); m.ttl = 1600; buildArrow(m); placeTag(m); propsDirty = true;
  splash(bpos(m.table, m.to[0], m.to[1], MARK_Y + .004), markInk(m), false, .45);
}
// 这一边走了一步：没被走的方案都收掉
function clearProps(t) { for (const m of marks) if (m.table === t && !m.adopted) killMark(m, true); if (armed && armed.table === t) armed = null; if (spectSel && spectSel.table === t) clearSpectSel(); }
let preview = null, previewRing = null;
function setPreview(t, from, to, big, ink) {
  if (!previewRing) { previewRing = new T.Mesh(G.ring, new T.MeshBasicMaterial({ color: ink, transparent: true, opacity: .55, depthWrite: false })); previewRing.renderOrder = 7; scene.add(previewRing); }
  previewRing.material.color.set(ink);
  previewRing.visible = true; previewRing.position.copy(bpos(t, to[0], to[1], MARK_Y + .002)); previewRing.scale.setScalar(big ? 1.9 : 1.15);
  if (preview && same(preview, from, to)) return; clearPreview(true); preview = { table: t, kind: 'arrow', preview: true, ink, from, to, owners: new Set(['你']) }; buildArrow(preview); preview.mat.opacity = .35;
}
function clearPreview(keepRing) { if (preview) { scene.remove(preview.mesh); preview.mesh.geometry.dispose(); preview.mat.dispose(); preview = null; } if (!keepRing && previewRing) previewRing.visible = false; }
const footRings = new Map();
let liveInk = new Set();
function stepMarks(now, dt) {
  const live = new Set(); liveInk = live;
  const hl = hlMark || armed; stepPropPrev(hl);
  for (const m of marks.slice()) {
    if (m.grow < 1) { m.grow = Math.min(1, (now - m.born) / 460); buildArrow(m); }
    if (!m.dying && m.ttl && now - m.born > m.ttl) killMark(m);
    if (m.dying) { const k = Math.min(1, (now - m.dieAt) / m.dieMs); m.mat.opacity = m.from0 * (1 - k); m.mesh.scale.set(1, 1, 1 + .8 * k); if (k >= 1) { dropMark(m); continue; } }
    else {
      // 新提的清楚一会儿；之后淡成影子。被点着的那个一直亮
      const fresh = now - m.born < MARK_TTL || m.adopted, want = m === hl ? .82 : hl && hl.table === m.table ? GHOST * .6 : fresh ? m.base : GHOST;
      m.mat.opacity += (want - m.mat.opacity) * Math.min(1, dt * 8);
      if (m.table === view.table && (fresh || m === hl)) m.owners.forEach(o => live.add(o));
    }
  }
  // 脚下一圈自己的颜色：箭头还清楚时，看得出是棋桌边哪个人提的
  for (const f of humans) {
    const n = f.userData.pid, on = f !== me && view.mode === 'table' && f.userData.table === view.table && live.has(n) && f.userData.state === 'stand';
    let r = footRings.get(f);
    if (!on) { if (r) r.visible = false; continue; }
    if (!r) { r = new T.Mesh(G.meRing, new T.MeshBasicMaterial({ transparent: true, depthWrite: false })); r.position.y = .014; r.scale.setScalar(.85); f.add(r); footRings.set(f, r); }
    r.visible = true; r.material.color.set(inkOf(view.table, n)); r.material.opacity = .85 * f.userData.opacity;
  }
}

// ---------- camera：一个固定斜角；只改远近、平移，和看谁那一边（转 180°） ----------
// 全厅斜着看；看一桌时几乎从正上方往下看、镜头放窄，棋子和交叉点对得准，近处远处差得少
const PITCH = .87, PITCH_T = 1.24;
const D = { W: 1, H: 1, portrait: TALL, hallD: 30, tableD: 4, min: 4, max: 40 };
const lensOf = m => (m === 'table' ? { pitch: PITCH_T, fov: D.portrait ? 30 : 24 } : { pitch: PITCH, fov: D.portrait ? 40 : 32 });
const cam = { tx: 0, tz: 0, d: 40, yaw: 0, ox: 0, oy: 0, pitch: PITCH, fov: 34 }, goal = { tx: 0, tz: 0, d: 30, yaw: 0, dy: 0, pitch: PITCH, fov: 34 }, vel = { x: 0, z: 0 };
const free = { x: 0, y: 0, w: 1, h: 1 };
// yaw：看一桌时从哪边看，按桌子自己的方向记。0 从红方那头，π 从黑方那头，π/2 横着看、红方在左（看棋的人默认，和全厅的镜头同一个方向，点开不用转），3π/2 横着看、红方在右
const view = { mode: 'hall', table: null, yaw: 0, shot: null };
const SIDE_VIEW = Math.PI / 2, sideYaw = sd => (sd === 'b' ? Math.PI : 0);
const hallCz = () => (L.north + L.south) / 2 + .3;
function placeCam(c, tx, tz, d, yaw, ox, oy, pitch, fov) {
  if (fov != null) c.fov = fov;
  const pt = pitch == null ? cam.pitch : pitch, cp = Math.cos(pt), sp = Math.sin(pt);
  c.position.set(tx + d * cp * Math.sin(yaw), .72 + d * sp, tz + d * cp * Math.cos(yaw)); c.lookAt(tx, .72, tz);
  c.setViewOffset(D.W, D.H, ox, oy, D.W, D.H); c.updateMatrixWorld();
}
// 让对准的点落在没被按钮挡住的那块屏幕正中
const viewOffsets = () => ({ ox: D.W / 2 - (free.x + free.w / 2), oy: D.H / 2 - (free.y + free.h / 2) });
function fitD(pts, tx, tz, yaw, margin, lens) {
  const ln = lens || lensOf(view.mode); probe.aspect = camera.aspect;
  const { ox, oy } = viewOffsets(); const m = margin == null ? 8 : margin;
  const ok = d => { placeCam(probe, tx, tz, d, yaw, ox, oy, ln.pitch, ln.fov); for (const p of pts) { const v = p.clone().project(probe); if (v.z > 1) return false; const sx = (v.x + 1) / 2 * D.W, sy = (1 - v.y) / 2 * D.H; if (sx < free.x + m || sx > free.x + free.w - m || sy < free.y + m || sy > free.y + free.h - m) return false; } return true; };
  let lo = 1.5, hi = 160; for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (ok(mid)) hi = mid; else lo = mid; } return hi;
}
// 手机竖屏：只框九宫格和南墙边的长凳，两侧的墙切掉一点，桌子能大一些
function hallPts() { if (D.portrait) { const p = []; for (const x of [-8.4, 8.4]) for (const z of [-8.2, 9.5]) p.push(V3(x, 0, z)); return p; } const p = []; for (const x of [-L.hw - .3, L.hw + .3]) for (const z of [L.north - .3, L.south]) p.push(V3(x, 0, z)); p.push(V3(-L.hw, .5, L.north - .3), V3(L.hw, .5, L.north - .3)); return p; }
// 看一桌时只框棋盘和两边吃掉的子：棋盘尽量大，好点；对面的人露出半截就够
function tablePts(t) {
  const p = [];
  // 手机上收起界面时：按棋盘本身的宽度取景（两边吃掉的子那两列可以伸出屏幕），前后留出桌边的流光
  if (FOLD.on) { for (const sx of [-1, 1]) for (const sz of [-1, 1]) p.push(tw(t, sx * (BW / 2 + .015), BOARD_Y, sz * (TOP_D / 2 + .05))); return p; }
  // 棋盘、两边吃掉的子，还有桌面边缘（流光倒计时在那里，自己那条边不能落到画面外）
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) p.push(tw(t, sx * (BW / 2 + .02), BOARD_Y, sz * (BH / 2 + .02)), tw(t, sx * (CAP_X + .066 * CAP_S + .008), BOARD_Y + .03, sz * (BH / 2 - .02)), tw(t, sx * (TOP_W / 2 + .1), TABLE_Y - .06, sz * (TOP_D / 2 + .14)));
  return p;
}
function aimTable() {
  const t = view.table; if (!t) return;
  const yaw = view.yaw + TURN, back = V3(Math.sin(yaw), 0, Math.cos(yaw)), sh = view.shot;
  const ln = lensOf('table'); goal.yaw = yaw; goal.pitch = ln.pitch; goal.fov = ln.fov; const off = sh ? sh.dz : 0;
  goal.tx = t.x + back.x * off; goal.tz = t.z + back.z * off;
  const pts = tablePts(t); if (sh) pts.push(V3(t.x, 2.55, t.z).addScaledVector(back, -1.2));
  goal.d = fitD(pts, goal.tx, goal.tz, yaw, 4, ln) * (sh ? sh.dMul : 1);
  goal.dy = 0;
  { const { ox, oy } = viewOffsets(); placeCam(probe, goal.tx, goal.tz, goal.d, yaw, ox, oy, ln.pitch, ln.fov); let maxY = -1e9; for (const q of pts) maxY = Math.max(maxY, (1 - q.clone().project(probe).y) / 2 * D.H); goal.dy = Math.max(0, free.y + free.h - 6 - maxY); }
}
// ---------- 远近只有三档：台面、这一桌、全厅。滚轮、双指、+ − 一次跳一档，跳完吸住；不能拖着转、拖着平移 ----------
// 点一张桌子就到这一桌（小人站过去）。往里放大只会回到这一桌；缩出去时这一桌地上一圈高亮在呼吸。在全厅里点别的桌就换过去
let lockT = null, zoomLv = 2, pickHintAt = 0;
function nearPts(t) { const p = []; for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; p.push(tw(t, Math.cos(a) * 2.3, 0, Math.sin(a) * 2.0), tw(t, Math.cos(a) * 2.1, 1.3, Math.sin(a) * 1.8)); } return p; }
function aimHall() {
  const hl = lensOf('hall'); goal.pitch = hl.pitch; goal.fov = hl.fov; goal.yaw = 0; goal.dy = 0;
  if (zoomLv === 1 && lockT) { const y = view.yaw + TURN; goal.yaw = y; goal.tx = lockT.x + Math.sin(y) * .15; goal.tz = lockT.z + Math.cos(y) * .15; goal.d = fitD(nearPts(lockT), goal.tx, goal.tz, y, 10, hl); }
  else { D.hallD = fitD(hallPts(), 0, hallCz(), 0, 4, hl); goal.tx = 0; goal.tz = hallCz(); goal.d = D.hallD; }
}
function setZoom(lv) {
  if (!Number.isFinite(lv)) return; zoomLv = lockT ? clamp(lv, 0, 2) : 2;
  if (zoomLv === 0) enterTable(lockT); else { if (view.mode === 'table') enterHall(); aimHall(); }
  renderZoom(); renderTop(); if (isShown($('rules'))) renderRules();
}
function enterTable(t) {
  const changed = view.table !== t;
  view.mode = 'table'; view.table = t;
  if (changed) { clearSpectSel(); armed = null; }
  setMode('table'); aimTable(); setHoverT(null); showHoverMark(null);
}
function enterHall() {
  view.mode = 'hall'; view.table = null; view.shot = null; clearSpectSel(); setMode('hall');
}
function renderZoom() {
  $('zIn').disabled = !lockT || zoomLv === 0; $('zOut').disabled = zoomLv === 2;
  document.querySelectorAll('#zoomBar [data-lv]').forEach(b => { const lv = +b.dataset.lv; b.setAttribute('aria-pressed', String(lv === zoomLv)); b.disabled = !lockT && lv < 2; });
  setShown($('turnBar'), !!lockT && zoomLv !== 2, POSE.pop, { duration: .18 });
}
// 左上角：在一桌时是桌号，坐着下棋时前面还有红色「起身离开」；缩出去时底部正中是「回到 n 号桌」
function renderTop() {
  const tm = view.mode === 'table';
  setShown($('btnBackTo'), !(tm || !lockT), POSE.rise); if (lockT) { $('backNo').textContent = lockT.no; $('shTitle').textContent = `${lockT.no} 号桌`; }
  appear($('brand'), !tm); document.body.classList.toggle('locked', !!lockT);
  appear($('btnLeave'), !!lockT && !!myTable); appear($('tNav'), !!lockT);
  if (!myTable && askKind === 'leave') hideAsk();
}
function hintPick() { const n = performance.now(); if (n - pickHintAt > 3000) { pickHintAt = n; feed('请先选择一张桌子，再放大查看', 'me'); } }
// 点一张桌子就过去，进台面。换桌不用先离开：手里有这盘还没开的盲盒时才问一声，没有就直接过去。坐着下棋时要先起身
function focusTable(t, sure) {
  if (!t) return;
  if (myTable && t !== myTable) { feed(`你正在 ${myTable.no} 号桌对局，前往其他桌前请先离座`, 'me'); return; }
  if (lockT && lockT !== t) {
    const n = myPending(lockT);
    if (!sure && n) { setHoverT(null); askCard(`前往 ${t.no} 号桌？`, `你在 ${lockT.no} 号桌持有 ${n} 个盲盒，离开后作废。`, '前往', `留在 ${lockT.no} 号桌`, () => focusTable(t, true), 'go'); return; }
    quitTable(lockT);
  }
  // 刚锁到这一桌：坐着下棋的从自己那边看，看棋的横着看、红方在左；之后转到哪边就一直是哪边
  if (lockT !== t) {
    lockT = t; view.yaw = t === myTable ? sideYaw(mySide) : SIDE_VIEW; toNamed(t);
    if (t !== myTable) send({ t: 'watch', table: t.no });
    if (!myTable && me.userData.table !== t) walkMeTo(t);
  }
  setZoom(0);
}
function goHall() { setZoom(2); }
// 换桌时，原来那一桌：推荐的箭头收掉，桌边的人不再挂名字（服务那边：盲盒作废、推荐收回）
function quitTable(t) {
  marks.filter(m => m.table === t).forEach(m => killMark(m, true)); clearSpectSel(); armed = null; lockT = null; toAnon(t); refreshLabel(t);
}
// 换个方向看：一次转 90°，台面和「这一桌」都能转，全厅不转。↻ 是棋盘在屏幕上顺时针转
function turnView(d) {
  if (!lockT || zoomLv === 2) return;
  view.yaw = ((view.yaw + d * Math.PI / 2) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  if (view.mode === 'table') aimTable(); else aimHall();
}
$('tL').addEventListener('click', () => turnView(-1));
$('tR').addEventListener('click', () => turnView(1));
// 缩出去时，锁着的那一桌地上一圈高亮在呼吸
let lockRing = null;
function stepLockRing(time) {
  const on = !!lockT && zoomLv > 0;
  if (!lockRing) {
    lockRing = new T.Group();
    const g = new T.RingGeometry(1.0, 1.06, 72), base = new T.Mesh(g, new T.MeshBasicMaterial({ color: COL.blue, transparent: true, depthWrite: false })), wave = new T.Mesh(g, new T.MeshBasicMaterial({ color: COL.blue, transparent: true, depthWrite: false }));
    const fill = new T.Mesh(new T.CircleGeometry(1.0, 72), new T.MeshBasicMaterial({ color: COL.blue, transparent: true, opacity: .07, depthWrite: false }));
    [base, wave, fill].forEach(m => { m.rotation.x = -Math.PI / 2; m.renderOrder = 2; lockRing.add(m); }); lockRing.userData = { base, wave };
    lockRing.scale.set(2.25, 1, 1.95); lockRing.rotation.y = TURN; scene.add(lockRing); lockRing.userData.fill = fill;
  }
  lockRing.visible = on; if (!on) return;
  lockRing.position.set(lockT.x, .012, lockT.z);
  const k = (time * .55) % 1, { base, wave } = lockRing.userData;
  base.material.opacity = .6 + .25 * Math.sin(time * 2.2); wave.scale.setScalar(1 + k * .2); wave.material.opacity = .55 * (1 - k);
  lockRing.userData.fill.material.opacity = hoverT === lockT && view.mode === 'hall' ? .17 : .07;
}
let hoverRing = null, hoverK = 0, hoverAt = null;
function stepHoverRing(dt) {
  const t = view.mode === 'hall' && hoverT && hoverT !== lockT ? hoverT : null;
  if (!hoverRing) {
    hoverRing = new T.Group(); const mat = o => new T.MeshBasicMaterial({ color: COL.ink, transparent: true, opacity: 0, depthWrite: false });
    const edge = new T.Mesh(new T.RingGeometry(1.0, 1.05, 72), mat()), fill = new T.Mesh(new T.CircleGeometry(1.0, 72), mat());
    [edge, fill].forEach(m => { m.rotation.x = -Math.PI / 2; m.renderOrder = 2; hoverRing.add(m); }); hoverRing.userData = { edge, fill };
    hoverRing.scale.set(2.25, 1, 1.95); hoverRing.rotation.y = TURN; scene.add(hoverRing);
  }
  if (t) hoverAt = t; const want = t ? 1 : 0; if (!t && hoverK < .01) { hoverRing.visible = false; return; }
  hoverK += (want - hoverK) * Math.min(1, dt * 16); hoverRing.visible = true;
  hoverRing.position.set(hoverAt.x, .011, hoverAt.z); hoverRing.userData.edge.material.opacity = .42 * hoverK; hoverRing.userData.fill.material.opacity = .09 * hoverK;
}
// ---------- picking ----------
const raycaster = new T.Raycaster(), ndc = new T.Vector2();
function setRay(x, y) { const r = canvasEl.getBoundingClientRect(); ndc.set((x - r.left) / r.width * 2 - 1, -(y - r.top) / r.height * 2 + 1); raycaster.setFromCamera(ndc, camera); }
function planeAt(x, y, h) { setRay(x, y); const p = new T.Vector3(); return raycaster.ray.intersectPlane(new T.Plane(UP, -h), p) ? p : null; }
function screenOf(v) { const p = v.clone().project(camera); const r = canvasEl.getBoundingClientRect(); return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height }; }
function boardHit(x, y, t) {
  const p = planeAt(x, y, BOARD_Y); if (!p || !t) return null;
  const q = tl(t, p); if (Math.abs(q.x) > BW / 2 + .02 || Math.abs(q.z) > BH / 2 + .02) return null;
  const f = Math.round(q.x / S + 4), r = Math.round(4.5 - q.z / S);
  if (!onB(f, r)) return null; return { f, r, p };
}
function tableHit(x, y) {
  setRay(x, y); const h = raycaster.intersectObjects(hitTables, false).find(i => i.object.visible);
  if (h) return h.object.userData.table;
  const p = planeAt(x, y, 0); return p ? tables.find(t => Math.abs(p.x - t.x) < 2.5 && Math.abs(p.z - t.z) < 2.4) || null : null;
}
function poolHit(x, y) { const p = planeAt(x, y, .3); return !!p && Math.hypot(p.x - L.pool[0], p.z - L.pool[1]) < 1.7; }

// ---------- my own game ----------
let me, myTable = null, mySide = 'r', selected = null, legal = [], moveDots = [];
const myTurn = () => !!(myTable && myTable.turn === mySide && myTable.pieces.length && !myTable.busy && !myTable.moving && !myTable.expect && myTable.view && myTable.view.pos && !myTable.view.result && !vacantOf(myTable));
// 能落的地方：空点是贴在棋盘上的一块浅色落脚印加一个实心小点（正对交叉点）；能吃的子外面套一圈红（看棋的人用自己的颜色）
const markMats = new Map();
const markMat = (c, o) => { const k = c + o; if (!markMats.has(k)) markMats.set(k, new T.MeshBasicMaterial({ color: c, transparent: true, opacity: o, depthWrite: false })); return markMats.get(k); };
const MK = { disc: new T.CircleGeometry(.05, 32).rotateX(-Math.PI / 2), dot: new T.CircleGeometry(.017, 20).rotateX(-Math.PI / 2), foot: new T.CircleGeometry(.068, 36).rotateX(-Math.PI / 2),
  edge: new T.RingGeometry(.064, .076, 40).rotateX(-Math.PI / 2), cap: new T.RingGeometry(.073, .09, 40).rotateX(-Math.PI / 2), sel: new T.RingGeometry(.072, .092, 40).rotateX(-Math.PI / 2) };
function targetMarker(t, mv, ink, capInk) {
  const g = new T.Group();
  if (mv.cap) { const r = new T.Mesh(MK.cap, markMat(capInk || ink, .9)); r.position.y = .022; r.renderOrder = 8; g.add(r); g.position.copy(bpos(t, mv.f, mv.r, PIECE_Y)); }
  else { const a = new T.Mesh(MK.disc, markMat(ink, .2)), b = new T.Mesh(MK.dot, markMat(ink, .85)); a.renderOrder = b.renderOrder = 3; g.add(a, b); g.position.copy(bpos(t, mv.f, mv.r, BOARD_Y + .0015)); g.scale.setScalar(DOT_S); }
  const s1 = g.scale.x; g.scale.setScalar(s1 * .5); tween(160, k => g.scale.setScalar(s1 * (.5 + .5 * k)), easeOut);
  scene.add(g); return g;
}
function clearDots() { moveDots.forEach(d => scene.remove(d)); moveDots = []; showSelRing(null); }
function lift(p, up) { const from = p.mesh.position.y; tween(140, k => { p.mesh.position.y = lerp(from, up ? PIECE_Y + .05 : PIECE_Y, k); }); }
// 放回原处：手拿着它回到原来的交叉点再松开
function putBack(p) {
  const from = p.mesh.position.clone(), to = bpos(myTable, p.f, p.r), h = reach(me, gripAt(me, from), COL.white, true);
  tween(220, k => { p.mesh.position.lerpVectors(from, to, k); if (!selected && h.target) h.target.copy(gripAt(me, p.mesh.position)); }).then(() => { if (!selected) reach(me, null); });
}
function selectPiece(p) {
  if (armed && !(p && p.f === armed.from[0] && p.r === armed.from[1])) { armed = null; propsDirty = true; }
  clearDots(); if (selected && selected !== p && !selected.captured) putBack(selected);
  selected = p; legal = p ? movesOf(myTable, p) : [];
  if (!p) { syncPutDown(); return; } SND.pick(); lift(p, true); showSelRing(myTable, [p.f, p.r], COL.blue); send({ t: 'touch', table: myTable.no, from: sq(p.f, p.r) });
  const h = reach(me, gripAt(me, bpos(myTable, p.f, p.r, PIECE_Y + .05)), COL.white); h.gripWant = 1;
  for (const mv of legal) moveDots.push(targetMarker(myTable, mv, COL.blue, COL.red));
  syncPutDown();
}
// 点了走不了的自己的子：说一句为什么（送将也能走，所以走不了只会是被堵住）
let sayKey = '', sayAt = 0;
function sayOnce(text) { const now = performance.now(); if (text === sayKey && now - sayAt < 2500) return; sayKey = text; sayAt = now; feed(text, 'me'); }
function whyStuck() { sayOnce('这个子现在没有能走的位置'); }
// 自己走一步：子先放到落点，发给服务；服务认了再吃子、翻开（applyBoard），不认就照原来的局面摆回去
function playMine(mv, how) {
  if (!NET.live) { feed('正在重新连接，连上后再走', 'me'); selectPiece(null); return; }
  const t = myTable; clearDots(); selected = null; legal = []; armed = null; hideConfirm();
  const from = sq(mv.p.f, mv.p.r), to = sq(mv.f, mv.r), p = mv.p, dest = bpos(t, mv.f, mv.r), start = p.mesh.position.clone();
  t.expect = { from, to }; t.expectAt = performance.now(); send({ t: 'move', table: t.no, from, to }); SND.place();
  tween(how === 'drop' ? 140 : 240, k => { p.mesh.position.lerpVectors(start, dest, k); p.mesh.position.y = dest.y + Math.sin(k * Math.PI) * (how === 'drop' ? 0 : .08); });
  reach(me, null);
}
const myPending = t => (t && lockT === t && NET.you ? NET.you.boxes || 0 : 0);
const bagsOf = (t, id) => { if (id === NET.myId) return myPending(t); const c = t && t.view && t.view.crowd.find(x => x.id === id); return c ? c.boxes : 0; };

// ---------- pointer ----------
let wheelLock = 0;
const ptrs = new Map(); let gesture = null, hoverT = null, hoverTouch = false, hoverMark = null, wheelAcc = 0, wheelAt = 0;
const pointer = { x: 0, y: 0, inside: false, type: 'mouse' };
// 看棋的人轮到哪边走就劝哪边；和电脑下的盘只帮人那边
const canDraw = t => !!t && !myTable && lockT === t && !!t.view && !!t.view.adviceOpen;
const drawSide = t => t.turn;
const held = () => !!selected && selected.mesh.position.distanceTo(bpos(myTable, selected.f, selected.r)) > .02 && selected.mesh.position.y > PIECE_Y + .04;
const meAt = t => me.userData.table === t && !me.userData.moving && me.userData.state === 'stand';
const onBoard = (t, p, m) => { const q = tl(t, p); return Math.abs(q.x) < BW / 2 + m && Math.abs(q.z) < BH / 2 + m; };
const clampBoard = (t, p) => { const q = tl(t, p); return p.copy(tw(t, clamp(q.x, -BW / 2 - .04, BW / 2 + .04), p.y, clamp(q.z, -BH / 2 - .04, BH / 2 + .04))); };
const lift36 = e => (e.pointerType === 'mouse' ? 0 : 34);   // 手指会挡住落点，触屏上把目标往上挪一点
// 手指、鼠标停在能落的地方：落脚印变大、描一圈；停在子上：子顶上一圈
let hoverFoot = null;
function showHoverMark(hit, color) {
  if (!hoverMark) { hoverMark = new T.Group(); const a = new T.Mesh(MK.foot, new T.MeshBasicMaterial({ transparent: true, opacity: .26, depthWrite: false })), b = new T.Mesh(MK.edge, new T.MeshBasicMaterial({ transparent: true, opacity: .9, depthWrite: false })); a.renderOrder = b.renderOrder = 4; hoverMark.add(a, b); hoverFoot = a; scene.add(hoverMark); }
  hoverMark.visible = !!hit; if (!hit) return;
  const t = view.table, on = pieceAt(t, hit.f, hit.r) && !(selected && selected.f === hit.f && selected.r === hit.r);
  hoverMark.children.forEach(m => m.material.color.set(color || '#7d848d')); hoverFoot.visible = !on;
  hoverMark.position.copy(on ? bpos(t, hit.f, hit.r, PIECE_Y + .023) : bpos(t, hit.f, hit.r, BOARD_Y + .002));
}
// 看棋的人提方案：点子（出现能去的点）再点落点，或者直接拖
let spectSel = null, selRing = null;
const COARSE = matchMedia('(pointer: coarse)').matches, DOT_S = COARSE ? 1.25 : 1;
// 选中的子：棋盘上它原来那一格套一圈（子提起来了，圈留在原处）
function showSelRing(t, at, ink) {
  if (!selRing) { selRing = new T.Mesh(MK.sel, new T.MeshBasicMaterial({ transparent: true, opacity: .9, depthWrite: false })); selRing.renderOrder = 3; scene.add(selRing); }
  selRing.visible = !!at; if (at) { selRing.material.color.set(ink); selRing.position.copy(bpos(t, at[0], at[1], BOARD_Y + .002)); }
}
const legalFrom = (t, p, side) => t.turn === side && who(p) === side && t.pieces.length && !t.busy && !t.moving && movesOf(t, p).length > 0;
function setSpectSel(t, from, side) {
  clearSpectSel(); if (armed) { armed = null; propsDirty = true; } const p = pieceAt(t, from[0], from[1]); if (!p || !legalFrom(t, p, side)) return;
  spectSel = { table: t, from }; const ink = inkOf(t, NET.myId); showSelRing(t, from, ink);
  for (const mv of movesOf(t, p)) moveDots.push(targetMarker(t, mv, ink));
  syncPutDown();
}
function clearSpectSel() { if (!spectSel) return; spectSel = null; showSelRing(null); if (!myTable) clearDots(); syncPutDown(); }
function propose(t, from, to, side) {
  send({ t: 'advise', table: t.no, from: sq(from[0], from[1]), to: sq(to[0], to[1]) }); clearSpectSel();
  if (meAt(t)) { me.rotation.y = Math.atan2(t.x - me.position.x, t.z - me.position.z); me.userData.pointUntil = performance.now() + 900; }
}
let nudgeAt = 0;
function nudge(t, p, side) {
  const now = performance.now(); if (now - nudgeAt < 2500) return; nudgeAt = now;
  const nm = sd => { const f = figOf(t, sd); return f && f.userData.kind === 'human' ? atn(nameOf(f)) : sd === 'b' && t.mode === 'pve' ? '电脑' : sideName(sd); };
  if (t.turn !== side) feed('电脑正在走棋，请稍候', 'me');
  else if (who(p) !== side) feed(t.mode === 'pvp' ? `现在轮到${sideName(side)}，只能给${sideName(side)}提建议` : '不能给电脑提建议', 'me');
}
function cancelGesture() { const g = gesture; gesture = null; if (!g) return; clearPreview(); if (g.type === 'draw') me.userData.pointUntil = 0; if (g.type === 'piece' && g.dragging) selectPiece(null); }
// 右键、Esc：放下拿起的子，去掉能走的点，取消正在画的箭头、选中的子和确认框
function cancelAll() {
  let did = false;
  if (gesture && gesture.type !== 'pinch') { cancelGesture(); did = true; }
  if (selected) { selectPiece(null); did = true; }
  if (spectSel) { clearSpectSel(); did = true; }
  if (armed) { armed = null; propsDirty = true; did = true; }
  if (confirmFor || isShown($('confirmPop'))) { hideConfirm(); did = true; }
  showHoverMark(null);
  return did;
}
canvasEl.addEventListener('contextmenu', e => e.preventDefault());
// 手机上没有右键：拿起子（或者观战时选中一个子）的时候，底部那一行最前面出一个「放下」
function syncPutDown() {
  const el = $('props'), want = COARSE && view.mode === 'table' && (!!selected || !!spectSel);
  let b = el.querySelector(':scope > .putdown');
  if (want && !b) {
    b = document.createElement('button'); b.className = 'putdown'; b.textContent = '放下';
    b.addEventListener('click', () => { cancelAll(); syncPutDown(); });
    el.prepend(b); el.scrollLeft = 0; if (MO) MO.animate(b, { opacity: [0, 1], scale: [.85, 1] }, SPRING);
  } else if (!want && b) b.remove();
}
canvasEl.addEventListener('pointerdown', e => {
  if (guide && canDraw(view.table)) endGuide(true);
  if (e.button === 2) { cancelAll(); return; }
  hideConfirm(); canvasEl.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  Object.assign(pointer, { x: e.clientX, y: e.clientY, type: e.pointerType, inside: true });
  if (ptrs.size === 2) { cancelGesture(); const [a, b] = [...ptrs.values()]; gesture = { type: 'pinch', dist0: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }; return; }
  if (ptrs.size > 2) return;
  if (view.mode === 'table') {
    const t = view.table, hit = boardHit(e.clientX, e.clientY, t);
    if (t === myTable) {
      if (hit) {
        const p = pieceAt(t, hit.f, hit.r);
        if (p && p === selected && e.pointerType === 'mouse' && held()) { selectPiece(null); gesture = { type: 'none' }; return; }
        // 先看点的是不是拿起的子能去的点：吃自己的暗子时，点的虽然是自己的子，也是走这一步，不是换一个子拿
        const mv0 = selected && myTurn() && legal.find(m => m.f === hit.f && m.r === hit.r);
        if (mv0) { playMine(mv0); gesture = { type: 'none' }; return; }
        if (p && !myTurn() && running(t) && !vacantOf(t) && !t.moving) { shakePiece(p); sayOnce('还没轮到你，对方思考中'); gesture = { type: 'tap', sx: e.clientX, sy: e.clientY }; return; }
        if (p && who(p) === mySide && myTurn() && !movesOf(t, p).length) { shakePiece(p); whyStuck(); if (selected) selectPiece(null); gesture = { type: 'tap', sx: e.clientX, sy: e.clientY }; return; }
        if (p && who(p) === mySide && myTurn()) { selectPiece(p); gesture = { type: 'piece', p, sx: e.clientX, sy: e.clientY, dragging: false }; return; }
        if (p && !selected && myTurn() && who(p) !== mySide) { shakePiece(p); sayOnce(p.flipBy === mySide ? `这个子翻开是${sideName(p.side)}的，归${sideName(p.side)}` : '这是对方的子，你走发光的子'); gesture = { type: 'tap', sx: e.clientX, sy: e.clientY }; return; }
        if (selected) selectPiece(null);
      }
      gesture = { type: 'tap', sx: e.clientX, sy: e.clientY }; return;
    }
    if (hit && canDraw(t)) {
      const side = drawSide(t), p = pieceAt(t, hit.f, hit.r);
      // 先点了子：再点它能去的地方，就提这一步
      if (spectSel && spectSel.table === t && legalProp(t, spectSel.from, [hit.f, hit.r], side)) { propose(t, spectSel.from, [hit.f, hit.r], side); gesture = { type: 'none' }; return; }
      if (p && legalFrom(t, p, side)) { gesture = { type: 'draw', t, from: [hit.f, hit.r], sx: e.clientX, sy: e.clientY, arrow: false }; showHoverMark(null); if (meAt(t)) { me.rotation.y = Math.atan2(t.x - me.position.x, t.z - me.position.z); me.userData.pointUntil = performance.now() + 60000; } return; }
      clearSpectSel(); if (p) nudge(t, p, side);
    }
    gesture = { type: 'tap', sx: e.clientX, sy: e.clientY }; return;
  }
  if (e.pointerType !== 'mouse') { const t = tableHit(e.clientX, e.clientY); setHoverT(t && (!myTable || t === myTable) ? t : null, true); }
  gesture = { type: 'tap', sx: e.clientX, sy: e.clientY };
});
canvasEl.addEventListener('pointermove', e => {
  Object.assign(pointer, { x: e.clientX, y: e.clientY, inside: true, type: e.pointerType });
  const pt = ptrs.get(e.pointerId); if (pt) { pt.x = e.clientX; pt.y = e.clientY; }
  if (!gesture) { if (e.pointerType === 'mouse') hover(); return; }
  if (gesture.type === 'pinch') {
    if (ptrs.size < 2) return; const [a, b] = [...ptrs.values()]; const dist = Math.max(20, Math.hypot(a.x - b.x, a.y - b.y));
    const r = gesture.dist0 / dist;
    if (r > 1.35) { gesture = { type: 'done' }; setZoom(zoomLv + 1); } else if (r < .74) { gesture = { type: 'done' }; if (lockT) setZoom(zoomLv - 1); else hintPick(); }
    return;
  }
  const moved = Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy);
  if (gesture.type === 'draw') {
    const oy = moved > 10 ? lift36(e) : 0, hit = boardHit(e.clientX, e.clientY - oy, gesture.t);
    if (hit && (hit.f !== gesture.from[0] || hit.r !== gesture.from[1])) { gesture.arrow = true; gesture.to = [hit.f, hit.r]; setPreview(gesture.t, gesture.from, gesture.to, e.pointerType !== 'mouse', legalProp(gesture.t, gesture.from, gesture.to, drawSide(gesture.t)) ? inkOf(gesture.t, NET.myId) : '#9aa0a8'); }
    return;
  }
  if (gesture.type === 'piece') {
    if (moved > 6) gesture.dragging = true;
    if (gesture.dragging) {
      const oy = lift36(e), hp = planeAt(e.clientX, e.clientY - oy, PIECE_Y + .1); if (hp) { gesture.p.mesh.position.copy(hp); reach(me, gripAt(me, hp), COL.white, true); }
      const hit = boardHit(e.clientX, e.clientY - oy, myTable); showHoverMark(hit && legal.some(m => m.f === hit.f && m.r === hit.r) ? hit : null, COL.blue);
    }
    return;
  }
});
function endPointer(e, cancel) {
  ptrs.delete(e.pointerId);
  const g = gesture; if (!g) return;
  if (g.type === 'pinch' || g.type === 'done') { if (!ptrs.size) gesture = null; return; }
  gesture = null; if (e.pointerType === 'mouse') canvasEl.style.cursor = '';
  if (cancel) { gesture = g; cancelGesture(); return; }
  const moved = Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > (e.pointerType === 'mouse' ? 8 : 14);
  if (g.type === 'draw') {
    const side = drawSide(g.t); clearPreview(); me.userData.pointUntil = performance.now() + 700;
    if (g.arrow && g.to) { if (legalProp(g.t, g.from, g.to, side)) propose(g.t, g.from, g.to, side); else { feed('该棋子不能走到这里', 'me'); clearSpectSel(); } }
    else if (!moved) setSpectSel(g.t, g.from, side);
  } else if (g.type === 'piece') {
    showHoverMark(null);
    if (g.dragging) {
      const hit = boardHit(e.clientX, e.clientY - lift36(e), myTable); const mv = hit && legal.find(m => m.f === hit.f && m.r === hit.r);
      if (mv) playMine(mv, 'drop'); else selectPiece(null);
    }
  } else if (g.type === 'tap') {
    if (!moved && view.mode === 'hall') { const t = tableHit(e.clientX, e.clientY); if (t) focusTable(t); }
    if (e.pointerType !== 'mouse') setTimeout(() => { if (!gesture) setHoverT(null); }, 220);
  }
}
canvasEl.addEventListener('pointerup', e => endPointer(e, false));
canvasEl.addEventListener('pointercancel', e => endPointer(e, true));
canvasEl.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { pointer.inside = false; setHoverT(null); if (!gesture) { showHoverMark(null); if (myTable && !selected && !myTable.moving) reach(me, null); } } });
canvasEl.addEventListener('wheel', e => {
  e.preventDefault();
  // 滚一下跳一档，跳完停一会儿，触控板连着滑也不会一下跳两档
  const now = performance.now(); if (now - wheelAt > 300) wheelAcc = 0; wheelAt = now;
  if (now < wheelLock) return;
  wheelAcc += e.deltaY * (e.ctrlKey ? 6 : 1); if (Math.abs(wheelAcc) < 80) return;
  const dir = Math.sign(wheelAcc); wheelAcc = 0; wheelLock = now + 450;
  if (dir < 0 && !lockT) { hintPick(); return; }
  setZoom(zoomLv + dir);
}, { passive: false });
window.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (isShown($('emoPick'))) closeEmo(); else if (cancelAll()) { /* 先取消手上的事 */ } else if (isShown($('leaveAsk'))) hideAsk(); else if (isShown($('rules'))) setRules(false); else if (isShown($('rank'))) setRank(false); else if (drawer) closeDrawer(); return; }
  if (e.key === '+' || e.key === '=') { if (lockT) setZoom(zoomLv - 1); else hintPick(); }
  if (e.key === '-') setZoom(zoomLv + 1);
});
function setHoverT(t, touch) { hoverTouch = !!touch; if (hoverT === t) return; const old = hoverT; hoverT = t; if (old) refreshLabel(old); if (t) refreshLabel(t); }
function hover() {
  if (view.mode === 'hall') { const t = tableHit(pointer.x, pointer.y), ok = t && (!myTable || t === myTable); setHoverT(ok ? t : null); canvasEl.style.cursor = ok ? 'pointer' : 'default'; return; }
  setHoverT(null);
  const t = view.table, hit = boardHit(pointer.x, pointer.y, t); let cur = 'default';
  if (t === myTable) {
    const p = hit && pieceAt(t, hit.f, hit.r), can = myTurn() && hit && ((p && who(p) === mySide) || legal.some(m => m.f === hit.f && m.r === hit.r));
    if (can) cur = 'pointer'; showHoverMark(myTurn() && hit && ((!selected && p && who(p) === mySide) || legal.some(m => m.f === hit.f && m.r === hit.r)) ? hit : null, COL.blue);
    // 拿起来的子跟着鼠标晃；点合法的落点就放下，点它原来的位置就放回去
    if (selected && myTurn() && !t.moving) { const hp = planeAt(pointer.x, pointer.y, PIECE_Y + .1); if (hp && onBoard(t, hp, .3)) { selected.mesh.position.copy(hp); reach(me, gripAt(me, hp), COL.white, true); } }
    // 电脑上轮到你时，手跟着鼠标在棋盘上方晃，对面和看棋的人都看得到
    if (!selected && !t.moving) { const hp = myTurn() ? planeAt(pointer.x, pointer.y, PIECE_Y + .1) : null; reach(me, hp && onBoard(t, hp, .14) ? hp : null, COL.white); }
  } else if (hit && canDraw(t)) {
    const side = drawSide(t), p = pieceAt(t, hit.f, hit.r), ok = (p && legalFrom(t, p, side)) || (spectSel && spectSel.table === t && legalProp(t, spectSel.from, [hit.f, hit.r], side));
    cur = ok ? 'pointer' : 'default'; showHoverMark(ok ? hit : null, inkOf(t, NET.myId));
  } else showHoverMark(null);
  canvasEl.style.cursor = cur;
}

// ---------- walking ----------
const nearestOf = (arr, v) => arr.reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a);
function pathTo(from, to) {
  const a1 = nearestOf(L.AX, from.x), a2 = nearestOf(L.AX, to.x), zr = nearestOf(L.AZ, to.z);
  const pts = [V3(a1, 0, from.z), V3(a1, 0, zr), V3(a2, 0, zr), V3(a2, 0, to.z), to.clone().setY(0)];
  const out = []; let prev = from.clone().setY(0);
  for (const p of pts) { if (p.distanceTo(prev) > .05) { out.push(p); prev = p; } }
  return out;
}
async function walk(f, pts, speed) {
  const u = f.userData, id = (u.walkId = (u.walkId || 0) + 1); setState(f, 'walk');
  for (const p of pts) {
    if (u.walkId !== id) return false;
    const from = f.position.clone().setY(0); const len = from.distanceTo(p); if (len < .01) continue;
    const yaw = Math.atan2(p.x - from.x, p.z - from.z), y0 = f.rotation.y;
    await tween(len / (speed || 2) * 1000, k => { if (u.walkId !== id) return; f.position.x = lerp(from.x, p.x, k); f.position.z = lerp(from.z, p.z, k); f.rotation.y = lerpAngle(y0, yaw, Math.min(1, k * 6)); if (u.kind === 'bot') f.rotation.z = Math.sin(k * len * 9) * .05; }, linear);
  }
  if (u.walkId !== id) return false;
  f.rotation.z = 0; setState(f, 'stand'); return true;
}
async function hop(f, pos, yaw, state) {
  f.userData.walkId = (f.userData.walkId || 0) + 1; f.rotation.z = 0; if (f.userData.hand) reach(f, null);
  const from = f.position.clone(), y0 = f.rotation.y; setState(f, 'stand'); const s0 = f.userData.s0 || 1;
  const dd = from.distanceTo(pos);
  await tween(560 + Math.min(900, dd * 45), k => { f.position.lerpVectors(from, pos, k); f.position.y = lerp(from.y, pos.y, k) + Math.sin(k * Math.PI) * (.7 + Math.min(2.4, dd * .12)); f.rotation.y = lerpAngle(y0, yaw, k); const sq = Math.sin(k * Math.PI); f.scale.set(s0 * (1 - sq * .08), s0 * (1 + sq * .12), s0 * (1 - sq * .08)); });
  f.scale.setScalar(s0); setState(f, state); f.position.set(pos.x, f.position.y, pos.z); f.rotation.y = yaw;
}
function freeSpot(t, side) { const ks = SPOT_ORDER.filter(k => !t.spots[k]); return ks.find(k => !side || spotSide(k) === side) || ks[0] || null; }
function takeSpot(f, t, k) { const o = f.userData.table; if (o && o.spots[f.userData.spot] === f) o.spots[f.userData.spot] = null; f.userData.table = t; f.userData.spot = k; if (t && k) t.spots[k] = f; }
async function walkTo(f, t, side) {
  const k = freeSpot(t, side); if (!k) return false; takeSpot(f, t, k);
  const dest = spotPos(t, k); f.userData.moving = true;
  if (!(await walk(f, pathTo(f.position, dest), 2.2))) return false;
  f.rotation.y = Math.atan2(t.x - dest.x, t.z - dest.z); f.userData.moving = false; return true;
}
// 你点了别的桌：远就一跳跳过去（不用等走路），近就走过去
async function walkMeTo(t) {
  // 排着队时小人留在队里，人可以随便看别的桌
  if (myTable) return; const side = t.mode === 'pvp' ? null : 'r';
  const k = freeSpot(t, side); if (!k) return; const dest = spotPos(t, k);
  if (me.position.distanceTo(dest) < 4) { await walkTo(me, t, side); return; }
  takeSpot(me, t, k); me.userData.moving = true;
  const from = me.position.clone(), d = from.distanceTo(dest), yaw = Math.atan2(t.x - dest.x, t.z - dest.z), y0 = me.rotation.y, id = (me.userData.walkId = (me.userData.walkId || 0) + 1);
  setState(me, 'stand'); me.rotation.y = Math.atan2(dest.x - from.x, dest.z - from.z);
  await tween(520 + d * 22, (k2, lin) => { if (me.userData.walkId !== id) return; me.position.lerpVectors(from, dest, lin); me.position.y = Math.sin(lin * Math.PI) * (1.2 + d * .07); me.rotation.x = -Math.sin(lin * Math.PI) * .25; if (lin > .8) me.rotation.y = lerpAngle(me.rotation.y, yaw, (lin - .8) * 5); }, linear);
  if (me.userData.walkId !== id) return;
  me.position.y = 0; me.rotation.x = 0; me.rotation.y = yaw; me.userData.moving = false; puff(dest.clone().setY(.05), 4, '#d6dadf', .4);
}
const doorPos = () => V3(L.door[0], 0, L.door[1]);

// ---------- 服务：连上、认人、照服务的状态摆桌子和人 ----------
// 服务推来的：hello（自己、大厅、红包参数）、room（大厅摘要：每张桌谁坐、局面、几个人在看）、
// table（看着的这一桌：局面、走子记录、推荐、悬赏、获胜可得、桌边的人、抢座）、you、event、grab、box、hand、emote、voucher。
// 网页只照着画：输赢、金额、盲盒都是服务算的；凭证交给红包站的判定器核对。
const sideName = sd => (sd === 'r' ? '红方' : '黑方');
const secs = ms => (ms / 1000).toFixed(2);
const GRAB_MS = 4000;
let grabbing = null;
const NET = { ws: null, wanted: false, retry: 0, myId: null, you: null, room: null, notes: [], queued: null, submitting: false, seen: false, hbReady: false };
// 服务地址：正式部署时网页和服务同一个来源；本机联调时网页在开发包的模拟器里（localhost:8771），服务在 8792
const SVC = new URLSearchParams(location.search).get('svc') || (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port !== '8792' ? 'ws://127.0.0.1:8792/ws' : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
const send = m => { if (!NET.ws || NET.ws.readyState !== 1) return false; NET.ws.send(JSON.stringify(m)); return true; };

function buildTables(n) {
  for (let i = 0; i < n && i < L.cells.length; i++) {
    const [x, z] = L.cells[i];
    const t = { no: i + 1, x, z, mode: 'empty', pieces: [], spots: {}, turn: 'r', busy: false, moving: false, watchers: 0, redFig: null, blackFig: null, blackIsBot: false, log: [], posLine: null, posObj: null, legal: [], ply: null, view: null, anon: [] };
    makeTable(t); tables.push(t);
  }
}

// 人：有名字的按 LINUX DO ID 记（坐着的、看着的这一桌桌边的）；远处桌边的人没名字，只按人数摆
const figs = new Map();
function figFor(id, name) {
  let f = figs.get(id);
  if (!f) { f = makeHuman(name); f.userData.pid = id; f.position.copy(doorPos()); figs.set(id, f); }
  else if (name && f !== me) f.userData.name = name;
  f.userData.leaving = false;
  return f;
}
function stripName(f) { if (f.userData.pid && figs.get(f.userData.pid) === f) figs.delete(f.userData.pid); f.userData.pid = null; f.userData.name = ''; }
function dropFig(f) {
  if (f === me) return;
  takeSpot(f, null, null); scene.remove(f); const i = humans.indexOf(f); if (i >= 0) humans.splice(i, 1);
  if (f.userData.pid && figs.get(f.userData.pid) === f) figs.delete(f.userData.pid);
  const s = nameTags.get(f); if (s) { scene.remove(s); nameTags.delete(f); }
  const h = f.userData.hand; if (h) scene.remove(h.arm, h.cap);
  for (const t of tables) { const k = t.anon.indexOf(f); if (k >= 0) t.anon.splice(k, 1); }
}
// 走到门口再消失
async function leaveHall(f) {
  if (f === me || f.userData.leaving) return;
  f.userData.leaving = true; takeSpot(f, null, null);
  await walk(f, pathTo(f.position, doorPos()), 2.8);
  if (f.userData.leaving) dropFig(f);
}
function setFig(t, sd, f) { if (sd === 'r') t.redFig = f; else t.blackFig = f; t.blackIsBot = !!t.blackFig && t.blackFig.userData.kind === 'bot'; }
function dropBot(b) { puff(b.position.clone().setY(.6), 8, '#d6dadf', .8); removeBot(b); }
function placeBot(t, sd, tier) {
  const b = makeBot(tier); b.position.copy(tw(t, 0, 0, sd === 'r' ? BOT_Z : -BOT_Z)); b.rotation.y = sd === 'r' ? TURN + Math.PI : TURN;
  const s1 = b.scale.x; b.scale.setScalar(.01); tween(420, k => b.scale.setScalar(Math.max(.01, s1 * k)), easeOut);
  return b;
}
// 一个座位：服务说是谁（人、几级的电脑、空着），就把谁放上去；原来坐着的人站到桌边，或者走掉
function syncSeat(t, sd, sv, crowdIds) {
  const cur = figOf(t, sd);
  if (!sv) { if (cur) { setFig(t, sd, null); offSeat(t, sd, cur, crowdIds); } return; }
  if (sv.kind === 'bot') {
    if (cur && cur.userData.kind === 'bot' && cur.userData.tier === sv.tier) return;
    if (cur) offSeat(t, sd, cur, crowdIds);
    setFig(t, sd, placeBot(t, sd, sv.tier));
    return;
  }
  if (cur && cur.userData.pid === sv.id) { cur.userData.away = !!sv.away; if (cur.userData.state !== 'sit' && !cur.userData.moving) seatHop(t, sd, cur); return; }
  if (cur) offSeat(t, sd, cur, crowdIds);
  let f = figs.get(sv.id);
  // 远处的桌：从桌边没名字的人里挑一个坐上去（就是他抢到了座位），没有就从门口进来
  if (!f && t !== lockT && t.anon.length) { f = t.anon.pop(); f.userData.pid = sv.id; f.userData.name = sv.name; figs.set(sv.id, f); }
  f = f || figFor(sv.id, sv.name); f.userData.leaving = false; f.userData.away = !!sv.away;
  setFig(t, sd, f); takeSpot(f, null, null);
  if (!NET.seen) { f.position.copy(sd === 'r' ? redSeat(t) : blackSeat(t)); f.rotation.y = seatYaw(sd); setState(f, 'sit'); }
  else seatHop(t, sd, f);
}
async function seatHop(t, sd, f) { f.userData.moving = true; await hop(f, sd === 'r' ? redSeat(t) : blackSeat(t), seatYaw(sd), 'sit'); f.userData.moving = false; }
function offSeat(t, sd, f, crowdIds) {
  if (f.userData.kind === 'bot') { dropBot(f); return; }
  reach(f, null);
  if (f === me || (crowdIds && crowdIds.includes(f.userData.pid))) { standAside(f, t, sd); return; }
  // 远处的桌：站起来变成桌边没名字的人；人数多了，syncAnon 会让多的人走掉
  if (t !== lockT) { stripName(f); standAside(f, t, sd); t.anon.push(f); return; }
  leaveHall(f);
}
// 从座位上起来，跳到自己那一边的桌边站着
async function standAside(f, t, sd) {
  const k = freeSpot(t, sd); takeSpot(f, t, k); const p = k ? spotPos(t, k) : tw(t, sd === 'r' ? 1.4 : -1.4, 0, 0);
  f.userData.moving = true; await hop(f, p, Math.atan2(t.x - p.x, t.z - p.z), 'stand'); f.userData.moving = false;
}
// 看着的这一桌：桌边的人挂名字。原来没名字的人直接起上名字（不用从门口再走进来），多的走掉
function syncCrowd(t, crowd) {
  const ids = new Set(crowd.map(c => c.id));
  for (const c of crowd) {
    if (c.id === NET.myId) continue;
    let f = figs.get(c.id);
    if (!f && t.anon.length) { f = t.anon.pop(); f.userData.pid = c.id; f.userData.name = c.name; figs.set(c.id, f); }
    f = f || figFor(c.id, c.name);
    f.userData.leaving = false; f.userData.name = c.name; f.userData.away = !!c.away;
    if (f.userData.table !== t && !f.userData.moving && f.userData.state !== 'sit') walkTo(f, t, NETCFG.opponent === 'bot' ? 'r' : null);
  }
  for (const f of t.anon.splice(0)) leaveHall(f);
  for (const f of Object.values(t.spots)) if (f && f !== me && f.userData.state !== 'sit' && !ids.has(f.userData.pid)) leaveHall(f);
}
// 远处的桌：桌边按人数站几个没名字的人（最多 10 个）；第一次进大厅时直接站好，之后有人来就从门口走过来
function syncAnon(t, n, instant) {
  n = Math.min(n, 10);
  t.anon = t.anon.filter(f => humans.includes(f) && !f.userData.leaving);
  while (t.anon.length > n) leaveHall(t.anon.pop());
  while (t.anon.length < n) {
    const k = freeSpot(t); if (!k) break;
    const f = makeHuman(''); t.anon.push(f);
    if (instant) { takeSpot(f, t, k); f.position.copy(spotPos(t, k)); f.rotation.y = Math.atan2(t.x - f.position.x, t.z - f.position.z); }
    else { f.position.copy(doorPos()); walkTo(f, t); }
  }
}
// 锁到一桌：等服务的 table 消息来了再给桌边的人起名字（syncCrowd）
function toNamed(t) { t.named = true; }
// 离开一桌：桌边的人摘掉名字，按人数摆；这一桌的状态以后照大厅摘要
function toAnon(t) {
  t.named = false; t.view = null;
  for (const f of Object.values(t.spots)) if (f && f !== me && f.userData.kind === 'human' && f.userData.state !== 'sit') { stripName(f); t.anon.push(f); }
}

// 大厅摘要：每张桌谁坐、局面、几个人在看
function applyRoom(room) {
  NET.room = room; pool = Math.max(0, room.pool - room.paid);
  if (!tables.length) { buildTables(room.tables.length); updateDims(); }
  for (const ts of room.tables) {
    const t = tables[ts.no - 1]; if (!t) continue;
    t.watchers = ts.watchers; t.sum = ts;
    const empty = !ts.seats[0] && !ts.seats[1];
    t.mode = empty ? 'empty' : ts.seats.some(s => s && s.kind === 'bot') ? 'pve' : 'pvp';
    const map = empty && !ts.pos ? boardTexDim : boardTex; if (t.boardMat.map !== map) { t.boardMat.map = map; t.boardMat.needsUpdate = true; }
    if (t.view) continue; // 看着的这一桌照 table 消息
    ['r', 'b'].forEach((sd, i) => syncSeat(t, sd, ts.seats[i], null));
    syncBoard(t, ts.pos, ts.last, null, ts.moves);
    if (t !== lockT) syncAnon(t, ts.watchers, !NET.seen);
  }
  NET.seen = true;
}
// 看着的这一桌（坐着下的那一桌也是）
function applyTable(v) {
  const t = tables[v.no - 1]; if (!t || (t !== lockT && t !== myTable)) return;
  const fresh = !t.view; t.view = v;
  const crowdIds = v.crowd.map(c => c.id), side = v.turn === 1 ? 'b' : 'r';
  ['r', 'b'].forEach((sd, i) => syncSeat(t, sd, v.seats[i], crowdIds));
  syncCrowd(t, v.crowd);
  syncBoard(t, v.pos, v.last, v.log, v.log.length);
  t.moveLeft = v.moveLeft; t.moveAt = performance.now(); t.moveSide = side;
  syncMarks(t, v.pos && !v.result ? v.advice : [], v.last, side);
  // 自己这一局下完：失败、和棋写一句（获胜由服务的动态写）；头顶冒「获胜」「失败」。还开着的离座、认输确认收起（局已经结束了）
  if (t === myTable && v.result && t.resultSeen !== v.commit) {
    t.resultSeen = v.commit; const w = v.result.winner;
    if (isShown($('leaveAsk')) && (askKind === 'leave' || askKind === 'resign')) hideAsk();
    // 刚连上（刷新、重连）时这一局已经下完：状态里写着结果，不再冒字、放声音
    if (!fresh && v.result.reason !== 'Aborted') {
      if (w === null) feed('本局和棋，不扣除奖励', 'me');
      else if ((w === 0 ? 'r' : 'b') !== mySide) { SND.lose(); const opp = v.seats[w]; feed(opp && opp.kind === 'human' ? `本局负于 ${opp.name}，不扣除奖励` : '本局失败，不扣除奖励', 'me'); floatText(me.position.clone().add(V3(0, 1.6, 0)), '失败', 'normal'); }
      else floatText(me.position.clone().add(V3(0, 1.6, 0)), '获胜', 'amber');
    }
  }
  if (fresh) logDirty = true;
  propsDirty = true; logDirty = true; renderSheet(true); renderBounty();
}
function onYou(y) {
  const was = myTable; NET.you = y;
  if (y.seat) {
    myTable = tables[y.seat.table - 1]; mySide = y.seat.side === 0 ? 'r' : 'b';
    if (was !== myTable) { view.yaw = sideYaw(mySide); if (lockT && lockT !== myTable) quitTable(lockT); if (lockT !== myTable) { lockT = myTable; toNamed(myTable); } setZoom(0); aimTable(); }
  } else if (was) { myTable = null; clearDots(); selected = null; legal = []; reach(me, null); hideConfirm(); }
  renderSheet(true); if (isShown($('rules'))) renderRules();
}
function onHello(m) {
  Object.assign(NETCFG, m.cfg || {});
  NET.myId = m.you.id; NET.notes = m.notes || [];
  me.userData.pid = NET.myId; me.userData.name = m.you.name; figs.set(NET.myId, me);
  applyRoom(m.room); onYou(m.you);
  // 告诉服务这个网页有「再来一局」按钮（没说的旧网页，服务下完照旧自动接着下）
  send({ t: 'caps', again: true });
  // 重连：排行榜开着就再要一次
  if (isShown($('rank'))) send({ t: 'rank', on: true });
  if (!NET.greeted) { NET.greeted = true; for (const n of NET.notes) feed(n, 'me'); }
  // 重连：服务记着你在看哪一桌；这边已经锁着别的桌就再说一声
  if (m.you.watching && !lockT) focusTable(tables[m.you.watching - 1], true);
  else if (lockT && lockT !== myTable && m.you.watching !== lockT.no) send({ t: 'watch', table: lockT.no });
  if (document.hidden) send({ t: 'visible', on: false });
  ungate(); NET.retry = 0; NET.live = true; hudTick();
}
function onEvent(ev) {
  const mine = ['box', 'box-void', 'left', 'yield', 'seated', 'grab-lost', 'replaced'].includes(ev.kind), hot = ['win', 'bounty', 'grab', 'boxes'].includes(ev.kind);
  feed(ev.text, mine ? 'me' : hot ? 'hot' : '');
  const t = ev.no ? tables[ev.no - 1] : null;
  if (ev.kind === 'seated') { followLabel(me, '已入座', 'amber'); grabbing = null; renderSheet(true); }
  if (ev.kind === 'grab-lost' || (ev.kind === 'grab' && grabbing && grabbing.t === t)) { grabbing = null; renderSheet(true); }
  if (t && ev.kind === 'bounty') { (t.btyDone || (t.btyDone = new Map())).set(ev.key, { name: ev.name, bot: !!ev.bot, side: ev.side, at: performance.now() }); }
  if (!t || !shown(t)) return;
  // 获胜：奖池那一摞飞几沓给赢的人
  if (ev.kind === 'win' && ev.who === NET.myId) SND.win();
  if (ev.kind === 'win' && ev.pay > 0) {
    const f = figs.get(ev.who); if (!f) return;
    const target = payTarget(f), n = Math.max(1, Math.round(MAX_BUN * ev.pay / Math.max(1, NET.room ? NET.room.pool : 1)));
    flyBundles(n, target).then(() => { popAt(f); floatText(target().add(V3(0, .45, 0)), `+${fmt(ev.pay)}`, 'amber'); if (f === me) flash(.15); });
  }
  // 开盲盒：中了的人头顶冒一个（你自己的另有一个弹窗）
  if (ev.kind === 'boxes' && ev.got) Object.entries(ev.got).forEach(([o, v], i) => { const f = figs.get(o); if (f && o !== NET.myId) setTimeout(() => popBag(f, v, 1), i * 180); });
}
function onGrab(m) {
  const t = tables[m.no - 1]; if (!t) return;
  const g = grabbing = { t, sd: m.side === 0 ? 'r' : 'b', t0: performance.now(), ms: m.ms, clicked: false }; SND.grab();
  if (lockT === t && zoomLv !== 0) setZoom(0);
  renderSheet(true);
  setTimeout(() => { if (grabbing === g) { grabbing = null; renderSheet(true); } }, m.ms + 800);
}
// 棋手的手停在哪个子上：大家都看得到（推荐要赶在这之前）
function onHand(m) {
  const t = tables[m.no - 1]; if (!t || t === myTable || !shown(t)) return;
  const f = figOf(t, m.side === 0 ? 'r' : 'b'); if (!f || f.userData.kind !== 'human') return;
  const p = pieceAt(t, fileOf(m.from), rankOf(m.from)); if (!p) return;
  reach(f, gripAt(f, p.mesh.position, .07), COL.white);
  clearTimeout(f.userData.handT); f.userData.handT = setTimeout(() => { if (!t.moving) reach(f, null); }, 1400);
}
function onEmote(m) { if (m.who === NET.myId) return; const f = figs.get(m.who); if (f) { say(f, emoItem(m.e)); SND.pop(); } }
function onError(m) {
  if (m.for === 'emote') { emoNote(m.message); return; }
  feed(m.message, 'me');
  if (m.for === 'grab') { grabbing = null; renderSheet(true); }
  // 走子被拒：子摆回去
  for (const t of tables) if (t.expect) { t.expect = null; setPieces(t, t.posLine, t.log); refreshBoard(t); }
}
function onMsg(m) {
  switch (m.t) {
    case 'ping': send({ t: 'pong', n: m.n }); break;
    case 'nonce': identify(m.nonce); break;
    case 'denied':
      if (m.why === 'not_in_scope' || m.why === 'missing') { NET.wanted = false; gate(m.message); }
      else if (m.nonce) identify(m.nonce); else gate(m.message, '重试', () => connect());
      break;
    case 'hello': onHello(m); break;
    case 'room': applyRoom(m); break;
    case 'table': applyTable(m); break;
    case 'you': onYou(m.you); break;
    case 'voucher': queueVoucher(m); break;
    case 'event': onEvent(m); break;
    case 'grab': onGrab(m); break;
    case 'box': showBagPop(m.got, m.n); break;
    case 'rank': NET.rank = m; renderRank(); break;
    case 'hand': onHand(m); break;
    case 'emote': onEmote(m); break;
    case 'error': onError(m); break;
  }
}

// ---------- 进门：在红包页里、登录了、在领取范围里，点「进入大厅」才问身份（第一次会弹许可） ----------
// 红包说明：发红包的人、对手、每步限时、奖励、加成、观战。进门时先看到（第一次进大厅以前），规则页最上面也有。
// 进门前按红包页给的参数算（只用来显示）；连上服务以后 NETCFG 照服务的配置
const HB = { info: null };
function cfgFromHongbao(h) {
  const p = h.params || {}, step = h.step || '0.01', total = Math.round(Number(h.pool || 0) / Number(step));
  const int = (v, lo, hi, d) => (Number.isSafeInteger(v) && v >= lo && v <= hi ? v : d);
  NETCFG.step = step; NETCFG.unit = h.points ? h.points.unit : h.unit;
  NETCFG.pay = { cap: int(p.cap, 1, Math.max(1, total), Math.floor(total / 30)), wins: int(p.wins, 1, 10, 5), bonus: int(p.bonus, 0, 3, 1) };
  NETCFG.tables = int(p.tables, 1, 8, 8);
  NETCFG.opponent = typeof p.bot === 'boolean' ? (!p.bot ? 'human' : p.botOnly === true ? 'bot' : 'either') : p.opponent === 'bot' || p.opponent === 'human' ? p.opponent : 'either';
  NETCFG.level = p.level === '1' ? 1 : p.level === '3' ? 3 : 2;
  NETCFG.moveMs = { 20: 20000, 30: 30000, 60: 60000 }[p.limit] || (p.clock === 'standard' || p.clock === 'slow' ? 60000 : 30000);
}
function infoHTML() {
  const h = HB.info, unit = ` ${NETCFG.unit}`, lv = `电脑 ${NETCFG.level || 2} 级`;
  const opp = NETCFG.opponent === 'human' ? '只和真人下' : NETCFG.opponent === 'bot' ? `只和电脑下；${lv}` : `真人或电脑，坐下后自己选；${lv}`;
  const rows = [['对手', opp], ['每步', `${Math.round((NETCFG.moveMs || 30000) / 1000)} 秒，超时就离开座位`],
    ['奖励', `赢一局拿一份：第 1 胜 ${fmt(winCap(1))}，逐次增加，第 ${LEVELS()} 胜 ${fmt(winCap(LEVELS()))}${unit}；每人最多 ${fmt(PER_HEAD())}${unit}`]];
  if (NETCFG.pay.bonus) rows.push(['加成', '连胜、吃车马炮、悬赏，赢了才发']);
  rows.push(['观战', '可以给棋手提建议，被采用得盲盒']);
  const who = h && h.sender, av = who && who.avatar ? `<img src="${esc(who.avatar)}" alt="">` : `<span>${esc(((who && who.name) || '红')[0])}</span>`;
  const head = who ? `<div class="hbwho"><i class="av">${av}</i><div><b>${esc(who.name)} 发的红包</b><small>混乱揭棋 · ${NETCFG.tables || 8} 张棋桌</small></div></div>` : '';
  return `<div class="hbinfo">${head}<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>`;
}
function gate(text, btn, onBtn) {
  // 第一次进大厅以前，门口一直摆着红包说明
  const info = $('gateInfo'), showInfo = !!HB.info && !NET.greeted;
  info.hidden = !showInfo; if (showInfo) { const html = infoHTML(); if (info._html !== html) { info.innerHTML = html; info._html = html; } }
  $('gate').classList.toggle('withinfo', showInfo);
  $('gateText').hidden = !text;
  $('gateText').textContent = text; const b = $('gateBtn'); b.hidden = !btn;
  if (btn) { b.textContent = btn; b.onclick = () => { b.disabled = true; setTimeout(() => (b.disabled = false), 1500); onBtn(); }; }
  showEl($('gate'), POSE.drop);
}
const ungate = () => hideEl($('gate'), POSE.drop);
async function startHb() {
  if (!window.hb) { gate('请在红包页里打开混乱揭棋'); return; }
  gate('正在接上红包页…');
  const r = await hb.ready();
  HB.info = r.hongbao; cfgFromHongbao(r.hongbao);
  const m = await hb.me();
  if (!m.signedIn) { gate('登录后进入混乱揭棋', '登录', () => hb.login()); if (!NET.meHooked) { NET.meHooked = true; hb.on('me', x => { if (x.signedIn && !NET.wanted) startHb(); }); } return; }
  if (m.open === false && m.why === 'not_in_scope') { gate('你不在这个红包的领取范围内'); return; }
  gate(HB.info ? '' : '进入混乱揭棋大厅，可以下棋、观战，也可以给棋手提建议', '进入大厅', () => connect());
}
async function identify(nonce) {
  const id = await hb.identity({ nonce });
  if (!id.identified) {
    NET.wanted = false; if (NET.ws) NET.ws.close();
    if (id.reason === 'login') gate('登录后进入混乱揭棋', '登录', () => hb.login());
    else gate(id.reason === 'denied' ? '需要允许混乱揭棋确认你的身份，才能进入大厅' : id.message || '身份确认没有完成，请重试', '重试', () => connect());
    return;
  }
  send({ t: 'auth', token: id.token });
}
// 断了就重连：1、2、4…最多 15 秒，再乘 0.5–1.5 的随机数（服务重启时几百个网页不会一起连回来）
function connect() {
  NET.wanted = true; SND.unlock();
  if (NET.retry) gate('连接已断开，正在重新连接…'); else gate('正在连接…');
  const ws = NET.ws = new WebSocket(SVC);
  NET.lastMsg = performance.now();
  ws.onmessage = e => { NET.lastMsg = performance.now(); try { onMsg(JSON.parse(e.data)); } catch (err) { console.error(err); } };
  ws.onclose = () => lost(ws);
}
// 连接断了：停下手里的事，等连回来照服务的局面重摆（排着的动画不再补播，没回答的那一步摆回去）
function lost(ws) {
  if (NET.ws !== ws) return;
  NET.live = false; grabbing = null;
  cancelAll();
  for (const t of tables) {
    t.snap = true;
    if (t.expect) { t.expect = null; if (t.posLine) { setPieces(t, t.posLine, t.log); refreshBoard(t); } }
  }
  if (!NET.wanted) return;
  const wait = Math.min(15000, 1000 * 2 ** NET.retry++) * (.5 + Math.random());
  gate('连接已断开，正在重新连接…'); setTimeout(connect, wait);
}
// 浏览器发现不了的断线（手机换网、电脑睡醒）：服务每 15 秒发一次心跳，25 秒什么都没收到就自己断开重连；
// 自己走了一步、5 秒还没有任何回音，也马上重连（每步只有几十秒，不能干等心跳）
function checkAlive() {
  const ws = NET.ws, now = performance.now(), t = myTable;
  if (!ws || !NET.live || ws.readyState !== 1) return;
  const lostMove = t && t.expect && t.expectAt && NET.lastMsg < t.expectAt && now - t.expectAt > 5000;
  if (now - NET.lastMsg < 25000 && !lostMove) return;
  ws.onclose = null; ws.onmessage = null; try { ws.close(); } catch (e) { /* 已经断了 */ }
  lost(ws);
}
setInterval(checkAlive, 1000);
// 凭证：服务签好推过来，马上交给判定器（红包站记上待结算）。交不上就过一会儿再交，只留最新的一张；
// 红包站已经记上这么多了（重连时服务会补发最新的一张）就不再交，省一次判定
function queueVoucher(m) { NET.queued = { voucher: m.voucher, got: m.got, claim: m.claim }; pumpVoucher(); }
async function pumpVoucher() {
  if (NET.submitting || !NET.queued || !window.hb) return;
  NET.submitting = true; const item = NET.queued; NET.queued = null;
  try {
    const mine = await hb.myView().catch(() => null);
    if (!item.claim && mine && mine.data && (mine.data.paid ?? -1) >= item.got) return;
    const r = await hb.submit(item.voucher);
    if (r.judged) { if (item.claim) feed(r.claimed ? `领取 ${r.amount} ${r.unit}` : (r.reply || '已领取'), 'me'); return; }
    if (['cooldown', 'busy', 'try_later', 'judge_failed', 'away', 'unconfirmed'].includes(r.reason)) { NET.queued = NET.queued || item; setTimeout(pumpVoucher, (r.reason === 'away' ? 5 : Math.max(1, r.seconds || 3)) * 1000); return; }
    if (r.reason === 'human_check') feed('这个红包开了人机验证，网页无法自动记上奖励，请发红包的人关闭人机验证', 'me');
    else if (r.reason !== 'already_claimed') feed(r.message || '奖励没有记上，请刷新网页重试', 'me');
  } finally { NET.submitting = false; if (NET.queued) setTimeout(pumpVoucher, 500); }
}
function standUp() { send({ t: 'stand' }); }

function showBagPop(v, n) {
  const el = $('bagPop'); el.className = 'bagpop shake'; showEl(el, POSE.pop, SPRING); $('bagNum').textContent = n > 1 ? `正在开启 ${n} 个盲盒` : '正在开启盲盒'; $('bagSub').textContent = '';
  setTimeout(() => { if (v > 0) SND.box(); el.classList.remove('shake'); el.classList.add(v > 0 ? 'hit' : 'miss'); $('bagNum').textContent = v > 0 ? `+${fmtS(v)}` : '未中奖'; $('bagSub').textContent = v > 0 ? '已记入，统一发放' : ''; }, 1000);
  setTimeout(() => hideEl(el, POSE.pop), 2900);
}
// 一个盲盒在头顶冒出来、打开：中了金光一闪、飘出数字、钞票飞过去；空的就灰掉、冒一小股烟
const bagTex = (() => {
  const box = (x, a, b, w, h, r) => { x.beginPath(); if (x.roundRect) x.roundRect(a, b, w, h, r); else x.rect(a, b, w, h); x.fill(); };
  const mk = (body, lid, mark) => { const [c, x] = mkCanvas(96, 112);
    x.fillStyle = body; box(x, 14, 46, 68, 58, 8); x.fillStyle = lid; box(x, 7, 28, 82, 22, 7);
    x.fillStyle = mark; x.fillRect(7, 46, 82, 5); x.font = `900 40px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('?', 48, 79); return tex(c); };
  return { red: mk('#c8372d', '#e04a3e', '#f2c14e'), gray: mk('#9aa0a8', '#b3b8bf', '#e3e6ea') };
})();
function popBag(f, v, n) {
  const sp = new T.Sprite(new T.SpriteMaterial({ map: bagTex.red, transparent: true, depthTest: false })); sp.renderOrder = 890;
  const at = () => { f.userData.headTop.getWorldPosition(sp.position); sp.position.y += .42; return sp.position; };
  at(); sp.scale.setScalar(.01); scene.add(sp);
  tween(260, k => { at(); sp.scale.set(.2 * k, .23 * k, 1); }, easeOut).then(() => pause(420)).then(() => {
    const p = at().clone();
    if (v > 0) {
      splash(f.position.clone().setY(.03), '#f2c14e', true); floatText(p.clone().add(V3(0, .1, 0)), `+${fmtS(v)}`, 'amber');
      if (f === me) flash(.15);
      payFly(payTarget(f)).then(() => popAt(f));
      return tween(420, k => { at(); sp.scale.set(.2 * (1 + k * .6), .23 * (1 + k * .6), 1); sp.material.opacity = 1 - k; }, easeOut);
    }
    sp.material.map = bagTex.gray; floatText(p.clone().add(V3(0, .05, 0)), '未中奖', 'normal', 1300); puff(p, 4, '#c7ccd3', .35);
    return tween(500, k => { at(); sp.scale.set(.2 * (1 - k * .5), .23 * (1 - k * .5), 1); sp.material.opacity = 1 - k; });
  }).then(() => { scene.remove(sp); sp.material.dispose(); });
}
// 轮到谁，谁头上冒“…”（只在看的那一桌）
const bubbles = new Map();
function stepBubbles() {
  const t = view.mode === 'table' ? view.table : null; let who = null;
  if (t && t.mode !== 'empty' && !t.busy && t.pieces.length) { const f = figOf(t, t.turn); if (f && f !== me && f.userData.kind === 'human' && f.userData.state === 'sit' && (f.position.x - t.x) * Math.sin(cam.yaw) + (f.position.z - t.z) * Math.cos(cam.yaw) < 0) who = f; }
  humans.forEach(h => { h.userData.think = h === who ? 1 : 0; });
}
// 名字气泡：离得够近（一个单位大于 70 像素）才出来，所以全厅看时不乱；被让开的近处小人没有
const nameTags = new Map(), NAME_PX = 25;
function stepNames() {
  const vt = view.mode === 'table' ? view.table : null, t2 = Math.tan(cam.fov * Math.PI / 360), H = D.H;
  for (const f of humans) {
    const u = f.userData; let s = nameTags.get(f);
    if (!u.name && f !== me) { if (s) s.visible = false; continue; }
    const ppu = H / (2 * camera.position.distanceTo(f.position) * t2), a = clamp((ppu - 70) / 40, 0, 1) * clamp((u.opacity - .5) * 2, 0, 1);
    if (a < .02 || !f.visible || u.state === 'fly') { if (s) s.visible = false; continue; }
    const ring = vt && f !== me && liveInk.has(u.pid) && u.table === vt ? inkOf(vt, u.pid) : null;
    const nb = vt ? bagsOf(vt, u.pid) : 0, text = (f === me ? '你' : shortName(u.name)) + (u.think ? ' …' : ''), aw = f !== me && !!u.away, key = text + '|' + ring + '|' + nb + '|' + aw;
    if (!s) { s = new T.Sprite(new T.SpriteMaterial({ sizeAttenuation: false, depthTest: false, transparent: true })); s.center.set(.5, 0); s.renderOrder = 880; scene.add(s); nameTags.set(f, s); }
    if (s.userData.key !== key) { s.userData.key = key; if (s.material.map) s.material.map.dispose(); s.material.map = bubbleTexture(text, ring, f === me, nb, aw); s.material.needsUpdate = true; }
    const m = s.material.map.userData; u.headTop.getWorldPosition(s.position); s.position.y += .03 * (u.s0 || 1);
    const sy = NAME_PX * m.h / m.bh * 2 * t2 / H; s.scale.set(sy * m.w / m.h, sy, 1); s.material.opacity = a; s.visible = true;
  }
}

function stepPlate() {
}

// ---------- 表情和快捷消息 ----------
// 表情是自己画的一套（不用手机自带 emoji：各家长得不一样，旧手机还可能显示不出来）。
// 每个表情是一组图形：c 圆、e 椭圆、p 填色的路径、l 只描线的路径；同一组既画成网页里的 SVG，也画到 3D 气泡的画布上
const EINK = '#22262b', EFACE = '#ffe7a3', ETEAR = '#7cc0ee', EFACE0 = [['c', 24, 24, 19, EFACE, EINK]];
const EMOTES = [
  { id: 'good', name: '赞', ops: [['p', 'M9 22h8v19H9z', '#f2c14e', EINK], ['p', 'M17 22h4.5l5-10c3-1.2 5.6.8 4.4 4.2L29.5 22h8c3 0 4.6 2.8 3.4 5.4l-3.4 10.2c-.8 2.2-2.2 3.4-4.4 3.4H17z', '#fbfaf6', EINK]] },
  { id: 'smile', name: '微笑', ops: [...EFACE0, ['c', 17.5, 20, 2.4, EINK], ['c', 30.5, 20, 2.4, EINK], ['l', 'M16 28c3.5 5 12.5 5 16 0', EINK]] },
  { id: 'wow', name: '惊讶', ops: [...EFACE0, ['c', 17, 19, 2.9, EINK], ['c', 31, 19, 2.9, EINK], ['e', 24, 31, 4, 5, EINK]] },
  { id: 'ask', name: '疑问', ops: [...EFACE0, ['c', 17.5, 21, 2.4, EINK], ['c', 30.5, 21, 2.4, EINK], ['l', 'M18 31.5h11', EINK], ['l', 'M13.5 14.5l7.5-2.5', EINK]] },
  { id: 'sweat', name: '流汗', ops: [...EFACE0, ['l', 'M14.5 20.5h6M27.5 20.5h6', EINK], ['l', 'M17 29c3 3 11 3 14 0', EINK], ['p', 'M37.5 7.5c3 4 4.2 7 2.2 9s-5.4.2-4.4-3c.4-2 1.2-4 2.2-6z', ETEAR, EINK]] },
  { id: 'sad', name: '难过', ops: [...EFACE0, ['c', 17.5, 21, 2.4, EINK], ['c', 30.5, 21, 2.4, EINK], ['l', 'M17 33c3-4 11-4 14 0', EINK], ['p', 'M14 25c1.2 3 2.2 5 .2 6.2s-3.6-1-2.4-3.2z', ETEAR, EINK]] },
  { id: 'fire', name: '厉害', ops: [['p', 'M24 4c3 7 11 11 11 21a11 11 0 0 1-22 0c0-6 4-9 6-13 1 3 3 5 5 6 0-5-1-9 0-14z', '#f08a2c', EINK], ['p', 'M24 25c2 3 6 5 6 9a6 6 0 0 1-12 0c0-3 3-6 6-9z', '#ffd24a']] },
  { id: 'heart', name: '感谢', ops: [['p', 'M24 41S7 30 7 18.5a8.5 8.5 0 0 1 17-2.5 8.5 8.5 0 0 1 17 2.5C41 30 24 41 24 41z', '#e0544a', EINK]] },
];
const PHRASES = ['你好', '好棋', '这步妙', '想好再走', '请快一点', '谢谢建议', '承让', '再来一局'];
const emoItem = id => (id[0] === 'e' ? Object.assign({ kind: 'e', id }, EMOTES.find(x => x.id === id.slice(2))) : { kind: 't', id, text: PHRASES[+id.slice(2)] });
const emoSVG = (e, px) => `<svg width="${px}" height="${px}" viewBox="0 0 48 48" aria-hidden="true">${e.ops.map(o => o[0] === 'c' ? `<circle cx="${o[1]}" cy="${o[2]}" r="${o[3]}" fill="${o[4]}"${o[5] ? ` stroke="${o[5]}" stroke-width="2.6"` : ''}/>` : o[0] === 'e' ? `<ellipse cx="${o[1]}" cy="${o[2]}" rx="${o[3]}" ry="${o[4]}" fill="${o[5]}"/>` : o[0] === 'p' ? `<path d="${o[1]}" fill="${o[2]}"${o[3] ? ` stroke="${o[3]}" stroke-width="2.6" stroke-linejoin="round"` : ''}/>` : `<path d="${o[1]}" fill="none" stroke="${o[2]}" stroke-width="2.6" stroke-linecap="round"/>`).join('')}</svg>`;
function drawEmote(x, e, cx, cy, px) {
  x.save(); x.translate(cx - px / 2, cy - px / 2); x.scale(px / 48, px / 48); x.lineWidth = 2.6; x.lineCap = 'round'; x.lineJoin = 'round';
  for (const o of e.ops) {
    if (o[0] === 'c' || o[0] === 'e') { x.beginPath(); if (o[0] === 'c') x.arc(o[1], o[2], o[3], 0, Math.PI * 2); else x.ellipse(o[1], o[2], o[3], o[4], 0, 0, Math.PI * 2); x.fillStyle = o[0] === 'c' ? o[4] : o[5]; x.fill(); if (o[0] === 'c' && o[5]) { x.strokeStyle = o[5]; x.stroke(); } }
    else if (o[0] === 'p') { const p = new Path2D(o[1]); x.fillStyle = o[2]; x.fill(p); if (o[3]) { x.strokeStyle = o[3]; x.stroke(p); } }
    else { x.strokeStyle = o[2]; x.stroke(new Path2D(o[1])); }
  }
  x.restore();
}
// 气泡：白底、尖角朝下，和名字气泡一样的样子，大一号。贴在棋盘边上时后面带名字
function sayTexture(item, name) {
  const px = 34, isE = item.kind === 'e', [, x0] = mkCanvas(8, 8), sub = name ? ` · ${name}` : '';
  x0.font = `700 ${px}px ${FONT}`; const tw = isE ? 0 : x0.measureText(item.text).width; x0.font = `500 ${Math.round(px * .8)}px ${FONT}`; const sw = sub ? x0.measureText(sub).width : 0;
  const ip = 70, bh = isE ? 92 : Math.ceil(px * 1.7), w = Math.max(bh, Math.ceil((isE ? ip : tw) + sw + (isE ? 22 : px * 1.2))), tail = 13, h = bh + tail + 6;
  const [c, x] = mkCanvas(w, h), a = 3, b = 3, r = (bh - 6) / 2, cx = w / 2;
  x.beginPath(); x.moveTo(a + r, b); x.lineTo(w - a - r, b); x.arc(w - a - r, b + r, r, -Math.PI / 2, Math.PI / 2);
  x.lineTo(cx + 10, b + 2 * r); x.lineTo(cx, b + 2 * r + tail); x.lineTo(cx - 10, b + 2 * r); x.lineTo(a + r, b + 2 * r); x.arc(a + r, b + r, r, Math.PI / 2, Math.PI * 1.5); x.closePath();
  x.fillStyle = '#ffffff'; x.fill(); x.strokeStyle = '#d3d8de'; x.lineWidth = 2.5; x.stroke();
  const x1 = (w - (isE ? ip : tw) - sw) / 2, cy = b + r + 1;
  if (isE) drawEmote(x, item, x1 + ip / 2, cy, ip); else { x.font = `700 ${px}px ${FONT}`; x.fillStyle = COL.ink; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText(item.text, x1, cy + 1); }
  if (sub) { x.font = `500 ${Math.round(px * .8)}px ${FONT}`; x.fillStyle = '#5a6069'; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText(sub, x1 + (isE ? ip : tw), cy + 1); }
  const t = tex(c); t.userData = { w, h, bh }; return t;
}
// 头顶的气泡：约 3 秒，出来时弹一下，最后淡掉；同一个人新发的换掉旧的。
// 近处被镜头让开的人，气泡贴在棋盘靠他那一边、后面带名字；大厅里只显示表情，不显示文字
const says = new Map(), SAY_MS = 3200;
const tableOfFig = f => f.userData.table || tables.find(t => t.redFig === f || t.blackFig === f) || null;
function say(f, item) {
  if (!f || !item) return;
  let e = says.get(f);
  if (!e) { e = { s: new T.Sprite(new T.SpriteMaterial({ sizeAttenuation: false, depthTest: false, transparent: true })) }; e.s.renderOrder = 895; scene.add(e.s); says.set(f, e); }
  e.item = item; e.born = performance.now(); e.key = '';
}
function stepSays(now) {
  if (!says.size) return;
  const t2 = Math.tan(cam.fov * Math.PI / 360), H = D.H, vt = view.mode === 'table' ? view.table : null, edges = [];
  for (const [f, e] of says) {
    const age = now - e.born;
    if (age > SAY_MS || !f.parent) { scene.remove(e.s); if (e.s.material.map) e.s.material.map.dispose(); e.s.material.dispose(); says.delete(f); continue; }
    const u = f.userData, isE = e.item.kind === 'e', tb = tableOfFig(f), edge = !!tb && tb === vt && (u.opacity < .5 || !f.visible);
    if ((!isE && !vt) || (!f.visible && !edge) || u.state === 'fly') { e.s.visible = false; continue; }
    const key = e.item.id + (edge ? '|' + nameOf(f) : '');
    if (e.key !== key) { e.key = key; if (e.s.material.map) e.s.material.map.dispose(); e.s.material.map = sayTexture(e.item, edge ? nameOf(f) : ''); e.s.material.needsUpdate = true; }
    if (edge) {
      const dx = f.position.x - tb.x, dz = f.position.z - tb.z, d = Math.hypot(dx, dz) || 1;
      e.s.position.set(tb.x + dx / d * .62, PIECE_Y + .06, tb.z + dz / d * .62); e.s.center.set(.5, 0);
    } else { u.headTop.getWorldPosition(e.s.position); e.s.position.y += .03 * (u.s0 || 1); }
    const m = e.s.material.map.userData;
    // 名字气泡约 33 像素高，这个气泡整个落在它上面，留 4 像素
    if (!edge) e.s.center.set(.5, -37 / ((isE ? 40 : 30) * m.h / m.bh));
    const k = Math.min(1, age / 240), pop = reduceMotion ? 1 : 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2), far = vt ? 1 : .7;
    const sy = (isE ? 40 : 30) * far * m.h / m.bh * 2 * t2 / H * Math.max(.4, pop);
    e.s.scale.set(sy * m.w / m.h, sy, 1); e.s.material.opacity = Math.min(1, age / 120) * clamp((SAY_MS - age) / 400, 0, 1); e.s.visible = true;
    if (edge) { const ph = (isE ? 40 : 30) * far * m.h / m.bh * Math.max(.4, pop); edges.push({ e, ph, pw: ph * m.w / m.h, p: screenOf(e.s.position) }); }
  }
  // 贴在棋盘边上的几个气泡会挤在一起：先发的在下面，后发的碰到就往上挪一格
  edges.sort((a, b) => a.e.born - b.e.born);
  const placed = [];
  for (const g of edges) {
    let up = 0; const hit = y => placed.some(q => Math.abs(q.x - g.p.x) < (q.w + g.pw) / 2 + 4 && Math.abs(q.y - y) < (q.h + g.ph) / 2 + 2);
    while (hit(g.p.y - g.ph / 2 - up) && up < 400) up += g.ph * .62;
    placed.push({ x: g.p.x, y: g.p.y - g.ph / 2 - up, w: g.pw, h: g.ph }); g.e.s.center.set(.5, -up / g.ph);
  }
}
// 发：按钮点开面板，点一个就发；每 3 秒一条，同一条 10 秒内最多 3 次
let emoReady = 0; const emoHist = [];
function openEmo() {
  const el = $('emoPick'), fb = $('btnEmo').getBoundingClientRect();
  el.style.right = Math.max(12, D.W - fb.right) + 'px'; el.style.bottom = (D.H - fb.top + 10) + 'px';
  el.style.transformOrigin = `calc(100% - ${Math.round(D.W - fb.right - Math.max(12, D.W - fb.right) + fb.width / 2)}px) calc(100% + ${Math.round(10 + fb.height / 2)}px)`;
  $('emoNote').hidden = true; showEl(el, POSE.fab, SPRING);
  $('btnEmo').setAttribute('aria-expanded', 'true'); $('btnEmo').setAttribute('aria-label', '收起表情和消息');
}
function closeEmo() { hideEl($('emoPick'), POSE.fab); $('btnEmo').setAttribute('aria-expanded', 'false'); $('btnEmo').setAttribute('aria-label', '表情和消息'); }
function emoNote(text) { const n = $('emoNote'); n.textContent = text; n.hidden = false; if (MO) MO.animate($('emoPick'), { x: [0, -6, 6, -4, 4, 0] }, { duration: .32 }); }
function sendEmo(id) {
  const now = performance.now();
  if (now < emoReady) { emoNote(`每 3 秒可发送一条，${Math.ceil((emoReady - now) / 1000)} 秒后可再发送`); return false; }
  while (emoHist.length && now - emoHist[0].at > 10000) emoHist.shift();
  if (emoHist.filter(h => h.id === id).length >= 3) { emoNote('同一条 10 秒内最多发送 3 次'); return false; }
  emoHist.push({ id, at: now }); emoReady = now + 3000; closeEmo(); say(me, emoItem(id)); send({ t: 'emote', e: id });
  const ring = $('btnEmo').querySelector('.cd circle'); if (MO) MO.animate(ring, { strokeDashoffset: [0, 1] }, { duration: 3, ease: 'linear' });
  return true;
}
$('emoGrid').innerHTML = EMOTES.map(e => `<button data-e="e:${e.id}" aria-label="${e.name}" title="${e.name}">${emoSVG(e, 36)}</button>`).join('');
$('emoPhr').innerHTML = PHRASES.map((p, i) => `<button data-e="t:${i}">${p}</button>`).join('');
$('emoPick').addEventListener('click', e => { const b = e.target.closest('button[data-e]'); if (b) sendEmo(b.dataset.e); });
$('btnEmo').addEventListener('click', () => (isShown($('emoPick')) ? closeEmo() : openEmo()));

// ---------- HUD ----------
const feedEl = $('feed');
function feed(text, kind) {
  text = String(text).replace(/ {2,}/g, ' ').replace(/ ([，。；：、）」])/g, '$1').replace(/([：（「、，]) /g, '$1').replace(/你 (?=[一-鿿])/g, '你').trim();
  feedLog.push({ at: performance.now(), text, kind }); if (feedLog.length > 60) feedLog.shift(); logDirty = true;
  if (view.mode === 'table' && view.table && !aboutTable(text, view.table) && kind !== 'me') return;
  const li = document.createElement('li'); li.textContent = text; if (kind) li.className = kind;
  feedEl.prepend(li); if (MO) MO.animate(li, { opacity: [0, 1], y: [-8, 0] }, { duration: .26, ease: EASE });
  while (feedEl.children.length > 3) feedEl.lastChild.remove();
  setTimeout(() => { if (!li.isConnected) return; if (MO) whenDone(MO.animate(li, { opacity: 0, y: -8 }, { duration: .3, ease: EASE_IN }), () => li.remove()); else li.remove(); }, 9000);
}
function setMode(mode) {
  const tm = mode === 'table';
  const sh = $('sheet'), parts = () => [...sh.querySelectorAll(':scope > .bar, :scope .props, :scope .emofab')];
  if (tm) { const was = sh.hidden || sh._out; sh._out = false; sh.hidden = false; if (was && MO) MO.animate(parts(), { opacity: [0, 1], y: [24, 0] }, { duration: .3, ease: EASE }); }
  else if (!sh.hidden && !sh._out) { closeDrawer(); closeEmo(); if (MO) { sh._out = true; whenDone(MO.animate(parts(), { opacity: 0, y: 24 }, { duration: .18, ease: EASE_IN }), () => { if (sh._out) { sh.hidden = true; sh._out = false; parts().forEach(settle); } }); } else sh.hidden = true; }
  document.body.classList.toggle('tm', tm); renderTop();
  if (tm) { logDirty = true; [...$('feed').children].forEach(li => { if (view.table && !aboutTable(li.textContent, view.table) && !li.classList.contains('me')) li.remove(); }); renderSheet(true); renderBounty(); pickSheet(); } else { applySheet('bottom'); renderBounty(); }
  computeFree();
}
// 停靠条放哪：两种都试一下，哪种棋盘更大用哪种。手机总在底下
let sheetMode = 'bottom', lastFit = null;
function applySheet(m) { sheetMode = m; $('sheet').classList.toggle('side', m === 'side'); document.body.classList.toggle('sided', m === 'side'); const fd = $('feed'), home = m === 'side' ? $('sheet') : document.body; if (fd.parentNode !== home) home.insertBefore(fd, m === 'side' ? null : $('sheet')); }
function pickSheet() {
  if (view.mode !== 'table' || !view.table || D.W < 720 || FOLD.on) { applySheet('bottom'); computeFree(); return; }
  const t = view.table, ln = lensOf('table'), pts = tablePts(t);
  const tryM = m => { applySheet(m); computeFree(); return fitD(pts, t.x, t.z, SIDE_VIEW + TURN, 6, ln); };
  // 差不多大时用底下那种；右上那种要让棋盘大出一截才值得
  const ds = tryM('side'), db = tryM('bottom'); lastFit = { ds, db };
  if (ds < db * .92) { applySheet('side'); computeFree(); }
}
// 棋盘能用的那块屏幕：顶栏以下；手机上到停靠条为止，横屏时到右边那一条和远近档位的左边为止。
// 手机上看一桌时棋盘贴着底下放，远近档位在上面那块空地的右边，不让宽度；全厅时让出档位那一条
// ---------- 收起界面：棋盘最大一档时，顶栏、远近、悬赏、建议那一行、对局卡都收起来，把地方让给棋盘（手机、电脑都一样） ----------
// 进这一档 3 秒后自动收起；右上角的按钮点一下展开，之后 5 秒没碰上下的组件就再收起（点棋盘走子不算，不推迟）；
// 顶栏里收起按钮外面一圈倒计时，一圈变短走完就收起。
// 画面上有要点的东西（入座、抢座、坐下接着下、和电脑下、确认框、离座询问、规则、抽屉、表情、引导、门口）时一直展开，
// 收起按钮也藏起来：点了也收不起来，不让它一收就弹回来（作者 2026-11-26 选的）。它在顶栏右边那一组的最左边，藏起来别的按钮不挪。
// 收起时还留着下棋常用的：建议卡片那一行（采用、同意、放下）、一行状态（轮到谁、还剩几秒、悬赏几条）、表情按钮，
// 还有棋盘上的流光、光、将军的弧线和提示、左上角的动态、右上角的展开按钮。收起的是顶栏、远近转向、悬赏卡、对局卡。
const FOLD = { on: false, at: 0, from: 0, was: false, first: false };
const foldIn = ms => { FOLD.from = performance.now(); FOLD.at = FOLD.from + ms; };
const foldEligible = () => view.mode === 'table' && !!view.table && zoomLv === 0;
const foldBlocked = () => !!grabbing || $('shActions').children.length > 0 || isShown($('confirmPop')) || isShown($('leaveAsk')) || isShown($('rules')) || isShown($('rank')) || !!drawer || isShown($('emoPick')) || !!guide || isShown($('gate'));
function setFolded(on) {
  if (FOLD.on === on) return; FOLD.on = on;
  document.body.classList.toggle('folded', on); $('btnUnfold').hidden = !on;
  if (view.mode === 'table') { pickSheet(); aimTable(); } else computeFree();
}
function stepFold() {
  const now = performance.now(), ok = foldEligible();
  if (!ok) { $('btnFold').hidden = true; FOLD.was = false; FOLD.at = 0; setFolded(false); return; }
  if (!FOLD.was) { FOLD.was = true; FOLD.first = true; foldIn(3000); }
  const blocked = foldBlocked();
  $('btnFold').hidden = blocked;
  if (blocked) { setFolded(false); FOLD.at = 0; return; }
  if (!FOLD.on && !FOLD.at) foldIn(FOLD.first ? 3000 : 5000);
  if (!FOLD.on && now >= FOLD.at) { setFolded(true); FOLD.at = 0; FOLD.first = false; }
  renderFoldStat();
}
// 点上下的组件才推迟收起；点棋盘走子不算
addEventListener('pointerdown', e => { if (!FOLD.on && FOLD.at && e.target !== canvasEl) foldIn(5000); }, true);
$('btnUnfold').addEventListener('click', () => { setFolded(false); foldIn(5000); });
$('btnFold').addEventListener('click', () => { if (foldBlocked()) return; setFolded(true); FOLD.at = 0; });
$('foldStat').addEventListener('click', e => { if (e.target.closest('.fbty')) { setFolded(false); foldIn(5000); } });
// 收起按钮外面那一圈：还剩多久收起
function stepFoldRing(now) {
  const c = $('foldRing'); if (!c) return;
  const k = !FOLD.on && FOLD.at ? clamp((FOLD.at - now) / Math.max(1, FOLD.at - FOLD.from), 0, 1) : 0;
  c.style.opacity = k > 0 ? '1' : '0'; c.style.strokeDashoffset = String(100 - 100 * k);
}
// 收起时底部那一行状态：轮到谁、还剩几秒；悬赏几条（点它展开看）
function renderFoldStat() {
  const el = $('foldStat'), t = view.table; if (!FOLD.on || !t) return;
  let text = '', urgent = false;
  if (!running(t)) text = t.view && t.view.result ? [resultLine(t.view.result, t === myTable ? mySide : null), nextLine(t, t === myTable)].filter(Boolean).join(' · ') : '等待开局';
  else {
    const f = figOf(t, t.turn), bot = !!f && f.userData.kind === 'bot', left = t.moveLeft != null ? Math.max(0, Math.ceil((t.moveLeft - (performance.now() - t.moveAt)) / 1000)) : null;
    const mine = t === myTable && t.turn === mySide;
    text = (mine ? '轮到你' : bot ? '电脑思考中' : `${sideName(t.turn)} ${f ? nameOf(f) : ''} 思考中`) + (left != null && !bot ? ` · ${left} 秒` : '');
    urgent = mine && left != null && left <= 5;
  }
  const n = running(t) && t.view.bounties ? t.view.bounties.open.length : 0;
  const html = `<span>${esc(text)}</span>${n ? `<button class="fbty">悬赏 ${n}</button>` : ''}`;
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
  el.classList.toggle('urgent', urgent);
}
// 收起、展开时顶栏和远近那一列正在滑（translate 过渡），量位置时扣掉还没滑完的那一截，按停稳后的位置算。
// 不扣的话，展开那一刻量到的是半路上的位置，右边一列和底下一条哪种棋盘更大会算得忽左忽右（2026-11-26 作者连点收起时看到）
function restRect(el) {
  const r = el.getBoundingClientRect(); let dx = 0, dy = 0;
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    const tr = getComputedStyle(e).translate;
    if (tr && tr !== 'none') { const [a, b] = tr.split(' ').map(parseFloat); dx += a || 0; dy += b || 0; }
  }
  return { left: r.left - dx, right: r.right - dx, top: r.top - dy, bottom: r.bottom - dy, width: r.width, height: r.height };
}
function computeFree() {
  const W = D.W, H = D.H, tm = view.mode === 'table', zl = restRect($('zoomBar')).left;
  // 收起界面：上面让出右上角的按钮，下面留出状态和建议卡片那两行（有没有建议都留着，棋盘不跟着跳）
  if (FOLD.on && tm) { Object.assign(free, { x: 0, y: 56, w: W, h: H - 56 - 150 }); return; }
  let top = restRect($('top')).bottom + (tm ? 4 : (W < 720 ? 34 : 0) + 6);
  if (tm && W < 720 && isShown($('bty'))) top = Math.max(top, $('bty').getBoundingClientRect().bottom + 4);
  let x = 0, w = W, h = H - top;
  if (tm && sheetMode === 'side') w = Math.max(240, Math.min($('sheet').getBoundingClientRect().left, zl) - 12), h = H - top - 10;
  else if (tm) { const r = $('props').getBoundingClientRect(); if (r.height) h = Math.max(160, r.top - 4 - top); if (W >= 720) { x = W - zl + 8; w = W - 2 * x; } }
  else if (D.portrait) { const y0 = Math.max(top, restRect($('zoomBar')).bottom + 42); Object.assign(free, { x: 0, y: y0, w: W, h: H - y0 - 12 - (isShown($('btnBackTo')) ? 76 : 0) }); return; }
  else { h = H - top - 12 - (isShown($('btnBackTo')) ? 76 : 0); w = zl - 8; }
  Object.assign(free, { x, y: top, w, h });
}
// ⋯ 里的走子记录：这一桌的走子，夹着这一桌的动态，新的在下面
let logDirty = true, moreOpen = false, drawer = null;
const feedLog = [];
function setMore(on) { if (on) openDrawer('log'); else if (drawer && drawer.kind === 'log') closeDrawer(); }
// 抽屉：对局卡自己长出来的一截。点对局卡上的一边看明细，点 ⟲ 看对局记录；两块之间切换时只换内容，高度跟着变。
// 收起：点 ×、再点一次同一个按钮、点别处、按 Esc；收起的动画是展开倒着播
function syncDrawerTriggers() {
  $('btnMore').setAttribute('aria-expanded', String(!!drawer && drawer.kind === 'log'));
  $('shSt').querySelectorAll('button[data-amt]').forEach(b => b.setAttribute('aria-expanded', String(!!drawer && drawer.kind === 'amt' && drawer.sd === b.dataset.amt)));
}
function openDrawer(kind, sd) {
  const el = $('drawer'), bar = el.parentNode, was = isShown(el), h0 = was ? el.getBoundingClientRect().height : 0;
  if (!view.table || view.mode !== 'table') return;
  drawer = { kind, sd, t: view.table }; moreOpen = kind === 'log'; amtOpen = kind === 'amt' ? sd : null; amtT = view.table; amtKey = '';
  if (isShown($('rules'))) setRules(false);
  if (isShown($('rank'))) setRank(false);
  $('amtPane').hidden = kind !== 'amt'; $('logPane').hidden = kind !== 'log';
  if (kind === 'log') { $('drTitle').textContent = '对局记录'; logDirty = true; } else if (!renderAmt(true)) { closeDrawer(); return; }
  syncDrawerTriggers();
  el._out = false; el.hidden = false; bar.classList.add('open');
  if (kind === 'log') renderLog();
  if (!MO) return;
  if (el._an) el._an.stop();
  el.style.height = ''; const h1 = el.getBoundingClientRect().height;
  const a = el._an = MO.animate(el, { height: [h0 + 'px', h1 + 'px'] }, { duration: .3, ease: EASE });
  MO.animate($('drBody'), { opacity: [0, 1], y: [was ? 0 : 6, 0] }, { duration: .22, delay: was ? 0 : .08, ease: EASE });
  whenDone(a, () => { if (el._an === a) el.style.height = ''; });
}
function closeDrawer() {
  const el = $('drawer'), bar = el.parentNode;
  drawer = null; moreOpen = false; amtOpen = null; amtKey = ''; syncDrawerTriggers();
  if (el.hidden || el._out) return;
  el._out = true;
  if (!MO) { el.hidden = true; el._out = false; bar.classList.remove('open'); return; }
  if (el._an) el._an.stop();
  const h = el.getBoundingClientRect().height;
  MO.animate($('drBody'), { opacity: 0, y: 6 }, { duration: .14, ease: EASE_IN });
  const a = el._an = MO.animate(el, { height: [h + 'px', '0px'] }, { duration: .24, ease: [.4, 0, .2, 1] });
  whenDone(a, () => { if (el._an === a && el._out) { el.hidden = true; el._out = false; el.style.height = ''; bar.classList.remove('open'); } });
}
const pcSpan = (sd, id) => `<span class="pc ${sd}">${sd === 'r' ? '红' : '黑'}${CH[sd][id]}</span>`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderLog() {
  logDirty = false; if (!moreOpen || view.mode !== 'table' || !view.table) return;
  const t = view.table, nm = sd => { const f = figOf(t, sd); return f ? (f === me ? '你' : f.userData.kind === 'bot' ? '电脑' : f.userData.name) : sideName(sd); };
  const rows = (t.log || []).map((x, i) => { const sd = i % 2 ? 'b' : 'r', sp = x.indexOf(' '), mv = sp < 0 ? x : x.slice(0, sp), more = sp < 0 ? '' : x.slice(sp + 1); return `<li><span class="n">${Math.floor(i / 2) + 1}${i % 2 ? '…' : '.'}</span><span class="who">${esc(nm(sd))}</span><span class="mv pc ${sd}">${esc(mv)}</span><small>${esc(more)}</small></li>`; });
  const tail = feedLog.filter(m => aboutTable(m.text, t)).slice(-12).map(m => `<li class="msg ${m.kind || ''}">${esc(m.text)}</li>`);
  const el = $('shLog'); el.innerHTML = rows.length || tail.length ? rows.slice(-70).join('') + tail.join('') : '<li class="empty">本局还没有走子。</li>'; el.scrollTop = el.scrollHeight;
  $('btnResign').hidden = !(t === myTable && t.view && t.view.pos && !t.view.result);
  const muted = t === myTable && t.view && t.view.muted && t.view.muted[mySide === 'r' ? 0 : 1];
  $('btnMute').hidden = t !== myTable; $('btnMute').textContent = muted ? '开启观战建议' : '关闭观战建议'; $('btnMute').dataset.on = muted ? '' : '1';
}
// 别的桌的消息：动态里不弹，记录里不放
const aboutTable = (text, t) => { const no = /^(\d+) 号桌/.exec(text); return !no || +no[1] === t.no; };
let sheetKey = '', sheetH = 0;
const RULE_PAY = () => `<b>奖励</b>：每局获胜可得一次奖励，金额在开局前确定：第 1 胜 ${fmt(winCap(1))}，逐次增加，第 ${LEVELS()} 胜 ${fmt(winCap(LEVELS()))}。${NETCFG.pay.bonus ? '另有加成：连胜、吃掉对方的车马炮、完成悬赏，均在本局获胜后发放。' : ''}个人上限 ${fmt(PER_HEAD())}。失败或和棋不扣除奖励。奖池发完即结束。`;
const RULE_GRAB = '<b>抢座</b>：一局结束后座位空出时，桌边的观战者均可抢座，先点者入座。';
const RULE_ADV = () => `<b>观战</b>：没有座位时可在桌边观战，给轮到的一方提建议：点选棋子和落点，就是建议他这一步这样走；认同别人的建议，点那张卡片上的「同意」。棋手采用了你的建议，你获得 1 个盲盒，记在该棋手名下；该棋手本局获胜后开启，可能获得奖励，也可能未中奖，越接近终局中奖概率越高。须留在本桌直到本局结束，中途离开则盲盒作废。<button class="guidebtn" id="btnGuide">看一遍怎么提建议</button><br>${RULE_GRAB}`;
const RULE_MORE = () => { const u = UNIT(), v = n => fmt(Math.floor(n * u)); return `<details><summary>详细规则</summary>${NETCFG.pay.bonus ? `<p><b>悬赏</b>：每局开始时抽取 3 条悬赏，先完成的一方获得，该方本局获胜后发放；电脑完成的悬赏作废。完成一条后补充一条新的。★ ${v(3)}，★★ ${v(6)}，★★★ ${v(10)}，★★★★ ${v(20)}。</p><p><b>加成</b>：连胜从第 2 局起每局 +${v(2)}，最多 +${v(8)}；失败或对局未结束即离座，连胜中断。每吃掉对方一个车、马、炮 +${v(1)}。每局加成上限 ${v(ADD_MAX)}。</p>` : ''}'<p><b>盲盒</b>：中奖概率开局约 30%，越接近终局越高，最高 90%；吃子的着法略高，绝杀的着法必中。一局所有盲盒合计最多为该局获胜奖励的 30%，中奖者按盲盒大小分配；随机数由本局公开的洗牌种子计算，对局结束后可复核。离开本桌、离开页面超过 1 分钟、最后 5 步没有提建议，盲盒作废，作废部分留在奖池。</p>'<p><b>对局保障</b>：每局开始时，先从奖池中预留双方本局可得的最高金额；余额不足时不能开始新的一局。</p><p><b>每步限时</b>：每步 ${Math.round((NETCFG.moveMs || 30000) / 1000)} 秒，超时就离开座位。每局结束后点「再来一局」开始下一局，和真人下时双方都点了才开；${Math.round((NETCFG.moveMs || 30000) / 1000)} 秒内不点就离开座位。对局中有人离开座位，这局暂停：桌边的人坐下就接着下，刚离开的人也能坐回去${NETCFG.opponent === 'either' ? '，剩下的一方也可以改成和电脑下' : ''}。双方都离开了，本局不计胜负。</p><p><b>收场</b>：临近截止时不再开新局，截止时未下完的对局不计胜负。截止前未领取的奖励由红包站统一发放。</p></details>`; };
const RULE_JQ = '<b>混乱揭棋</b>：除将、帅外的 30 个棋子红黑混合，背面朝上随机摆放。暗子由所在半边的一方走，第一步按所在位置的棋子走法，走后翻开；翻开为哪方的棋子，就归哪方。双方都可以吃任何暗子，吃掉时翻开，是自己的棋子也照样拿掉。吃掉对方的将（帅）即获胜。';
// 停靠条的内容：状态一行，主按钮，方案为空时的提示，⋯ 里的说明和演示
const BOX_SVG = '<svg width="15" height="15" viewBox="0 0 56 56" aria-hidden="true"><rect x="8" y="22" width="40" height="29" rx="5" fill="#c8372d"/><rect x="4" y="12" width="48" height="13" rx="4" fill="#e04a3e"/><rect x="4" y="22" width="48" height="3" fill="#f2c14e"/></svg>';
const HALL_HOW = () => RULE_JQ + '<br>' + RULE_PAY() + '<br>' + RULE_ADV() + RULE_MORE();
// 停靠条：状态一行只显示、不能点；盲盒是状态后面一个小图标加数字；右边是主按钮的位置，再右边是走子记录
const running = t => !!(t.view ? t.view.pos && !t.view.result : t.posLine);
// 一局怎么结束的：下棋的人看到「你赢了」「你输了」，观战的人看到哪方胜（me 是 null）
const KING = { r: '帅', b: '将' };
function resultLine(r, me) {
  if (r.reason === 'Aborted') return '本局结束，不计胜负';
  if (r.winner === null) return `和棋：${r.reason === 'NoCapture' ? `连续 ${NO_CAPTURE_PLIES} 步没有吃子` : '同一局面出现三次'}`;
  const w = r.winner === 0 ? 'r' : 'b', l = other(w);
  if (me === w) return { KingCaptured: `你赢了：吃掉了对方的${KING[l]}`, NoMoves: '你赢了：对方无棋可走', PerpetualCheck: '你赢了：对方长将判负', Resign: '你赢了：对方认输' }[r.reason] || '你赢了';
  if (me === l) return { KingCaptured: `你输了：你的${KING[l]}被吃掉`, NoMoves: '你输了：无棋可走', PerpetualCheck: '你输了：长将判负', Resign: '你认输了' }[r.reason] || '你输了';
  return `${sideName(w)}胜` + ({ KingCaptured: `：吃掉了${KING[l]}`, NoMoves: `：${sideName(l)}无棋可走`, PerpetualCheck: `：${sideName(l)}长将判负`, Resign: `：${sideName(l)}认输` }[r.reason] || '');
}
// 下完以后接着怎样（服务给的 next，倒数从收到这一桌的消息时算）：让座、等「再来一局」，还是不开、为什么。
// seated：坐着的人看到几秒后离座；观战的人看到桌上接着会怎样
const NEXT_WHY = { ended: '红包已结束', paused: '红包暂停了领取，暂时不开新局', closing: '临近截止，不再开新局', pool: '奖池余额不足，无法开始新的一局' };
const secsLeft = (t, ms) => Math.max(1, Math.ceil((ms - (performance.now() - t.moveAt)) / 1000));
const myIdx = () => (mySide === 'r' ? 0 : 1);
function nextLine(t, seated) {
  const nx = t.view && t.view.next; if (!nx) return '';
  if (nx.grab) return seated ? `${secsLeft(t, nx.ms)} 秒后座位交给观战者` : `${secsLeft(t, nx.ms)} 秒后观战者可抢座`;
  if (nx.why) return seated ? `${NEXT_WHY[nx.why]}，${secsLeft(t, nx.leave)} 秒后离座` : NEXT_WHY[nx.why] + (nx.why === 'ended' || nx.why === 'closing' ? '，可以继续观战' : '');
  if (!seated) return '等棋手选择再来一局或离座';
  const i = myIdx(), o = t.view.seats && t.view.seats[1 - i], s = secsLeft(t, nx.leave);
  if (nx.again[i]) return '等对方点「再来一局」';
  return `${!o ? '对手已离座，' : nx.again[1 - i] ? '对方想再来一局，' : ''}${s} 秒内不点「再来一局」就离座`;
}
function sheetState(t) {
  const v = t.view || {}, nm = f => (f ? (f === me ? '你' : f.userData.kind === 'bot' ? '电脑' : f.userData.name) : ''), title = `${t.no} 号桌`, closed = NET.room && NET.room.closed;
  const how = RULE_ADV() + '<br>' + RULE_PAY() + '<br>' + RULE_JQ + RULE_MORE(), grabs = v.grabs && v.grabs.length;
  if (t === myTable) {
    const opp = figOf(t, other(mySide)), run = running(t), bot = NETCFG.opponent === 'either' ? [['bot', '和电脑下', 'primary']] : [];
    const myHow = RULE_JQ + '<br>' + RULE_PAY() + RULE_MORE(), adv = '观战者的建议显示在这里';
    // 对局中对方离开了：这局暂停，等人坐下接着下，也可以叫电脑
    if (vacantOf(t)) return { title, st: { text: '对方离开了座位，这局暂停', sub: NETCFG.opponent === 'either' ? '有人坐下就接着下，也可以和电脑下' : '有人坐下就接着下' }, actions: bot, hint: '', how: myHow };
    // 开局前对面空着：一直等真人；有电脑的红包随时可以改成和电脑下
    const nx = v.next, again = !run && v.result && nx && nx.again, iAgain = again && nx.again[myIdx()];
    if (!run && !opp && (!v.result || iAgain)) return { title, st: { text: NETCFG.opponent === 'bot' ? '正在安排电脑对手' : '正在等真人入座', sub: `你执${sideName(mySide)}${NETCFG.opponent === 'either' ? '，也可以和电脑下' : ''}` }, actions: NETCFG.opponent === 'bot' ? [] : bot, hint: '', how: myHow };
    if (!run && v.result) return { title, st: { text: resultLine(v.result, mySide), sub: nextLine(t, true) || `你执${sideName(mySide)}，对手：${opp ? nm(opp) : '等待入座'}` }, actions: again && !iAgain ? [['again', '再来一局', 'primary']] : [], hint: adv, how: myHow };
    const text = !run ? '正在开始新的一局' : t.turn === mySide ? '轮到你' : opp && opp.userData.kind === 'human' ? `${nm(opp)} 思考中` : '电脑思考中';
    return { title, st: { text, sub: `你执${sideName(mySide)}，对手：${opp ? nm(opp) : '等待入座'}`, mine: myTurn() }, duel: run ? duelOf(t) : null, actions: [], hint: adv, how: myHow };
  }
  // 你能抢的座位空出来了：状态写哪边空了，右边的主按钮就是抢座
  if (grabbing && grabbing.t === t) return { title, st: { text: `${sideName(grabbing.sd)}座位空缺`, sub: '先点「抢座」的观战者入座' }, actions: [['grab', '抢座', 'primary grab']], urgent: true, hint: '', how };
  const canSit = !myTable && !closed && !grabs;
  // 对局中空出来的座位：桌边的人谁先坐谁接着下（刚离开的人也能坐回去）
  const vac = vacantOf(t);
  if (vac) return { title, st: { text: `${sideName(vac)}座位空着，这局暂停`, sub: `坐下就接着下这一局，对手是 ${nm(figOf(t, other(vac)))}` }, actions: myTable ? [] : [['sit', '坐下接着下', 'primary']], urgent: true, hint: '', how };
  if (!t.redFig && !t.blackFig) return { title, st: { text: '空桌', sub: closed || '入座即开始对局，获胜可得奖励' }, actions: canSit ? [['sit', '入座对局', 'primary']] : [], hint: '', how: HALL_HOW() };
  const red = nm(t.redFig) || '空位', black = nm(t.blackFig) || '空位', boxes = myPending(t), humansSeated = [t.redFig, t.blackFig].filter(f => f && f.userData.kind === 'human').length;
  // 一边有人在等对手：别人可以坐下来下
  if (!running(t) && !grabs && humansSeated === 1 && (!t.redFig || !t.blackFig)) return { title, st: { text: `${nm(t.redFig || t.blackFig)} 正在等待对手`, sub: closed || '入座即开始对局' }, actions: canSit && NETCFG.opponent !== 'bot' ? [['sit', '入座对局', 'primary']] : [], hint: '', how };
  if (grabs) { const g = v.grabs[0]; return { title, st: { text: '换人中', sub: `${sideName(g.side ? 'b' : 'r')}座位空缺，观战者可抢座`, boxes }, actions: [], hint: '', how }; }
  if (!running(t)) return { title, st: { text: v.result ? resultLine(v.result, null) : '正在开始新的一局', sub: v.result ? nextLine(t, false) : '', boxes }, actions: [], hint: '', how };
  const turnFig = figOf(t, t.turn), botTurn = !!turnFig && turnFig.userData.kind === 'bot';
  const vs = `${red} vs ${black}`, turnTxt = botTurn ? '电脑思考中' : `轮到 ${t.turn === 'r' ? red : black}`;
  const hint = botTurn ? `电脑思考中，轮到${sideName(other(t.turn))}后可以提建议` : v.adviceOpen ? `轮到${sideName(t.turn)}。点选棋子和落点，就是建议这一步这样走。` : '';
  return { title, st: { text: vs, sub: turnTxt, boxes }, duel: duelOf(t), actions: [], hint, how };
}
// 两边各一块：转到哪边看，左右就跟着换（横着看时红方在左，左边那块就是红方）；轮到的一方写这一步还剩几秒
function duelOf(t) {
  const redLeft = Math.sin(view.yaw) > .5 || Math.cos(view.yaw) > .5, v = t.view || {};
  const left = t.moveLeft != null ? Math.max(0, Math.ceil((t.moveLeft - (performance.now() - t.moveAt)) / 1000)) : null;
  const one = sd => {
    const i = sd === 'r' ? 0 : 1, f = figOf(t, sd), bot = !f || f.userData.kind === 'bot', q = v.quotes && v.quotes[i], sv = v.seats && v.seats[i];
    // 不拿奖励的人：已领取的、发红包的人（服务那边都按拿满算），写清楚是哪一种
    const note = sv && sv.kind === 'human' ? (sv.sender ? '不拿奖励' : sv.claimed ? '已领取' : null) : null;
    return { sd, name: bot ? '电脑' : f === me ? '你' : f.userData.name, bot, lv: bot && f ? f.userData.tier : 0, turn: t.turn === sd, me: f === me, amt: q ? (q.full ? -1 : q.total) : null, note, n: v.bounties ? v.bounties.won[i].length : 0, left: t.turn === sd && t.moveSide === sd && !bot ? left : null };
  };
  return redLeft ? [one('r'), one('b')] : [one('b'), one('r')];
}
function duelHTML(d, boxTag) {
  const chev = '<svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.8 4.4 6 7.6l3.2-3.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const side = (x, right) => {
    const tag = x.turn ? `<span class="tn${x.me ? ' me' : ''}">${x.me ? '轮到你' : '思考中'}${x.left != null ? ` ${x.left} 秒` : ''}</span>` : '';
    const nm = `<span class="nm"><i style="--c:${x.sd === 'r' ? 'var(--red)' : '#2b2e33'}"></i><span class="nt">${esc(x.name)}</span>${tag}</span>`;
    if (x.bot) return `<div class="sd${right ? ' right' : ''}" data-side="${x.sd}">${nm}<span class="am">${x.lv} 级</span></div>`;
    if (x.amt == null || x.note) return `<div class="sd${right ? ' right' : ''}" data-side="${x.sd}">${nm}<span class="am">${x.note || ''}</span></div>`;
    const am = x.amt < 0 ? `已达上限${chev}` : `获胜可得<b>${fmt(x.amt)}</b>${chev}`;
    return `<button class="sd${right ? ' right' : ''}" data-amt="${x.sd}" data-side="${x.sd}" data-v="${x.amt}" aria-controls="drawer" aria-expanded="${amtOpen === x.sd}" aria-label="${esc(x.name)} 本局获胜可得金额，点击查看明细">${nm}<span class="am">${am}</span></button>`;
  };
  return `<div class="duel">${side(d[0], false)}<span class="vs">vs${boxTag}</span>${side(d[1], true)}</div>`;
}
function renderSheet(force) {
  if (view.mode !== 'table' || !view.table) return;
  const t = view.table, s = sheetState(t), key = JSON.stringify([t.no, myTable && myTable.no, s]);
  if (!force && key === sheetKey) return; sheetKey = key;
  $('shTitle').textContent = s.title; $('sheet').querySelector('.bar').classList.toggle('urgent', !!s.urgent); renderTop();
  const n = s.st.boxes, boxTag = n ? `<span class="boxes" title="持有 ${n} 个盲盒，采用了你的建议的一方获胜后开启" aria-label="持有 ${n} 个盲盒">${BOX_SVG}×${n}</span>` : '';
  const stEl = $('shSt'), prev = {}; stEl.querySelectorAll('.sd').forEach(e => { prev[e.dataset.side] = { r: e.getBoundingClientRect(), v: e.dataset.v }; });
  stEl.classList.toggle('du', !!s.duel);
  stEl.innerHTML = s.duel ? duelHTML(s.duel, boxTag) : `<b class="${s.st.mine ? 'mine' : ''}"><span class="stt">${esc(s.st.text)}</span>${boxTag}</b><small>${esc(s.st.sub)}</small>`;
  if (MO && s.duel) stEl.querySelectorAll('.sd').forEach(e => {
    const p = prev[e.dataset.side]; if (!p) return;
    const r = e.getBoundingClientRect(), dx = p.r.left - r.left, dy = p.r.top - r.top;
    if (Math.abs(dx) + Math.abs(dy) > 2) MO.animate(e, { x: [dx, 0], y: [dy, 0] }, SPRING);
    const nb = e.querySelector('.am b'); if (nb && p.v && p.v !== e.dataset.v) MO.animate(nb, { scale: [1.25, 1], color: ['#b86e00', '#22262b'] }, { duration: .55, ease: EASE });
  });
  const box = $('shActions'), hadActs = box._k || ''; box.innerHTML = ''; box.hidden = !s.actions.length; box._k = s.actions.map(a => a[0]).join(',');
  s.actions.forEach(([id, label, cls, small]) => {
    const b = document.createElement('button'); b.innerHTML = esc(label) + (small ? `<small>${esc(small)}</small>` : ''); if (cls) b.className = cls; b.dataset.act = id; box.appendChild(b);
    // 抢座按钮底下那道条按真实剩下的时间缩；重画时接着缩，不从头来
    if (id === 'grab' && grabbing) { b.style.setProperty('--ms', GRAB_MS + 'ms'); b.style.setProperty('--el', -(performance.now() - grabbing.t0) + 'ms'); }
    // 新出现的主按钮（抢座、入座对局）弹出来，提醒现在能点
    if (MO && !hadActs.split(',').includes(id)) MO.animate(b, { opacity: [0, 1], scale: [.85, 1] }, SPRING);
  });
  sheetHint = s.hint; propsDirty = true; renderProps(); if (isShown($('rules'))) renderRules();
  if (sheetMode === 'bottom') { const h = $('sheet').offsetHeight; if (Math.abs(h - sheetH) > 2) { sheetH = h; computeFree(); aimTable(); } }
}
function act(id) {
  const t = view.table; if (!t) return;
  if (id === 'sit') send({ t: 'sit', table: t.no });
  else if (id === 'bot') send({ t: 'bot' });
  else if (id === 'again') send({ t: 'again' });
  else if (id === 'grab') { if (grabbing && grabbing.t === t && !grabbing.clicked) { grabbing.clicked = true; send({ t: 'grab', table: t.no, side: grabbing.sd === 'r' ? 0 : 1 }); } }
}
// ---------- 行棋方案：看棋的人提的步，合在一起排成一排按钮 ----------
// 看棋的人点一下 = 我也提这步（再点一下收回）；下棋的人点一下先看（子拿起来、箭头亮），再点一下就走
let sheetHint = '', propsDirty = true, armed = null, hlMark = null;
const propsOf = t => marks.filter(m => m.kind === 'arrow' && m.table === t && !m.dying && !m.preview && m.side === t.turn && !m.adopted)
  .sort((a, b) => b.owners.size - a.owners.size || a.first - b.first);
// 一个方案一张小卡片：哪个子、怎么走、会怎样、谁提的。点卡片 = 在棋盘上亮出这一步；动手要点卡片右边那个专门的按钮
function propFx(t, m) {
  const p = pieceAt(t, m.from[0], m.from[1]), q = pieceAt(t, m.to[0], m.to[1]), a = [];
  if (q) a.push(q.revealed ? `吃${q.side === 'r' ? '红' : '黑'}${CH[q.side][q.real]}` : '吃暗子');
  if (p && !p.revealed) a.push('走后翻开');
  const bb = propBounty(t, m); if (bb.length) a.push(`完成悬赏 +${fmt(bb.reduce((n, x) => n + x.value, 0))}`);
  return a.join(' · ');
}
// 走子记录换成悬赏要看的每一步：吃了什么、翻开是谁的（按什么子走的记录里没有，算这几样数用不着）
function eventsOf(t) {
  return (t.log || []).map((x, i) => { const side = i % 2, c = parseCap(x), fl = /翻开为(红|黑)/.exec(x); return { side, as: -1, dark: !!fl, own: fl ? (fl[1] === '红' ? 0 : 1) === side : true, over: false, cap: c ? [c.side === 'r' ? 0 : 1, KC.indexOf(c.id)] : null, win: false }; });
}
// 照这一步走，能完成哪几条悬赏。看不见的不算：吃暗子不知道是什么，暗子不知道翻开是谁的
function propBounty(t, m) {
  const b = t.view && running(t) && t.view.bounties, p = pieceAt(t, m.from[0], m.from[1]); if (!b || !p) return [];
  const q = pieceAt(t, m.to[0], m.to[1]); if (q && !q.revealed) return [];
  const side = m.side === 'r' ? 0 : 1;
  const e = { side, as: KC.indexOf(p.revealed ? p.real : p.home), dark: !p.revealed, own: p.revealed ? true : null, over: side === 0 ? m.to[1] >= 5 : m.to[1] <= 4, cap: q ? [q.side === 'r' ? 0 : 1, KC.indexOf(q.real)] : null, win: !!q && q.real === 'K' && q.side !== m.side };
  const s = statsOf([...eventsOf(t), e], side);
  return b.open.filter(x => { const d = BOUNTIES.find(y => y.key === x.key); return !!d && !(e.dark && (d.key === 'borrow' || d.key.startsWith('flip'))) && d.test(e, s); });
}
function propGlyph(t, m) { const p = pieceAt(t, m.from[0], m.from[1]); if (!p) return ''; return p.revealed ? `<span class="gl ${p.side}">${CH[p.side][p.real]}</span>` : '<span class="gl x" title="暗子"></span>'; }
function propCardHTML(t, m, i, playing, me1) {
  const has = m.mine, sel = armed === m, n = m.owners.size;
  // 第三行：几个人建议、是谁（你在最前，最多写 3 个名字）。右边的按钮只写一个动作：观战者「同意」/「✓ 已同意」（自己提的写「✓ 我的建议」），棋手「采用」；不能提建议时不放按钮
  const names = (m.names || []).map(o => (o.id === NET.myId ? '你' : o.name)), list3 = has ? ['你', ...names.filter(x => x !== '你')] : names, who = `${n} 人建议：${list3.slice(0, 3).join('、')}${n > 3 ? ' 等' : ''}`, fx = propFx(t, m);
  const act = playing && m.side === mySide ? `<button class="pa go primary" data-a="play" data-i="${i}">采用</button>`
    : canVote(t, m) ? `<button class="vote" data-a="vote" data-i="${i}" aria-pressed="${has}" style="--me:${me1}" aria-label="${has ? '已同意，点击取消' : '同意这一步'}">${has ? (m.names && m.names[0] && m.names[0].id === NET.myId ? '✓ 我的建议' : '✓ 已同意') : '同意'}</button>` : '';
  return `<button class="pmain" data-i="${i}" aria-pressed="${sel}">${propGlyph(t, m)}<span class="ptx"><b>${esc(m.text)}</b>${fx ? `<small>${fx}</small>` : ''}<small class="pw"><i></i>${esc(who)}</small></span></button>${act}`;
}
// 走了的卡片：钉在原地，缩小、淡掉再拿走，别的卡片同时滑过去补位
function dropCard(el, c, r) {
  if (!MO) { c.remove(); return; }
  c._gone = true; c.removeAttribute('data-i'); c.style.pointerEvents = 'none';
  const pr = el.getBoundingClientRect(); r = r || c.getBoundingClientRect();
  Object.assign(c.style, { position: 'absolute', left: (r.left - pr.left + el.scrollLeft) + 'px', top: (r.top - pr.top + el.scrollTop) + 'px', width: r.width + 'px', margin: '0' });
  whenDone(MO.animate(c, { opacity: 0, scale: .9 }, { duration: .18, ease: EASE_IN }), () => c.remove());
}
function renderProps() {
  propsDirty = false; const el = $('props'); if (view.mode !== 'table' || !view.table) { el.replaceChildren(); el._list = []; return; }
  const t = view.table, list = propsOf(t);
  if (armed && !list.includes(armed)) armed = null;
  const playing = t === myTable && myTurn();
  const keep = el.scrollLeft, me1 = t !== myTable && t.mode !== 'empty' ? inkOf(t, NET.myId) : COL.blue;
  const cards = [...el.children].filter(c => c.classList.contains('pcard') && !c._gone);
  const before = new Map(cards.map(c => [c.dataset.k, c.getBoundingClientRect()]));
  let hint = el.querySelector(':scope > .hint');
  if (!list.length) {
    cards.forEach(c => dropCard(el, c, before.get(c.dataset.k)));
    if (sheetHint) {
      if (!hint) { hint = document.createElement('p'); hint.className = 'hint'; el.appendChild(hint); if (MO) MO.animate(hint, { opacity: [0, 1] }, { duration: .25, delay: cards.length ? .12 : 0 }); }
      // 第一次演示怎么提建议：这一行换成引导的话和「知道了」
      const gh = guide && guide.t === t ? GUIDE_HTML : '';
      hint.classList.toggle('guidehint', !!gh);
      if (gh) { if (hint.innerHTML !== gh) hint.innerHTML = gh; } else if (hint.textContent !== sheetHint) hint.textContent = sheetHint;
    }
    else if (hint) hint.remove();
    setHl(null); el._list = []; if (confirmFor) hideConfirm(); return;
  }
  if (hint) hint.remove();
  const byK = new Map(cards.map(c => [c.dataset.k, c])), fresh = new Set();
  list.forEach((m, i) => {
    const k = String(m.first); let c = byK.get(k);
    if (!c) { c = document.createElement('div'); c.dataset.k = k; fresh.add(c); } else byK.delete(k);
    const html = propCardHTML(t, m, i, playing, me1); if (c._html !== html) { c.innerHTML = html; c._html = html; }
    c.className = `pcard${armed === m ? ' sel' : ''}${m.mine ? ' mine' : ''}`; c.style.setProperty('--pi', markInk(m)); c.dataset.i = i;
    el.appendChild(c);
  });
  byK.forEach(c => dropCard(el, c, before.get(c.dataset.k)));
  el._list = list; el.scrollLeft = keep;
  if (t !== myTable && !guide) { const vb = el.querySelector('button.vote[aria-pressed="false"]'); if (vb) requestAnimationFrame(() => tipVote(vb)); }
  if (MO) for (const c of el.querySelectorAll(':scope > .pcard')) {
    if (c._gone) continue;
    if (fresh.has(c)) { MO.animate(c, { opacity: [0, 1], scale: [.9, 1] }, SPRING); continue; }
    const a = before.get(c.dataset.k), b = c.getBoundingClientRect(); if (!a) continue;
    const dx = a.left - b.left, dy = a.top - b.top; if (Math.abs(dx) + Math.abs(dy) > 1) MO.animate(c, { x: [dx, 0], y: [dy, 0] }, SPRING);
  }
  const se = el.querySelector('.pcard.sel:not([style*="absolute"])'); if (se) se.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  if (confirmFor && (!list.includes(confirmFor) || !playing)) hideConfirm(); else if (confirmFor) placeConfirm();
}
const canVote = (t, m) => canDraw(t) && t.turn === drawSide(t) && m.side === drawSide(t) && t.pieces.length && !t.busy && !t.moving;
// 下棋的人点「听劝」：这一步先预览（子拿起来），卡片上边出一个「确定走 …」，再点才走；点别处、滚动卡片、Esc 都会收起
let confirmFor = null;
function showConfirm(m) { confirmFor = m; $('confirmGo').textContent = `确认走 ${m.text}`; showEl($('confirmPop'), POSE.tip, SPRING); placeConfirm(); $('confirmGo').focus({ preventScroll: true }); }
function placeConfirm() {
  const el = $('props'), i = el._list ? el._list.indexOf(confirmFor) : -1, card = i >= 0 && el.querySelector(`.pcard[data-i="${i}"]`), btn = card && card.querySelector('.pa');
  if (!btn) { hideConfirm(); return; }
  const pop = $('confirmPop'), cr = card.getBoundingClientRect(), br = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  const x = clamp(br.left + br.width / 2 - w / 2, 8, D.W - w - 8);
  pop.style.left = x + 'px'; pop.style.top = (cr.top - h - 10) + 'px'; pop.style.setProperty('--cx', (br.left + br.width / 2 - x) + 'px');
}
function hideConfirm() { if (!confirmFor && !isShown($('confirmPop'))) return; confirmFor = null; hideEl($('confirmPop'), POSE.tip); }
function setHl(m) { hlMark = m; }
// 预览一步：起点的子套一圈、落点标出来（颜色是这一步的颜色），箭头亮、别的箭头淡下去。悬停和点选都用它
let propPrev = null;
function stepPropPrev(m) {
  if (!propPrev) {
    const mk = (g, o) => { const x = new T.Mesh(g, new T.MeshBasicMaterial({ transparent: true, opacity: o, depthWrite: false })); x.renderOrder = 4; scene.add(x); return x; };
    propPrev = { ring: mk(MK.sel, .9), disc: mk(MK.foot, .3), dot: mk(MK.dot, .95) };
  }
  const on = !!m && !m.dying && m.table === view.table && view.mode === 'table' && !(m.table === myTable && selected && armed === m);
  for (const x of Object.values(propPrev)) x.visible = on; if (!on) return;
  const ink = markInk(m), t = m.table; for (const x of Object.values(propPrev)) x.material.color.set(ink);
  propPrev.ring.position.copy(bpos(t, m.from[0], m.from[1], BOARD_Y + .002));
  const cap = pieceAt(t, m.to[0], m.to[1]); propPrev.disc.position.copy(bpos(t, m.to[0], m.to[1], cap ? PIECE_Y + .024 : BOARD_Y + .003)); propPrev.dot.position.copy(propPrev.disc.position).setY(propPrev.disc.position.y + .001);
  propPrev.dot.visible = !cap; propPrev.disc.scale.setScalar(cap ? 1.5 : 1);
}
// 点卡片：选中它（棋盘上这一步亮起来；自己下棋时那个子也拿起来），再点一下取消。不会因为点卡片就走棋
function onProp(i) {
  const t = view.table, m = $('props')._list && $('props')._list[i]; if (!t || !m || m.dying) return;
  hideConfirm();
  if (armed === m) { armed = null; if (t === myTable) selectPiece(null); renderProps(); return; }
  armed = m; setHl(m);
  if (t === myTable && myTurn()) { const p = pieceAt(t, m.from[0], m.from[1]); if (p) { selectPiece(p); armed = m; } }
  else clearSpectSel();
  renderProps();
}
function onPropAct(a, i) {
  const t = view.table, m = $('props')._list && $('props')._list[i]; if (!t || !m || m.dying) return;
  if (a === 'vote') { if (!canVote(t, m)) return; send({ t: 'advise', table: t.no, from: sq(m.from[0], m.from[1]), to: sq(m.to[0], m.to[1]) }); armed = m; setHl(m); renderProps(); return; }
  if (a === 'play') {
    if (t !== myTable || !myTurn()) return;
    if (confirmFor === m) { hideConfirm(); return; }
    const p = pieceAt(t, m.from[0], m.from[1]); if (p) selectPiece(p); armed = m; renderProps(); showConfirm(m);
  }
}
function confirmPlay() {
  const t = myTable, m = confirmFor; hideConfirm(); if (!t || !m || m.dying || !myTurn()) return;
  const p = pieceAt(t, m.from[0], m.from[1]), mv = p && movesOf(t, p).find(x => x.f === m.to[0] && x.r === m.to[1]); armed = null; if (mv) playMine(mv);
}
// 规则：右上角固定。最上面是这个红包的说明（服务给的）和我的奖励，下面看一桌时是这一桌的说明，在全厅时是总的
function renderRules() {
  const y = NET.you, notes = NET.notes || [];
  const role = !y ? '' : y.role === 'sender' ? '你是发红包的人，可以下棋和观战，不拿奖励、不得盲盒。' : y.claimed ? '已领取，之后获胜和盲盒不再发放奖励。' : y.full ? '已达个人上限，之后获胜不再发放。' : '';
  const mine = !y ? '' : `<div class="mine"><p><b>我的奖励</b>：已获胜 ${y.wins} 次，已获得 ${fmt(y.got)}。${role}</p>${y.got > 0 && !y.claimed ? '<button id="btnClaim">现在领取</button>' : ''}</div>`;
  const html = infoHTML() + notes.map(n => `<p class="note">${esc(n)}</p>`).join('') + mine + (view.mode === 'table' && view.table ? sheetState(view.table).how : HALL_HOW());
  // 文字真的变了才重写；重写时「详细规则」这类折叠的保持原来的展开、收起
  const el = $('rulesHow'); if (el._html === html) return; el._html = html;
  const open = [...el.querySelectorAll('details')].map(d => d.open);
  el.innerHTML = html;
  el.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; });
}
function setRules(on) { if (on) { closeDrawer(); renderRules(); if (isShown($('rank'))) setRank(false); } setShown($('rules'), on, POSE.drop); $('btnRules').setAttribute('aria-expanded', String(on)); }
$('rulesHow').addEventListener('click', e => {
  if (e.target.closest('#btnGuide')) { setRules(false); if (!startGuide(view.mode === 'table' ? view.table : null)) feed('走到一张轮到真人走棋的棋桌边，再看怎么提建议', 'me'); return; }
  if (e.target.closest('#btnClaim')) askCard('现在领取？', '领取后，本红包内获胜和盲盒不再发放奖励。不领取也可以，截止时自动发放。', '领取', '暂不领取', () => send({ t: 'claim' }), 'claim'); });
$('btnMute').addEventListener('click', () => { send({ t: 'mute', on: !!$('btnMute').dataset.on }); setTimeout(() => { logDirty = true; }, 300); });
$('btnResign').addEventListener('click', () => askCard('认输？', '本局记为失败，不扣除奖励，连胜中断。', '认输', '继续对局', () => send({ t: 'resign' }), 'resign'));
let hudAt = 0, backKey = '';
// 悬赏那一排：在下的桌有 3 张；换人、还没开局时三张空的在闪（下一盘开局再抽）
let btyKey = '';
const STARS = n => '★'.repeat(n);
const btyRowInner = x => (x ? `<span class="bs">${STARS(x.tier)}</span><span class="bt">${esc(x.text)}</span><b>+${fmt(x.value)}</b>` : '<span class="bs"></span><span class="bt">下一局开始时抽取</span><b></b>');
function btyRowSet(r, x) { delete r.dataset.done; r.className = `bchip${x ? ` t${x.tier}` : ' wait'}`; r.title = x ? `${x.text}：${STARS(x.tier)}，获胜后发放 ${fmt(x.value)}` : ''; r.innerHTML = btyRowInner(x); r.dataset.key = x ? x.key : '-'; }
// 悬赏那一排：在下的桌有 3 条；换人、还没开局时三条空的在闪（下一局开局再抽）。完成一条换一条
function renderBounty() {
  // 下完了又不开下一局（截止、暂停、奖池不够）：没有「下一局」可抽，悬赏这一排收起
  const el = $('bty'), t = view.mode === 'table' ? view.table : null, nx = t && t.view && t.view.next, on = !!t && t.mode !== 'empty' && NETCFG.pay.bonus > 0 && !(nx && nx.why);
  if (isShown(el) !== on) { setShown(el, on, POSE.hang); document.body.classList.toggle('bty-on', on); el._tk = ''; computeFree(); if (on) aimTable(); }
  if (!on) return;
  const b = t.view && running(t) ? t.view.bounties : null, tk = `${t.no}:${b ? t.view.commit : 'wait'}`;
  if (el._tk !== tk) {
    el._tk = tk;
    el.innerHTML = '<span class="bv" aria-hidden="true">悬赏</span><div class="bl"><p class="bh">悬赏：先完成的一方获得，该方本局获胜后发放</p><div class="bchip"></div><div class="bchip"></div><div class="bchip"></div></div>';
    const rows = el.querySelectorAll('.bchip'); rows.forEach((r, i) => btyRowSet(r, b ? b.open[i] : null));
    if (MO && b) MO.animate(rows, { opacity: [0, 1], x: [10, 0] }, { duration: .26, ease: EASE, delay: MO.stagger(.06) });
    return;
  }
  if (!b) return;
  el.querySelectorAll('.bchip').forEach((r, i) => {
    const x = b.open[i], key = x ? x.key : '-'; if (r.dataset.key === key) return;
    const done = t.btyDone && t.btyDone.get(r.dataset.key);
    if (done && performance.now() - done.at < 1700) {
      if (r.dataset.done !== r.dataset.key) {
        r.dataset.done = r.dataset.key; r.classList.add('done'); r.style.setProperty('--who', done.side === 0 ? 'var(--red)' : '#2b2e33');
        r.querySelector('.bt').innerHTML = done.bot ? '电脑已完成，本条作废' : `<i></i>${esc(done.name)} 已完成`;
        if (MO) MO.animate(r, { backgroundColor: ['rgba(242,193,78,.6)', 'rgba(242,193,78,0)'] }, { duration: 1.1, ease: EASE });
      }
      return;
    }
    if (!MO || !x) { btyRowSet(r, x); return; }
    r.dataset.key = key;
    whenDone(MO.animate(r, { opacity: 0, x: -14 }, { duration: .16, ease: EASE_IN }), () => { btyRowSet(r, x); MO.animate(r, { opacity: [0, 1], x: [14, 0] }, { duration: .28, ease: EASE }); });
  });
}
// 明细：画进抽屉里，照服务给的获胜可得（底价、连胜、吃子、悬赏，截到上限）。返回 false 表示没东西可看
let amtOpen = null, amtT = null, amtKey = '';
function renderAmt(force) {
  const t = view.table; if (!drawer || drawer.kind !== 'amt' || !t || t !== drawer.t || !running(t)) return false;
  const i = drawer.sd === 'r' ? 0 : 1, q = t.view && t.view.quotes && t.view.quotes[i], seat = t.view && t.view.seats[i]; if (!q || !seat) return false;
  const won = (t.view.bounties && t.view.bounties.won[i]) || [], key = JSON.stringify([t.no, drawer.sd, q, won]);
  if (!force && key === amtKey) return true; amtKey = key;
  const u = UNIT(), rows = [[`底价（第 ${q.n} 胜）`, q.base, '']];
  if (q.streak) rows.push([`连胜加成（连胜第 ${seat.streak + 1} 局）`, q.streak, 'add']);
  if (q.captures) rows.push([`吃子加成（车、马、炮共 ${Math.round(q.captures / Math.max(u, 1e-9))} 个）`, q.captures, 'add']);
  won.forEach(x => rows.push([`悬赏：${x.text}（${STARS(x.tier)}）`, x.value, 'add']));
  const html = rows.map(([k, v, c]) => `<li class="${c}"><span>${esc(k)}</span><b>${c ? '+' : ''}${fmt(v)}</b></li>`);
  const raw = q.streak + q.captures + q.bounties;
  if (!q.full && raw > q.add) html.push(`<li class="cut"><span>超出本局加成上限 ${fmt(Math.floor(ADD_MAX * u))}</span><b>−${fmt(raw - q.add)}</b></li>`);
  if (!q.full && q.base + q.add > q.total) html.push(`<li class="cut"><span>超出个人上限 ${fmt(PER_HEAD())}</span><b>−${fmt(q.base + q.add - q.total)}</b></li>`);
  const note = q.full ? `已达个人上限 ${fmt(PER_HEAD())}，之后获胜不再发放。` : `加成仅在本局获胜时发放。个人上限 ${fmt(PER_HEAD())}${seat.got > 0 ? `，已获得 ${fmt(seat.got)}` : ''}。`;
  const who = figOf(t, drawer.sd) === me ? '你' : seat.name;
  $('drTitle').textContent = `${who === '你' ? '你的' : who + '的'}获胜奖励明细`;
  $('amtPane').innerHTML = `<ul>${html.join('')}</ul><p>${note}</p>`;
  return true;
}
function setAmt(sd) { if (sd) openDrawer('amt', sd); else if (drawer && drawer.kind === 'amt') closeDrawer(); }
function hudTick() {
  syncPutDown(); stepFold(); placeCheckTip();
  $('poolNow').textContent = fmt(pool); renderBounty(); if (isShown($('rank'))) $('rankSub').textContent = `奖池余额 ${fmt(pool)}。按赢的局数排，一样多按拿到的排`;
  if (drawer && (view.mode !== 'table' || view.table !== drawer.t || (drawer.kind === 'amt' && !renderAmt()))) closeDrawer();
  if (poolLabel) setLabel(poolLabel, `奖池 ${fmt(pool)}`, 'normal');
  const r = NET.room, playing = r ? r.tables.filter(x => x.playing).length : 0, watching = r ? r.tables.reduce((a, x) => a + x.watchers, 0) : 0;
  $('hallLine').textContent = !r ? '混乱揭棋大厅' : D.W < 720 ? `${playing} 桌对局中 · ${watching} 人观战` : `${tables.length} 张棋桌 · ${playing} 桌对局中 · ${watching} 人观战`;
  tables.forEach(refreshLabel);
  renderSheet(false); if (logDirty) renderLog(); if (propsDirty) renderProps();
  // 自己在下棋、缩出去看别处：轮到你走时自动回到台面
  if (myTable && zoomLv !== 0 && myTurn()) { const k = myTable.no + ':' + (myTable.log || []).length; if (k !== backKey) { backKey = k; setZoom(0); } }
}
// 页面切到后台、回到前台告诉服务（离开页面超过 1 分钟，持有的盲盒作废）
document.addEventListener('visibilitychange', () => { send({ t: 'visible', on: !document.hidden }); if (!document.hidden) checkAlive(); });
$('btnBackTo').addEventListener('click', () => setZoom(0));
$('btnPool').addEventListener('click', () => setRank(!isShown($('rank'))));
$('rankClose').addEventListener('click', () => setRank(false));
// ---------- 排行榜：点顶栏的奖池（右边有个奖杯）打开。打开时服务推榜，变了再推（最多每秒一次），关上就不推 ----------
// 按赢的局数排，一样多按拿到的；每行：名次、名字（结算了的后面写「已结算」）、赢几局、开过几个盲盒（中没中不写）、拿到多少
function setRank(on) {
  if (on) { if (isShown($('rules'))) setRules(false); closeDrawer(); renderRank(); }
  setShown($('rank'), on, POSE.drop); $('btnPool').setAttribute('aria-expanded', String(on));
  send({ t: 'rank', on });
}
function renderRank() {
  $('rankSub').textContent = `奖池余额 ${fmt(pool)}。按赢的局数排，一样多按拿到的排`;
  const r = NET.rank; if (!r) return;
  const li = x => `<li class="${x.me ? 'me' : ''}"><span class="n">${x.n}</span><span class="nm">${esc(x.name)}${x.settled ? '<i class="tag">已结算</i>' : ''}</span><span class="st">赢 ${x.wins} 局${x.boxes ? ` · 盲盒 ${x.boxes} 个` : ''}</span><b>${fmt(x.got)}</b></li>`;
  const html = !r.rows.length ? '<li class="empty">还没有人赢棋</li>' : r.rows.map(li).join('') + (r.me ? `<li class="gap">⋯</li>${li(r.me)}` : '');
  const el = $('rankList'); if (el._html !== html) { el._html = html; el.innerHTML = html; }
}
$('btnRules').addEventListener('click', () => setRules(!isShown($('rules'))));
$('btnSnd').addEventListener('click', () => { SND.set(!SND.on); renderSnd(); });
$('props').addEventListener('click', e => { if (e.target.closest('#guideOk')) endGuide(true); });
$('rulesClose').addEventListener('click', () => setRules(false));
// 这条胶囊里还有 ↺ ↻（它们自己处理点击），这里只管 + − 和三档
$('zoomBar').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.disabled) return; if (b.id === 'zIn') setZoom(zoomLv - 1); else if (b.id === 'zOut') setZoom(zoomLv + 1); else if (b.dataset.lv != null) setZoom(+b.dataset.lv); });
$('shActions').addEventListener('click', e => { const b = e.target.closest('button[data-act]'); if (b) act(b.dataset.act); });
$('props').addEventListener('click', e => { const a = e.target.closest('button[data-a]'); if (a) { onPropAct(a.dataset.a, +a.dataset.i); return; } const b = e.target.closest('button.pmain'); if (b) onProp(+b.dataset.i); });
$('props').addEventListener('pointerover', e => { const b = e.target.closest('.pcard'); if (b && e.pointerType === 'mouse') setHl($('props')._list[+b.dataset.i] || null); });
$('props').addEventListener('pointerleave', () => setHl(null));
$('props').addEventListener('pointerout', e => { if (e.pointerType === 'mouse' && !e.relatedTarget?.closest?.('.pcard')) setHl(null); });
$('props').addEventListener('scroll', () => hideConfirm(), { passive: true });
$('confirmGo').addEventListener('click', confirmPlay);
$('shSt').addEventListener('click', e => { const b = e.target.closest('button[data-amt]'); if (!b) return; if (drawer && drawer.kind === 'amt' && drawer.sd === b.dataset.amt) closeDrawer(); else openDrawer('amt', b.dataset.amt); });
$('drClose').addEventListener('click', closeDrawer);
document.addEventListener('pointerdown', e => { if (drawer && !e.target.closest('#drawer') && !e.target.closest('button[data-amt]') && !e.target.closest('#btnMore')) closeDrawer(); if (isShown($('emoPick')) && !e.target.closest('#emoPick') && !e.target.closest('#btnEmo')) closeEmo(); }, true);
window.addEventListener('resize', () => { if (confirmFor) placeConfirm(); });
$('btnMore').addEventListener('click', () => { if (drawer && drawer.kind === 'log') closeDrawer(); else openDrawer('log'); });
let askYes = null, askKind = '';
function askCard(title, body, yes, no, onYes, kind) { askKind = kind || ''; $('leaveQ').innerHTML = `<b>${esc(title)}</b>${esc(body)}`; $('leaveYes').textContent = yes; $('leaveNo').textContent = no; askYes = onYes; showEl($('leaveAsk'), POSE.drop); $('leaveNo').focus(); }
const hideAsk = () => hideEl($('leaveAsk'), POSE.drop);
// 离座：没在下（下完了、还没开局）直接离座，不影响结果；在下的，对面是真人这局暂停等人接着下，对面是电脑或空着这局结束
$('btnLeave').addEventListener('click', () => {
  if (isShown($('leaveAsk'))) { hideAsk(); return; }
  const t = myTable;
  if (!t || !running(t)) { standUp(); return; }
  const opp = t.view && t.view.seats ? t.view.seats[mySide === 'r' ? 1 : 0] : null;
  askCard('离座？', opp && opp.kind === 'human' ? '这局暂停，座位空着：桌边的人坐下就接着下，你也能坐回去。连胜中断。' : '这一局到此结束，不计胜负，连胜中断。', '离座', '继续对局', standUp, 'leave');
});
$('leaveNo').addEventListener('click', hideAsk);
$('leaveYes').addEventListener('click', () => { hideAsk(); const f = askYes; askYes = null; if (f) f(); });
function updateDims() {
  const w = stageEl.clientWidth || innerWidth, h = stageEl.clientHeight || innerHeight, a = w / h;
  D.W = w; D.H = h; D.portrait = a < .85;
  const ln = lensOf(view.mode); goal.pitch = ln.pitch; goal.fov = ln.fov; camera.aspect = a; camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  tables.forEach(t => { t.label.userData.h = D.portrait ? .023 : LABEL_H; t.label.userData.key = ''; refreshLabel(t); });
  // 一张桌刚好占满屏幕时镜头多远：全厅里桌牌在镜头比它远一截时才露出来。要等能用的那块屏幕算好再算
  const fitTable = () => { if (!tables.length) return; D.tableD = fitD(tablePts(tables[0]), tables[0].x, tables[0].z, 0, 6, lensOf('hall')); };
  if (view.mode === 'table') { pickSheet(); fitTable(); aimTable(); } else { computeFree(); fitTable(); aimHall(); }
}
window.addEventListener('resize', updateDims);

// ---------- 音效（试玩反馈第 13 条）：现在都是网页现场合成的；以后落子、吃子、翻开换成真的木头声 ----------
// 只放看着的这一桌和自己的事，远处的桌不出声。默认开、音量放低；顶栏一个开关，按设备记住。
// 浏览器要先有一次点击才出声：点「进入大厅」那一下解锁。
const SND = (() => {
  let ac = null, out = null, on = true;
  try { on = localStorage.getItem('jq.sound') !== '0'; } catch (e) { /* 读不到就默认开 */ }
  const ok = () => on && ac && ac.state === 'running';
  const env = (node, t0, peak, dec) => { const g = ac.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(peak, t0 + .004); g.gain.exponentialRampToValueAtTime(.0001, t0 + dec); node.connect(g); g.connect(out); };
  const noise = dur => { const b = ac.createBuffer(1, Math.ceil(ac.sampleRate * dur), ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const n = ac.createBufferSource(); n.buffer = b; return n; };
  const tone = (type, f0, f1, at, peak, dec) => { const t0 = ac.currentTime + at, o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t0); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t0 + dec); env(o, t0, peak, dec); o.start(t0); o.stop(t0 + dec + .02); };
  const hiss = (freq, q, at, peak, dec) => { const t0 = ac.currentTime + at, n = noise(dec + .02), bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q; n.connect(bp); env(bp, t0, peak, dec); n.start(t0); };
  const knock = (f0, f1, peak) => { tone('triangle', f0, f1, 0, peak, .09); hiss(2400, 1.4, 0, peak * .9, .05); };
  const api = {
    get on() { return on; },
    unlock() { try { if (!ac) { ac = new (window.AudioContext || window.webkitAudioContext)(); out = ac.createGain(); out.gain.value = .5; out.connect(ac.destination); } if (ac.state === 'suspended') ac.resume(); } catch (e) { /* 没有声音也能玩 */ } },
    set(v) { on = v; try { localStorage.setItem('jq.sound', v ? '1' : '0'); } catch (e) { /* 记不住就算了 */ } if (v) api.unlock(); },
    pick() { if (ok()) tone('triangle', 900, 700, 0, .18, .03); },
    place() { if (ok()) knock(620, 420, .5); },
    capture() { if (ok()) { knock(480, 300, .62); hiss(1600, 1.2, .045, .35, .06); } },
    flip() { if (ok()) { hiss(3200, 2, 0, .3, .018); hiss(2600, 2, .045, .26, .022); } },
    check() { if (ok()) { tone('sine', 150, 90, 0, .5, .22); tone('sine', 150, 90, .2, .5, .26); } },
    turn() { if (ok()) { tone('sine', 660, 0, 0, .14, .16); tone('sine', 880, 0, .11, .14, .2); } },
    tick() { if (ok()) tone('sine', 1250, 0, 0, .14, .05); },
    timeout() { if (ok()) { tone('sine', 180, 90, 0, .45, .35); tone('triangle', 240, 120, .02, .18, .3); } },
    win() { if (ok()) [523, 659, 784].forEach((f, i) => tone('sine', f, 0, i * .12, .18, .3)); },
    lose() { if (ok()) [523, 440, 349].forEach((f, i) => tone('sine', f, 0, i * .14, .14, .32)); },
    box() { if (ok()) { tone('sine', 1320, 0, 0, .16, .4); tone('sine', 1760, 0, .06, .12, .45); } },
    grab() { if (ok()) { tone('sine', 880, 0, 0, .14, .1); tone('sine', 880, 0, .14, .14, .12); } },
    pop() { if (ok()) tone('sine', 600, 900, 0, .1, .07); },
  };
  addEventListener('pointerdown', () => { if (on) api.unlock(); }, { passive: true });
  return api;
})();
function renderSnd() { const b = $('btnSnd'); if (!b) return; b.setAttribute('aria-pressed', String(SND.on)); b.setAttribute('aria-label', SND.on ? '声音：开' : '声音：关'); b.classList.toggle('off', !SND.on); }

// ---------- 观战提建议的引导（试玩反馈第 14 条） ----------
// 第一次走到一张能提建议的桌边时演示一遍：一根半透明的手指把轮到的一方的一个子拖到能去的点，画出箭头；
// 下面一句话和「知道了」。按设备记住只演示一次，规则页里可以再看。第一次出现别人的建议卡片时，指一下「同意」。
const GUIDE = { advice: 'jq.guide.advice', vote: 'jq.guide.vote' };
const seenGuide = k => { try { return localStorage.getItem(k) === '1'; } catch (e) { return true; } };
const markGuide = k => { try { localStorage.setItem(k, '1'); } catch (e) { /* 记不住就下次再演示 */ } };
let guide = null;
const GUIDE_HTML = '<span>把一个子拖到落点，或者先点子再点落点，就是给棋手的建议。棋手采用了，你获得 1 个盲盒。</span><button class="primary" id="guideOk">知道了</button>';
function startGuide(t) {
  if (guide || !t || myTable || !canDraw(t) || t.moving || !t.pieces.length || propsOf(t).length) return false;
  // 演示挑一步不吃子的、离棋盘中间近的走法，看得清，也不会让人以为是在吃子
  const side = drawSide(t); let best = null;
  for (const p of t.pieces) {
    if (p.captured || !legalFrom(t, p, side)) continue;
    for (const mv of movesOf(t, p)) { if (mv.cap) continue; const d = Math.hypot(mv.f - 4, mv.r - 4.5) + Math.hypot(p.f - 4, p.r - 4.5) * .5 - Math.min(3, Math.hypot(mv.f - p.f, mv.r - p.r)) * .9; if (!best || d < best.d) best = { p, mv, d }; }
  }
  if (!best) return false;
  const finger = new T.Mesh(new T.SphereGeometry(.032, 16, 12), new T.MeshBasicMaterial({ color: '#3b4048', transparent: true, opacity: 0, depthTest: false }));
  finger.renderOrder = 950; scene.add(finger);
  guide = { t, from: [best.p.f, best.p.r], to: [best.mv.f, best.mv.r], start: performance.now(), finger };
  propsDirty = true;
  return true;
}
function endGuide(seen) {
  if (!guide) return; scene.remove(guide.finger); guide.finger.geometry.dispose(); guide.finger.material.dispose(); guide = null;
  clearPreview(); propsDirty = true; if (seen) markGuide(GUIDE.advice);
}
function stepGuide(now) {
  const t = view.mode === 'table' ? view.table : null;
  if (!guide) { if (t && !seenGuide(GUIDE.advice)) startGuide(t); return; }
  // 换了桌、出现了别人的建议卡片：先收起来，下次再演示
  if (guide.t !== t || propsOf(t).length) { endGuide(false); return; }
  // 一遍 2.6 秒：手指出现在子上，拖到落点，箭头留一会儿；轮到电脑或者局面变了就停在那里
  const live = canDraw(t) && !t.moving && pieceAt(t, guide.from[0], guide.from[1]), k = (now - guide.start) % 2600, fm = guide.finger.material;
  if (!live) { fm.opacity = 0; clearPreview(); return; }
  const a = bpos(t, guide.from[0], guide.from[1], PIECE_Y + .05), b = bpos(t, guide.to[0], guide.to[1], PIECE_Y + .05), u = clamp((k - 350) / 900, 0, 1), e = ringEase(u);
  guide.finger.position.copy(a).lerp(b, e); guide.finger.position.y += Math.sin(e * Math.PI) * .06;
  fm.opacity = k < 250 ? k / 250 * .6 : k > 2300 ? (2600 - k) / 300 * .6 : .6; guide.finger.scale.setScalar(k < 350 ? 1.25 - .25 * k / 350 : 1);
  if (u >= 1 && k < 2300) setPreview(t, guide.from, guide.to, false, inkOf(t, NET.myId)); else clearPreview();
}
// 第一次出现别人的建议卡片：指一下「同意」
let tipEl = null;
function tipVote(btn) {
  if (tipEl || seenGuide(GUIDE.vote)) return;
  markGuide(GUIDE.vote);
  const r = btn.getBoundingClientRect(); tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.textContent = '点「同意」，表示你也建议这样走';
  document.body.appendChild(tipEl); const w = tipEl.offsetWidth;
  tipEl.style.left = `${clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8)}px`; tipEl.style.top = `${r.top - tipEl.offsetHeight - 10}px`; tipEl.style.setProperty('--ax', `${r.left + r.width / 2 - clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8)}px`);
  if (MO) MO.animate(tipEl, { opacity: [0, 1], y: [6, 0] }, SPRING);
  const done = () => { if (!tipEl) return; const el = tipEl; tipEl = null; removeEventListener('pointerdown', done, true); if (MO) whenDone(MO.animate(el, { opacity: 0 }, { duration: .2 }), () => el.remove()); else el.remove(); };
  setTimeout(done, 6000); setTimeout(() => addEventListener('pointerdown', done, true), 50);
}

// ---------- 棋子的状态（试玩反馈：轮到你时看得出哪些子能走） ----------
// 轮到你：能走的子底下一圈蓝光慢慢呼吸（子本身不动，作者 2026-11-26 选的：跳一下太复古；深蓝太抢眼、浅蓝太淡、荧光绿不好看，用中等的蓝）；走不了的子不发光；拿起一个子时其他子的光先收起来。
// 等对方走：光全收起。点了不能点的子（对方的、走不了的、还没轮到你）：子摇一摇，下面说一句。
// 上一步（双方的）：起点一个虚线圈，落点的子外面一圈细线，留到下一步。减弱动画时不摇。
const PFX = (() => {
  const [c, x] = mkCanvas(128, 128), g = x.createRadialGradient(64, 64, 30, 64, 64, 64);
  g.addColorStop(0, 'rgba(70,148,245,0)'); g.addColorStop(.36, 'rgba(70,148,245,1)'); g.addColorStop(1, 'rgba(70,148,245,0)'); x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const [c2, x2] = mkCanvas(128, 128); x2.strokeStyle = '#3c4048'; x2.lineWidth = 7; x2.setLineDash([13, 11]); x2.beginPath(); x2.arc(64, 64, 52, 0, Math.PI * 2); x2.stroke();
  return { glowTex: tex(c), glowGeo: new T.PlaneGeometry(.24, .24).rotateX(-Math.PI / 2), dashTex: tex(c2), glows: [], turn: false, turnAt: 0, order: [], shake: null, active: new Set(), from: null, to: null };
})();
function shakePiece(p) { if (reduceMotion || !p || !p.mesh) return; PFX.shake = { p, at: performance.now() }; PFX.active.add(p); }
function stepPieceFx(now) {
  const t = view.mode === 'table' ? view.table : myTable;
  const mine = !!t && t === myTable && myTurn() && !t.moving;
  const list = mine ? t.pieces.filter(p => !p.captured && who(p) === mySide && movesOf(t, p).length) : [];
  if (mine && !PFX.turn) {
    PFX.turn = true; PFX.turnAt = now;
    // 呼吸的先后：从你的左手边往右手边错开一点
    PFX.order = list.slice().sort((a, b) => (mySide === 'r' ? a.f - b.f : b.f - a.f) || (mySide === 'r' ? a.r - b.r : b.r - a.r));
  }
  if (!mine) PFX.turn = false;
  // 蓝光：拿起一个子时先收起来
  let gi = 0;
  if (mine && !selected) for (const p of list) {
    let g = PFX.glows[gi];
    // 紧跟在棋盘、棋子这些不透明的东西后面画（不进透明那一批），后面的透明物件不会挡掉它
    if (!g) { g = new T.Mesh(PFX.glowGeo, new T.MeshBasicMaterial({ map: PFX.glowTex, transparent: false, depthWrite: false, blending: T.CustomBlending, blendSrc: T.SrcAlphaFactor, blendDst: T.OneMinusSrcAlphaFactor })); g.renderOrder = 1; scene.add(g); PFX.glows.push(g); }
    const i = PFX.order.indexOf(p);
    g.visible = true; g.position.copy(bpos(t, p.f, p.r, BOARD_Y + .0015));
    g.material.opacity = (.62 + .18 * Math.sin((now - PFX.turnAt) / 560 + i * .35)) * Math.min(1, (now - PFX.turnAt) / 300);
    gi++;
  }
  for (; gi < PFX.glows.length; gi++) PFX.glows[gi].visible = false;
  // 摇一摇：只动正在摇的子，完了摆回原位
  const rx = Math.cos(cam.yaw), rz = -Math.sin(cam.yaw);
  for (const p of [...PFX.active]) {
    if (!t || p.captured || p === selected || t.moving || !t.pieces.includes(p)) { PFX.active.delete(p); continue; }
    let dx = 0, live = false;
    if (PFX.shake && PFX.shake.p === p) { const k = (now - PFX.shake.at) / 380; if (k < 1) { live = true; dx = Math.sin(k * Math.PI * 6) * .013 * (1 - k); } else PFX.shake = null; }
    const base = bpos(t, p.f, p.r);
    if (live) p.mesh.position.set(base.x + rx * dx, base.y, base.z + rz * dx);
    else { p.mesh.position.copy(base); PFX.active.delete(p); }
  }
  // 上一步：起点虚线圈，落点的子外面一圈细线
  const last = t && t.view && !t.view.result && !t.moving && t.posLine ? t.view.last : null;
  if (!PFX.from) {
    PFX.from = new T.Mesh(new T.PlaneGeometry(.17, .17).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ map: PFX.dashTex, transparent: true, opacity: .45, depthWrite: false })); PFX.from.renderOrder = 2;
    PFX.to = new T.Mesh(new T.RingGeometry(.071, .079, 40).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ color: '#3c4048', transparent: true, opacity: .5, depthWrite: false })); PFX.to.renderOrder = 2;
    scene.add(PFX.from, PFX.to);
  }
  PFX.from.visible = PFX.to.visible = !!last && !pieceAt(t, fileOf(last.from), rankOf(last.from));
  if (PFX.from.visible) { PFX.from.position.copy(bpos(t, fileOf(last.from), rankOf(last.from), BOARD_Y + .0015)); PFX.to.position.copy(bpos(t, fileOf(last.to), rankOf(last.to), BOARD_Y + .0018)); }
}

// ---------- 将军：棋盘上方飞起来的弧线（试玩反馈第 6 条） ----------
// 每个正在将军的子画一条红色虚线：从它头顶起飞，越过中间的子，落在被将的将（帅）头上，一个小光点沿线一遍遍飞过去；
// 离得越远飞得越高。和观战者的建议（贴着棋盘画的箭头）不一样。将军期间文字一直显示：被将的一方轮到自己时
// 「你被将军了，这一步要保住帅」，别人「黑方将军」。翻开的暗子是对方的、反过来将了自己，也照样画（按公开的局面算）。
const CHECK_RED = '#e5484d';
let checkKey = '', checkObjs = [], checkT = null, checkSeen = '';
function checksOf(t) {
  const p = t && t.posObj; if (!p || !running(t) || vacantOf(t) || t.moving) return [];
  const out = [];
  for (const side of [0, 1]) { const k = p.king[side]; if (k == null || k >= 90) continue; const from = p.attackers(k, side ^ 1); if (from.length) out.push({ side, king: k, from }); }
  return out;
}
function clearCheck() { for (const o of checkObjs) { scene.remove(o); o.geometry.dispose(); o.material.dispose(); } checkObjs = []; $('checkTip').hidden = true; }
function checkArc(t, from, to) {
  const a = bpos(t, fileOf(from), rankOf(from), PIECE_Y + .03), b = bpos(t, fileOf(to), rankOf(to), PIECE_Y + .03), d = a.distanceTo(b);
  // 往上飞，也往侧面弯一点：镜头差不多是从上往下看的，只往上弯看起来就是一条直线
  const mid = a.clone().lerp(b, .5), side = V3(b.z - a.z, 0, a.x - b.x).normalize(); mid.y += .08 + .26 * d; mid.addScaledVector(side, .1 + .18 * d);
  const curve = new T.QuadraticBezierCurve3(a, mid, b), len = curve.getLength();
  const mat = new T.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { len: { value: len }, phase: { value: 0 }, color: { value: new T.Color(CHECK_RED) } },
    vertexShader: 'varying float u; void main(){ u = uv.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float len, phase; uniform vec3 color; varying float u;
      void main(){ float x = u * len; float dash = step(0.45, fract(x / 0.045)); float dot1 = exp(-pow((u - phase) * len / 0.03, 2.0));
        float a = max(dash * 0.85, dot1) * smoothstep(0.0, 0.04, u) ; gl_FragColor = vec4(mix(color, vec3(1.0), dot1 * 0.6), a); }` });
  const m = new T.Mesh(new T.TubeGeometry(curve, 48, COARSE ? .011 : .007, 6, false), mat); m.renderOrder = 6; m.userData.speed = .9 / Math.max(.4, len); return m;
}
function placeCheckTip() {
  const el = $('checkTip'); if (el.hidden) return;
  const sh = $('sheet'), r = !sh.hidden && sheetMode === 'bottom' ? sh.getBoundingClientRect() : null;
  el.style.bottom = `${r && r.height ? Math.max(12, innerHeight - r.top + 8) : 16}px`;
}
function checkText(t, c) {
  const kingName = CH[c.side === 0 ? 'r' : 'b'].K, mine = t === myTable && (c.side === 0 ? 'r' : 'b') === mySide && t.turn === mySide;
  return mine ? `你被将军了，这一步要保住${kingName}` : `${sideName(c.side === 0 ? 'b' : 'r')}将军`;
}
function stepCheck(now) {
  const t = view.mode === 'table' ? view.table : myTable;
  const cs = checksOf(t), key = t && cs.length ? `${t.no}|${t.posLine}|${t === myTable ? mySide : ''}` : '';
  if (key !== checkKey) {
    checkKey = key; clearCheck(); checkT = t;
    if (cs.length) {
      for (const c of cs) for (const f of c.from) { const m = checkArc(t, f, c.king); scene.add(m); checkObjs.push(m); }
      // 被将的将（帅）脚下一圈红
      for (const c of cs) { const ring = new T.Mesh(new T.RingGeometry(.075, .09, 40), new T.MeshBasicMaterial({ color: CHECK_RED, transparent: true, depthWrite: false })); ring.rotation.x = -Math.PI / 2; ring.position.copy(bpos(t, fileOf(c.king), rankOf(c.king), BOARD_Y + .002)); ring.renderOrder = 5; ring.userData.pulse = true; scene.add(ring); checkObjs.push(ring); }
      // 文字一直显示到解了：放在网页上底部那几行的上面（以前挂在桌边，有些窗口比例下会跑到屏幕外）
      const c = cs.find(x => x.side === (t.turn === 'r' ? 0 : 1)) || cs[0];
      $('checkTip').textContent = checkText(t, c); $('checkTip').hidden = false; placeCheckTip();
      const seen = `${t.no}|${t.ply}`; if (seen !== checkSeen) { checkSeen = seen; SND.check(); }
    }
  }
  for (const o of checkObjs) {
    if (o.userData.pulse) { o.material.opacity = .55 + .35 * Math.sin(now / 180); continue; }
    o.material.uniforms.phase.value = reduceMotion ? -1 : ((now / 1000) * o.userData.speed) % 1.15;
  }
}

// ---------- 桌边流光：每步限时（试玩反馈第 3 条，演示 docs/ring-countdown-demo.html） ----------
// 光沿桌面边缘顺时针流。轮到哪一方，光铺满这一方那条桌边：这一方左手边那一端固定，另一端随时间往回收，
// 绿 → 黄 → 红。走棋以后光从这一方左手边拐过桌角流到对面，路上拉长，到了正好铺满对面那条边；前后两端都连续移动。
// 最后 5 秒：光越来越粗、光晕越来越大，每到整秒亮一下；这一方的桌边往桌面里泛光；左手边那一端旁边的数字变大、每秒弹一下。
// 只画看着的这一桌。路线按桌子自己的方向算（红方在 +z），挂在桌子的 group 上。
const RING = (() => {
  const inset = .022, rr = .05, hw = TOP_W / 2 - inset, hd = TOP_D / 2 - inset, c = Math.PI * rr / 2, W = 2 * hw - 2 * rr, H = 2 * hd - 2 * rr;
  const arc = (cx, cz, a0) => ({ len: c, at: u => { const a = a0 + u * Math.PI / 2; return [cx + rr * Math.cos(a), cz + rr * Math.sin(a), -Math.sin(a), Math.cos(a)]; } });
  const seg = (ax, az, bx, bz, len) => ({ len, at: u => [ax + (bx - ax) * u, az + (bz - az) * u, (bx - ax) / len, (bz - az) / len] });
  // 从红方左手边那一端（-x，+z）起，顺时针：左边、黑方那条边、右边、红方那条边
  const P = [arc(-hw + rr, hd - rr, Math.PI / 2), seg(-hw, hd - rr, -hw, -hd + rr, H), arc(-hw + rr, -hd + rr, Math.PI), seg(-hw + rr, -hd, hw - rr, -hd, W),
    arc(hw - rr, -hd + rr, Math.PI * 1.5), seg(hw, -hd + rr, hw, hd - rr, H), arc(hw - rr, hd - rr, 0), seg(hw - rr, hd, -hw + rr, hd, W)];
  const PER = 2 * (W + H) + 4 * c;
  const at = s => { s = ((s % PER) + PER) % PER; for (const p of P) { if (s <= p.len) return p.at(p.len ? s / p.len : 0); s -= p.len; } return P[0].at(0); };
  return { PER, HALF: PER / 2, EW: W, at, hw: TOP_W / 2, hd: TOP_D / 2 };
})();
const RING_STOPS = [[1, [47, 191, 143]], [.5, [240, 168, 48]], [.22, [229, 72, 77]], [0, [229, 72, 77]]];
function ringColor(f) { for (let i = 0; i < RING_STOPS.length - 1; i++) { const [fa, ca] = RING_STOPS[i], [fb, cb] = RING_STOPS[i + 1]; if (f <= fa && f >= fb) { const u = (fa - f) / (fa - fb || 1); return ca.map((v, j) => (v + (cb[j] - v) * u) / 255); } } return RING_STOPS[f > 1 ? 0 : 3][1].map(v => v / 255); }
const ringEase = k => (k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
let ringGeo = null, spillGeo = null;
// 一圈的带子：沿路线每 1 厘米一段，宽 14 厘米；s 是路线上的位置，v 是横着的位置（−1…1）。哪一段亮、多粗、什么颜色都在着色器里按参数算
function ringGeometry() {
  if (ringGeo) return ringGeo;
  const n = Math.ceil(RING.PER / .01), half = .07, pos = [], sv = [], vv = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const s = RING.PER * i / n, [x, z, tx, tz] = RING.at(s), nx = -tz, nz = tx;
    for (const v of [-1, 1]) { pos.push(x + nx * half * v, 0, z + nz * half * v); sv.push(s); vv.push(v); }
    if (i < n) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  ringGeo = new T.BufferGeometry(); ringGeo.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); ringGeo.setAttribute('s', new T.Float32BufferAttribute(sv, 1)); ringGeo.setAttribute('v', new T.Float32BufferAttribute(vv, 1)); ringGeo.setIndex(idx);
  return ringGeo;
}
function makeRing(t) {
  const mat = new T.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    uniforms: { per: { value: RING.PER }, tail: { value: 0 }, len: { value: 0 }, color: { value: new T.Color() }, core: { value: .022 }, halo: { value: .03 }, haloA: { value: .3 }, sheen: { value: -1 }, beat: { value: 0 }, fade: { value: 1 }, edge: { value: new T.Vector2(RING.hw, RING.hd) } },
    vertexShader: 'attribute float s; attribute float v; varying float vs; varying float vv; varying vec2 vp; void main(){ vs = s; vv = v; vp = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `precision highp float; uniform float per, tail, len, core, halo, haloA, sheen, beat, fade; uniform vec3 color; uniform vec2 edge; varying float vs; varying float vv; varying vec2 vp;
      void main(){
        float d = mod(vs - tail, per); if (d > len) discard;
        float ends = smoothstep(0.0, 0.012, d) * smoothstep(0.0, 0.012, len - d);
        float dist = abs(vv) * 0.07;
        float c = 1.0 - smoothstep(core * 0.5 - 0.003, core * 0.5, dist);
        float h = exp(-pow(dist / halo, 2.0)) * haloA;
        float out1 = max(vp.x * sign(vp.x) - edge.x, vp.y * sign(vp.y) - edge.y);
        h *= 1.0 - smoothstep(-0.004, 0.0, out1);
        float sh = sheen >= 0.0 ? exp(-pow((d - sheen) / 0.05, 2.0)) * 0.7 : 0.0;
        vec3 col = mix(color, vec3(1.0), clamp(c * (sh + beat * 0.5), 0.0, 1.0));
        gl_FragColor = vec4(col, max(c * 0.95, h) * ends * fade);
      }`,
  });
  const mesh = new T.Mesh(ringGeometry(), mat); mesh.position.y = TABLE_Y + .0018; mesh.renderOrder = 4; mesh.frustumCulled = false; t.group.add(mesh);
  // 最后几秒：轮到的一方那条桌边往桌面里泛光（盖在棋盘上、棋子下面）
  if (!spillGeo) { spillGeo = new T.PlaneGeometry(TOP_W, .36); spillGeo.rotateX(-Math.PI / 2); }
  const smat = new T.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { color: { value: new T.Color() }, alpha: { value: 0 } },
    vertexShader: 'varying float k; void main(){ k = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 color; uniform float alpha; varying float k; void main(){ gl_FragColor = vec4(color, alpha * pow(1.0 - k, 1.6)); }' });
  const spill = new T.Mesh(spillGeo, smat); spill.position.y = BOARD_Y + .0015; spill.renderOrder = 3; spill.visible = false; t.group.add(spill);
  // 超时：左手边那一点闪一圈红光
  const flashRing = new T.Mesh(new T.RingGeometry(.03, .045, 40), new T.MeshBasicMaterial({ color: '#e5484d', transparent: true, depthWrite: false })); flashRing.rotation.x = -Math.PI / 2; flashRing.position.y = TABLE_Y + .003; flashRing.visible = false; t.group.add(flashRing);
  // 最后 10 秒的数字，在左手边那一端外侧
  const num = makeLabel(' ', 'normal'); num.visible = false; scene.add(num);
  return { mesh, mat, spill, smat, flashRing, num, A: 0, head: 0, tail: 0, side: null, anim: null, f: 1, shown: 0, flashAt: 0, numKey: '' };
}
function ringTarget(t) {
  if (!t.view || t.moveLeft == null || !t.moveSide || t.view.result) return null;
  const lim = t.view.moveMs || NETCFG.moveMs || 30000, left = t.moveLeft - (performance.now() - t.moveAt);
  return { side: t.moveSide, f: clamp(left / lim, 0, 1), left };
}
let ringT = null;
function stepRing(now) {
  const t = view.mode === 'table' ? view.table : myTable;
  if (ringT && ringT !== t && ringT.ring) { const g = ringT.ring; g.mesh.visible = g.spill.visible = g.num.visible = g.flashRing.visible = false; g.side = null; }
  ringT = t; if (!t || !t.group) return;
  const g = t.ring || (t.ring = makeRing(t)), tg = ringTarget(t);
  // 超时那一下：光收到左手边那一点，那一点闪一圈红光，这一方的桌边闪一下红
  if (g.side && tg && tg.side === g.side && tg.f <= 0 && !g.flashAt) { g.flashAt = now; g.flashSide = g.side; if (t === myTable && g.side === mySide) SND.timeout(); }
  // 自己的事出声：轮到你、最后 5 秒每秒滴答
  const mine = t === myTable && myTurn(); if (mine && !g.mine) SND.turn(); g.mine = mine;
  if (mine && tg) { const sec = Math.ceil(tg.left / 1000); if (sec <= 5 && sec >= 1 && sec !== g.tickSec) { g.tickSec = sec; SND.tick(); } } else g.tickSec = 0;
  if (!tg) { g.fade = Math.max(0, (g.fade == null ? 1 : g.fade) - .06); }
  else {
    g.fade = Math.min(1, (g.fade == null ? 0 : g.fade) + .1);
    const anchorOf = sd => (sd === 'r' ? 0 : RING.HALF);
    if (g.side == null) { g.A = anchorOf(tg.side); while (g.A < g.head) g.A += RING.PER; g.head = g.tail = g.A; g.anim = { start: now, dur: 650, h0: g.A, t0: g.A, c0: ringColor(1) }; g.side = tg.side; g.flashAt = 0; }
    else if (tg.side !== g.side) { g.anim = { start: now, dur: 950, h0: g.head, t0: g.tail, c0: ringColor(g.f) }; g.A += RING.HALF; g.side = tg.side; g.flashAt = 0; }
    else if (tg.f > g.f + .05) { g.anim = { start: now, dur: 500, h0: g.head, t0: g.tail, c0: ringColor(g.f) }; g.flashAt = 0; }
    g.f = tg.f;
    const want = g.A - RING.EW * tg.f;
    if (g.anim) {
      const k = Math.min(1, (now - g.anim.start) / g.anim.dur), kh = ringEase(k), kt = ringEase(Math.max(0, (k - .14) / .86));
      g.head = g.anim.h0 + (g.A - g.anim.h0) * kh; g.tail = Math.min(g.head, g.anim.t0 + (want - g.anim.t0) * kt);
      if (k >= 1) g.anim = null;
    } else { g.head = g.A; g.tail = want; }
  }
  const len = g.head - g.tail, hurry = tg && !g.anim && tg.left <= 5000 && tg.left > 0;
  const hk = hurry ? (5000 - tg.left) / 5000 : 0, beat = hurry ? Math.exp(-((performance.now() - t.moveAt + (t.moveLeft % 1000)) % 1000) / 1000 * 4.5) : 0;
  const col = tg ? ringColor(tg.f) : ringColor(0), cc = g.anim ? g.anim.c0.map((v, i) => v + (col[i] - v) * ringEase(Math.min(1, (now - g.anim.start) / g.anim.dur))) : col;
  const u = g.mat.uniforms; g.mesh.visible = g.fade > .01 && len > .002;
  u.tail.value = g.tail; u.len.value = len; u.color.value.setRGB(cc[0], cc[1], cc[2]); u.fade.value = g.fade;
  u.core.value = .03 + .014 * hk + .012 * beat; u.halo.value = .04 + .03 * hk + .03 * beat; u.haloA.value = .28 + .2 * hk + .35 * beat; u.beat.value = beat;
  u.sheen.value = reduceMotion ? -1 : ((now / 1500) % 1) * (len + .3) - .15;
  // 桌边泛光：最后 5 秒越来越浓、每秒跳一下；超时闪一下红
  const fk = g.flashAt ? (now - g.flashAt) / 900 : 1, fs = g.flashSide || g.side;
  let sa = hurry ? .07 + .1 * hk + .24 * beat * (.45 + .55 * hk) : 0, scol = cc;
  if (fk < 1) { sa = Math.max(sa, .42 * (1 - fk)); scol = [229 / 255, 72 / 255, 77 / 255]; }
  g.spill.visible = sa > .004 && !!fs;
  if (g.spill.visible) { g.smat.uniforms.alpha.value = sa; g.smat.uniforms.color.value.setRGB(scol[0], scol[1], scol[2]); g.spill.position.z = fs === 'r' ? RING.hd - .18 : -RING.hd + .18; g.spill.rotation.y = fs === 'r' ? 0 : Math.PI; }
  // 闪的那一圈
  const rk = g.flashAt ? (now - g.flashAt) / 700 : 1; g.flashRing.visible = rk < 1;
  if (g.flashRing.visible) { const [x, z] = RING.at(fs === 'r' ? 0 : RING.HALF); g.flashRing.position.x = x; g.flashRing.position.z = z; g.flashRing.scale.setScalar(1 + 5 * ringEase(rk)); g.flashRing.material.opacity = .85 * (1 - rk); }
  // 数字：最后 10 秒，左手边那一端外侧；最后 5 秒变大、每秒弹一下
  const secs = tg ? Math.ceil(tg.left / 1000) : 0, showNum = tg && !g.anim && secs <= 10 && secs >= 1 && g.fade > .5;
  g.num.visible = !!showNum;
  if (showNum) {
    const key = `${secs}|${hurry ? 1 : 0}`; if (key !== g.numKey) { g.numKey = key; setLabel(g.num, String(secs), hurry ? '#e5484d' : 'normal'); }
    const [x, z] = RING.at(g.side === 'r' ? 0 : RING.HALF), out = g.side === 'r' ? 1 : -1;
    g.num.position.copy(tw(t, x - out * .07, TABLE_Y + .1, z + out * .09)); fitLabel(g.num, g.num.material.map);
    const k = (hurry ? 1.5 : 1) * (1 + .32 * beat); g.num.scale.multiplyScalar(k);
  }
}

// ---------- loop ----------
// ---------- loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min(.1, (now - last) / 1000); last = now; const time = now / 1000;
  stepTweens(dt);
  const k = 1 - Math.exp(-dt * 7), off = viewOffsets();
  cam.tx += (goal.tx - cam.tx) * k; cam.tz += (goal.tz - cam.tz) * k; cam.d = Math.exp(lerp(Math.log(cam.d), Math.log(goal.d), k));
  cam.yaw = lerpAngle(cam.yaw, goal.yaw, k * .85); cam.pitch += (goal.pitch - cam.pitch) * k; cam.fov += (goal.fov - cam.fov) * k; cam.ox += (off.ox - cam.ox) * k; cam.oy += (off.oy - (view.mode === 'table' ? goal.dy : 0) - cam.oy) * k;
  placeCam(camera, cam.tx, cam.tz, cam.d, cam.yaw, cam.ox, cam.oy, cam.pitch, cam.fov);
  scene.fog.near = cam.d + 10; scene.fog.far = cam.d + 60;
  const ext = clamp(cam.d * .62, 4, 22), sc = sun.shadow.camera;
  if (Math.abs(sc.right - ext) > .05) { sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.updateProjectionMatrix(); }
  const back = V3(Math.sin(cam.yaw), 0, Math.cos(cam.yaw)), right = V3(Math.cos(cam.yaw), 0, -Math.sin(cam.yaw));
  sun.position.set(cam.tx - right.x * 7 + back.x * 8, 15, cam.tz - right.z * 7 + back.z * 8); sun.target.position.set(cam.tx, 0, cam.tz);
  const lo = view.mode === 'hall' ? clamp((cam.d - D.tableD * 2.4) / 3, 0, 1) : 0;
  for (const s of [...tables.map(t => t.label), ...hallLabels]) { s.material.opacity = lo; s.visible = lo > .02; }
  if (poolLabel) poolLabel.position.set(L.pool[0], stackTop() + .85, L.pool[1]);
  // 电脑轮到走时头上的灯闪（服务那边在想）
  for (const t of tables) { const f = t.posObj && !t.moving ? figOf(t, t.turn) : null; if (f && f.userData.kind === 'bot') f.userData.think = running(t) ? 1 : 0; }
  // 看一桌时，站在镜头和棋盘之间的人让开（淡掉）
  const vt = view.mode === 'table' ? view.table : null;
  for (const f of humans) {
    let want = 1; const st = f.userData.state;
    if (vt && st !== 'fly') { const dx = f.position.x - cam.tx, dz = f.position.z - cam.tz, rel = dx * back.x + dz * back.z, lat = dx * right.x + dz * right.z; if (rel > .45 && rel < 6 && Math.abs(lat) < 6) want = 0; }
    f.userData.wantOpacity = want; animHuman(f, dt, time, now); stepHand(f, dt);
  }
  const cy = Math.cos(goal.yaw - TURN), nearSide = cy > .7 ? 'r' : cy < -.7 ? 'b' : '';
  for (const t of tables) { t.stoolR.visible = !(t === vt && nearSide === 'r'); t.stoolB.visible = !t.blackIsBot && !(t === vt && nearSide === 'b'); }
  bots.forEach(b => animBot(b, dt, time));
  me.userData.ring.material.opacity = .55 + Math.sin(time * 3) * .3;
  stepLockRing(time); stepHoverRing(dt); stepTurn(); stepBubbles(); stepNames(); stepSays(now); stepPlate(); stepMarks(now, dt); stepRing(now); stepCheck(now); stepGuide(now); stepPieceFx(now); stepFoldRing(now);
  syncStack(now);
  if (now - hudAt > 250) { hudAt = now; hudTick(); }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------- boot ----------
// 字体：用系统自带的中文字体（苹方、微软雅黑……），不等网络字体，打开就画
async function loadFonts() {
  return;
  const link = $('fontsheet');
  await Promise.race([new Promise(r => { if (link.sheet) r(); else { link.addEventListener('load', r, { once: true }); link.addEventListener('error', r, { once: true }); } }), wait(2000)]);
  const text = '空桌当前所在人观战无人点击返回入座前往失败未中奖已继续对局级你好好棋这步妙想好再走请快一点谢谢建议承让再来一局盲盒抢座确定走回到离开这一桌台面全厅规则电脑0123456789号桌奖池楚河汉界帅仕相马车炮兵将士象卒+.…、等';
  try { await Promise.race([Promise.all([document.fonts.load(`900 64px "Noto Sans SC"`, text), document.fonts.load(`700 40px "Noto Sans SC"`, text)]), wait(2600)]); } catch (e) { /* 用后备字体 */ }
}
(async () => {
  await loadFonts();
  buildHall(); buildPool(); boardTex = boardTexture(false); boardTexDim = boardTexture(true);
  me = makeHuman('你'); me.position.set(L.me[0], 0, L.me[1]); me.rotation.y = Math.PI; me.userData.isMe = true; me.userData.level = 1;
  const ring = new T.Mesh(G.meRing, new T.MeshBasicMaterial({ color: COL.ink, transparent: true, opacity: .85, depthWrite: false })); ring.position.y = .012; me.add(ring); me.userData.ring = ring;
  D.W = stageEl.clientWidth || innerWidth; D.H = stageEl.clientHeight || innerHeight;
  updateDims(); setZoom(2);
  const o = viewOffsets(); cam.tx = goal.tx; cam.tz = goal.tz; cam.d = goal.d * 1.25; cam.ox = o.ox; cam.oy = o.oy; cam.pitch = goal.pitch; cam.fov = goal.fov;
  placeCam(camera, cam.tx, cam.tz, cam.d, 0, cam.ox, cam.oy, cam.pitch, cam.fov);
  hudTick();
  window.__jq = { NET, tables, figs, send, view, get lockT() { return lockT; }, get myTable() { return myTable; } };
  // 本机联调：网页在模拟器的 iframe 里看不到控制台，出错写进动态
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    const dbg = text => { gate(text); clearTimeout(dbg.t); dbg.t = setTimeout(ungate, 6000); };
    window.__dbg = dbg;
    // 联调脚本用：按格子编号走一步（和点子、点落点一样走 playMine）、看局面对不对
    Object.assign(window.__jq, {
      play(from, to) { const t = myTable, p = t && pieceAt(t, fileOf(from), rankOf(from)), mv = p && movesOf(t, p).find(m => sq(m.f, m.r) === to); if (!mv) return false; playMine(mv); return true; },
      state() { const t = myTable || lockT; return t && { no: t.no, turn: t.turn, ply: t.ply, moving: t.moving, legal: t.legal.map(m => [m.from, m.to]), same: !!t.posLine && sameBoard(t, t.posLine), myTurn: myTurn(), marks: marks.filter(m => m.table === t && !m.dying).map(m => [sq(m.from[0], m.from[1]), sq(m.to[0], m.to[1]), [...m.owners]]), props: ($('props')._list || []).length, sheet: $('shSt').textContent, boxes: myPending(t), result: t.view && t.view.result }; },
      feedText: () => feedLog.map(x => x.text),
      focus: no => focusTable(tables[no - 1], true),
      says: () => says.size,
      bootMs: Math.round(performance.now() - BOOT_AT),
      zoom: lv => setZoom(lv),
      bag: () => isShown($('bagPop')),
      act,
      // 新的几样：流光、将军、引导、声音、底部卡片的字
      ring: () => { const t = ringT, g = t && t.ring; return g && { no: t.no, side: g.side, f: +g.f.toFixed(3), len: +(g.head - g.tail).toFixed(3), visible: g.mesh.visible, spill: g.spill.visible, num: g.num.visible ? g.num.userData.key : null }; },
      checks: () => ({ arcs: checkObjs.length, label: $('checkTip').hidden ? null : $('checkTip').textContent }),
      setLine(line) { const t = myTable || lockT; setPieces(t, line, t.log); refreshBoard(t); },
      sqAt(f, r) { const t = myTable || lockT, p = screenOf(bpos(t, f, r)), rc = canvasEl.getBoundingClientRect(); return { x: p.x - rc.left, y: p.y - rc.top }; },
      picked: () => ({ selected: selected ? [selected.f, selected.r] : null, expect: !!(myTable && myTable.expect) }),
      fx: () => ({ glows: PFX.glows.filter(g => g.visible).length, last: !!(PFX.from && PFX.from.visible), shake: !!PFX.shake }),
      guide: () => !!guide,
      sound: () => SND.on,
      sheet: () => ({ title: $('shTitle').textContent, st: $('shSt').innerText, acts: [...$('shActions').querySelectorAll('button')].map(b => b.innerText) }),
    });
    addEventListener('error', e => dbg(`网页出错：${e.message}（${(e.filename || '').split('/').pop()}:${e.lineno}）`));
    addEventListener('unhandledrejection', e => dbg(`网页出错：${e.reason && e.reason.message || e.reason}`));
    addEventListener('keydown', e => { if (e.key === 'F9') { const t = myTable || lockT; dbg(`调试：myTable=${myTable && myTable.no} side=${mySide} view=${!!(t && t.view)} turn=${t && t.turn} moving=${t && t.moving} expect=${t && JSON.stringify(t.expect)} legal=${t && t.legal.length} pieces=${t && t.pieces.length} myTurn=${myTurn()} mode=${view.mode} vt=${view.table && view.table.no}`); } });
  }
  renderSnd();
  requestAnimationFrame(t => { last = t; frame(t); });
  startHb().catch(e => { console.error(e); gate('接上红包页时出错，请刷新网页重试'); });
})();
})();
