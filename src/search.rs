//! 电脑的搜索。只拿公开的局面（`Pos`），不知道暗子是什么。
//!
//! - 走翻开的子：主变搜索（PVS）+ 置换表 + 后面的安静步少搜一层（LMR）。
//! - 走扣着的子（走完要翻开）：机会节点。按还扣着的身份（颜色, 兵种）各试一遍，按个数加权取平均；
//!   用 Star1 剪枝：已经算过的几种加上剩下几种的最好/最坏情况，够不着窗口就提前收手。
//!   机会节点下面少搜一层。分数先夹在 ±CB 里再平均（「输掉将帅」按 -CB 算）。
//! - 吃对方半边的暗子：吃完那个子就没了，局面和它是什么无关，不用分支；它的身份留在「还扣着的」里，
//!   期望不变。
//! - 走完自己的将帅能被吃（包括翻开变成对方的子反将自己），下一层对方吃掉将帅，就是输。
//!
//! 强弱分档：思考的深度、节点上限、选步时加的随机量（`Limits`）。

use crate::eval::{eval, Weights, BASE};
use crate::pos::*;
use crate::rng::Rng;

pub const MATE: i32 = 30000;
const INF: i32 = 32000;
const MAX_PLY: usize = 64;
/// 机会节点里分数的上下限
const CB: i32 = 6000;
/// 机会节点下面多少搜几层
const CHANCE_R: i32 = 1;

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub depth: i32,
    pub nodes: u64,
    /// 选步时给每一步的分数加 0..noise 的随机量（分），弱档用
    pub noise: i32,
}

impl Limits {
    /// 设计稿：电脑分 3 档（1 级最弱）
    pub fn tier(t: u8) -> Limits {
        match t {
            1 => Limits { depth: 1, nodes: 50_000, noise: 150 },
            2 => Limits { depth: 3, nodes: 1_000_000, noise: 20 },
            _ => Limits { depth: 5, nodes: 3_000_000, noise: 0 },
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Tt {
    key: u64,
    score: i32,
    depth: i8,
    flag: u8, // 0 空 1 准确 2 下限（fail high） 3 上限（fail low）
    mv: Move,
}

pub struct Searcher {
    pub w: Weights,
    pub nodes: u64,
    limit_nodes: u64,
    stop: bool,
    killers: [[Move; 2]; MAX_PLY],
    pub rng: Rng,
    buf: Vec<Vec<Move>>,
    /// 对局里已经出现过的局面（上一次吃子以后的）；搜索里又走回去算和棋
    history: Vec<u64>,
    path: Vec<u64>,
    tt: Vec<Tt>,
    hist: Box<[[i32; NSQ]; NSQ]>,
    /// 这条线上已经有几个机会节点：嵌套的机会节点只做静态（吃子搜索）打分，不然 12 的几次方会炸
    chance_nest: u32,
}

#[inline]
fn victim_value(c: Cell) -> i32 {
    if c.is_empty() {
        0
    } else if c.dark() {
        300
    } else if c.kind() == K {
        100_000
    } else {
        BASE[c.kind() as usize] as i32
    }
}

const TT_BITS: u32 = 20;

impl Searcher {
    pub fn new(w: Weights, seed: u64) -> Searcher {
        Searcher {
            w,
            nodes: 0,
            limit_nodes: u64::MAX,
            stop: false,
            killers: [[Move::default(); 2]; MAX_PLY],
            rng: Rng::new(seed),
            buf: (0..MAX_PLY + 16).map(|_| Vec::with_capacity(96)).collect(),
            history: Vec::new(),
            path: Vec::new(),
            tt: vec![Tt::default(); 1 << TT_BITS],
            hist: Box::new([[0; NSQ]; NSQ]),
            chance_nest: 0,
        }
    }

    #[inline]
    fn tt_get(&self, key: u64) -> Option<Tt> {
        let e = self.tt[(key as usize) & ((1 << TT_BITS) - 1)];
        if e.flag != 0 && e.key == key {
            Some(e)
        } else {
            None
        }
    }
    #[inline]
    fn tt_put(&mut self, key: u64, depth: i32, score: i32, flag: u8, mv: Move) {
        let i = (key as usize) & ((1 << TT_BITS) - 1);
        let e = &mut self.tt[i];
        if e.key != key || depth as i8 >= e.depth || flag == 1 {
            *e = Tt { key, score, depth: depth as i8, flag, mv };
        }
    }

    /// 还扣着的身份和概率，概率大的在前
    fn outcomes(p: &Pos) -> Vec<(u8, u8, f32)> {
        let mut tot = 0f32;
        for s in 0..2 {
            for k in 1..KINDS {
                tot += p.pool[s][k].max(0.0);
            }
        }
        let mut v = Vec::with_capacity(12);
        if tot <= 0.0 {
            return v;
        }
        for s in 0..2u8 {
            for k in 1..KINDS as u8 {
                let n = p.pool[s as usize][k as usize];
                if n > 0.0 {
                    v.push((s, k, n / tot));
                }
            }
        }
        v.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap());
        v
    }

    fn order(&self, p: &Pos, moves: &mut [Move], ply: usize, tt_mv: Move) {
        let k = self.killers[ply.min(MAX_PLY - 1)];
        let hist = &self.hist;
        moves.sort_by_cached_key(|m| {
            let t = p.cells[m.to as usize];
            let a = p.cells[m.from as usize];
            let s = if *m == tt_mv {
                10_000_000
            } else if !t.is_empty() {
                1_000_000 + victim_value(t) * 10 - victim_value(a) / 10
            } else if *m == k[0] {
                900_000
            } else if *m == k[1] {
                800_000
            } else if a.dark() {
                // 暗子走动放后面（机会节点贵）
                -100_000 + hist[m.from as usize][m.to as usize].min(50_000)
            } else {
                hist[m.from as usize][m.to as usize].min(700_000)
            };
            -s
        });
    }

    fn qsearch(&mut self, p: &mut Pos, mut alpha: i32, beta: i32, ply: usize) -> i32 {
        self.nodes += 1;
        if p.king[(p.stm ^ 1) as usize] == NONE {
            return MATE - ply as i32;
        }
        let stand = eval(p, &self.w);
        if stand >= beta {
            return stand;
        }
        if stand > alpha {
            alpha = stand;
        }
        if ply >= MAX_PLY + 8 {
            return stand;
        }
        let mut moves = std::mem::take(&mut self.buf[ply]);
        moves.clear();
        p.pseudo_moves(p.stm, &mut moves);
        // 只看翻开的子吃子（暗子吃子要分支，太贵）
        moves.retain(|m| !p.cells[m.to as usize].is_empty() && !p.cells[m.from as usize].dark());
        self.order(p, &mut moves, ply, Move::default());
        for &m in moves.iter() {
            let t = p.cells[m.to as usize];
            if !t.dark() && t.kind() == K {
                self.buf[ply] = moves;
                return MATE - ply as i32;
            }
            // 吃了也追不回来的就不看（差值剪枝）
            if stand + victim_value(t) + 200 < alpha {
                continue;
            }
            let u = p.make(m, None);
            let sc = -self.qsearch(p, -beta, -alpha, ply + 1);
            p.unmake(m, u);
            if sc >= beta {
                self.buf[ply] = moves;
                return sc;
            }
            if sc > alpha {
                alpha = sc;
            }
        }
        self.buf[ply] = moves;
        alpha
    }

    /// 机会节点：扣着的子走完翻开，按还扣着的身份加权平均（Star1 剪枝）
    fn chance(&mut self, p: &mut Pos, m: Move, depth: i32, alpha: i32, beta: i32, ply: usize) -> i32 {
        let outs = Self::outcomes(p);
        if outs.is_empty() {
            return 0;
        }
        let d = if self.chance_nest > 0 { 0 } else { depth - 1 - CHANCE_R };
        self.chance_nest += 1;
        let (lo_b, hi_b) = (-CB as f32, CB as f32);
        let (alpha_f, beta_f) = (alpha as f32, beta as f32);
        let mut sum = 0f32;
        let mut rem = 1f32;
        for (s, k, pr) in outs {
            rem -= pr;
            let a = ((alpha_f - sum - rem * hi_b) / pr).max(lo_b).floor() as i32;
            let mut b = ((beta_f - sum - rem * lo_b) / pr).min(hi_b).ceil() as i32;
            if b <= a {
                b = a + 1;
            }
            let u = p.make(m, Some((s, k)));
            let v = -self.negamax(p, d, -b, -a, ply + 1);
            p.unmake(m, u);
            sum += pr * v.clamp(-CB, CB) as f32;
            if self.stop {
                break;
            }
            let rem_c = rem.max(0.0);
            if sum + rem_c * hi_b <= alpha_f {
                self.chance_nest -= 1;
                return (sum + rem_c * hi_b).floor() as i32;
            }
            if sum + rem_c * lo_b >= beta_f {
                self.chance_nest -= 1;
                return (sum + rem_c * lo_b).ceil() as i32;
            }
        }
        self.chance_nest -= 1;
        sum.round() as i32
    }

    /// 走一步的分数（从走的一方看）
    fn move_score(&mut self, p: &mut Pos, m: Move, depth: i32, alpha: i32, beta: i32, ply: usize) -> i32 {
        if p.cells[m.from as usize].dark() {
            return self.chance(p, m, depth, alpha, beta, ply);
        }
        let u = p.make(m, None);
        let sc = -self.negamax(p, depth - 1, -beta, -alpha, ply + 1);
        p.unmake(m, u);
        sc
    }

    fn negamax(&mut self, p: &mut Pos, depth: i32, mut alpha: i32, beta: i32, ply: usize) -> i32 {
        if p.king[(p.stm ^ 1) as usize] == NONE {
            return MATE - ply as i32;
        }
        if p.king[p.stm as usize] == NONE {
            return -(MATE - ply as i32);
        }
        // 走回了出现过的局面：一般算和棋；轮到的一方正被将军，说明对方在来回将军，按「长将判负」算对方吃亏
        // （真实对局里第三次才判，而且要这一段每步都将；这里从简）
        if ply > 0 && (self.path.contains(&p.hash) || self.history.contains(&p.hash)) {
            return if p.in_check(p.stm) { 1500 } else { 0 };
        }
        if depth <= 0 || ply >= MAX_PLY {
            return self.qsearch(p, alpha, beta, ply);
        }
        self.nodes += 1;
        if self.nodes >= self.limit_nodes {
            self.stop = true;
        }
        let alpha0 = alpha;
        let mut tt_mv = Move::default();
        if let Some(e) = self.tt_get(p.hash) {
            tt_mv = e.mv;
            if e.depth as i32 >= depth && ply > 0 {
                match e.flag {
                    1 => return e.score,
                    2 if e.score >= beta => return e.score,
                    3 if e.score <= alpha => return e.score,
                    _ => {}
                }
            }
        }
        let mut moves = std::mem::take(&mut self.buf[ply]);
        moves.clear();
        p.pseudo_moves(p.stm, &mut moves);
        if moves.is_empty() {
            self.buf[ply] = moves;
            return -(MATE - ply as i32);
        }
        // 能吃对方的将帅：直接赢
        if moves.iter().any(|m| {
            let t = p.cells[m.to as usize];
            !t.is_empty() && !t.dark() && t.kind() == K
        }) {
            self.buf[ply] = moves;
            return MATE - ply as i32;
        }
        self.order(p, &mut moves, ply, tt_mv);
        let in_check = p.in_check(p.stm);
        let mut best = -INF;
        let mut best_mv = moves[0];
        self.path.push(p.hash);
        for i in 0..moves.len() {
            let m = moves[i];
            let quiet = p.cells[m.to as usize].is_empty();
            let dark = p.cells[m.from as usize].dark();
            let sc = if i == 0 {
                self.move_score(p, m, depth, alpha, beta, ply)
            } else {
                // 后面的安静步先少搜一层、用零窗口试探
                let red = if depth >= 3 && i >= 4 && quiet && !dark && !in_check { 1 + (i >= 12) as i32 } else { 0 };
                let mut s = self.move_score(p, m, depth - red, alpha, alpha + 1, ply);
                if s > alpha && red > 0 {
                    s = self.move_score(p, m, depth, alpha, alpha + 1, ply);
                }
                if s > alpha && s < beta {
                    s = self.move_score(p, m, depth, alpha, beta, ply);
                }
                s
            };
            if sc > best {
                best = sc;
                best_mv = m;
            }
            if sc > alpha {
                alpha = sc;
            }
            if alpha >= beta {
                if quiet {
                    let k = &mut self.killers[ply.min(MAX_PLY - 1)];
                    if k[0] != m {
                        k[1] = k[0];
                        k[0] = m;
                    }
                    let h = &mut self.hist[m.from as usize][m.to as usize];
                    *h = (*h + depth * depth).min(1_000_000);
                }
                break;
            }
            if self.stop {
                break;
            }
        }
        self.path.pop();
        self.buf[ply] = moves;
        if !self.stop {
            let flag = if best >= beta { 2 } else if best <= alpha0 { 3 } else { 1 };
            self.tt_put(p.hash, depth, best, flag, best_mv);
        }
        best
    }

    /// 想一步：只在合规的走法里选（和裁判一样）。返回（走法, 分数）
    pub fn best_move(&mut self, pos: &Pos, lim: Limits) -> Option<(Move, i32)> {
        self.choose(pos, lim, &[], &[])
    }

    /// 同上，另外给出对局里出现过的局面（`history`，上一次吃子以后的），和一定不走的步（`avoid`，
    /// 比如裁判说走了就判长将输的）。`avoid` 把所有步都占了时不管它
    pub fn choose(&mut self, pos: &Pos, lim: Limits, history: &[u64], avoid: &[Move]) -> Option<(Move, i32)> {
        let mut legal = pos.legal_moves();
        if legal.is_empty() {
            return None;
        }
        if legal.iter().any(|m| !avoid.contains(m)) {
            legal.retain(|m| !avoid.contains(m));
        }
        self.history.clear();
        self.history.extend_from_slice(history);
        self.path.clear();
        self.path.push(pos.hash);
        self.nodes = 0;
        self.stop = false;
        self.chance_nest = 0;
        self.limit_nodes = lim.nodes;
        self.killers = [[Move::default(); 2]; MAX_PLY];
        for row in self.hist.iter_mut() {
            for h in row.iter_mut() {
                *h /= 8;
            }
        }
        let mut p = pos.clone();
        let mut scored: Vec<(Move, i32)> = legal.iter().map(|&m| (m, 0)).collect();
        // 先按吃子排一下
        self.order(&p, &mut legal, 0, Move::default());
        scored = legal.iter().map(|&m| (m, 0)).collect();
        let exact_all = lim.noise > 0;
        for depth in 1..=lim.depth.max(1) {
            let mut cur = Vec::with_capacity(scored.len());
            let mut alpha = -INF;
            for (i, &(m, _)) in scored.iter().enumerate() {
                let sc = if exact_all || i == 0 {
                    // 弱档要在几步之间随机挑，每一步都要准确的分数；强档只有第一步用全窗口
                    self.move_score(&mut p, m, depth, -INF, INF, 0)
                } else {
                    let s = self.move_score(&mut p, m, depth, alpha, alpha + 1, 0);
                    if s > alpha {
                        self.move_score(&mut p, m, depth, alpha, INF, 0)
                    } else {
                        s
                    }
                };
                cur.push((m, sc));
                if sc > alpha {
                    alpha = sc;
                }
                if self.stop {
                    break;
                }
            }
            if self.stop && cur.len() < scored.len() {
                // 这一层没算完：比上一层最好的还好的步才换上去
                cur.sort_by_key(|e| -e.1);
                if let Some(&(m, s)) = cur.first() {
                    if s > scored[0].1 || cur.iter().any(|e| e.0 == scored[0].0) {
                        let rest: Vec<(Move, i32)> = scored.iter().filter(|e| e.0 != m).cloned().collect();
                        scored = std::iter::once((m, s)).chain(rest).collect();
                    }
                }
                break;
            }
            // 稳定排序：分数一样时保持上一层的顺序
            cur.sort_by_key(|e| -e.1);
            scored = cur;
            if self.stop || scored[0].1 >= MATE - 100 {
                break;
            }
        }
        if lim.noise > 0 {
            let noisy: Vec<(Move, i32)> = scored.iter().map(|&(m, s)| (m, s + self.rng.below(lim.noise as usize + 1) as i32)).collect();
            let best = noisy.iter().max_by_key(|e| e.1).unwrap();
            let real = scored.iter().find(|e| e.0 == best.0).unwrap().1;
            return Some((best.0, real));
        }
        Some(scored[0])
    }
}
