//! 局面打分。只看公开信息：翻开的子按兵种算；扣着的子按「还扣着的身份」算期望——
//! 一个暗子是自己颜色的概率、是对方颜色的概率，各乘兵种的价值。
//!
//! 打分 = 特征 · 权重。权重靠自对弈训练（Texel 调参，见 `bin/tune.rs`），写在 weights.txt；
//! 没有训练过时用下面手写的初值。特征全部从红方看（红减黑）。

use crate::pos::*;

/// 兵种的基础价值（扣着的子算期望、威胁时用；单位：兵 = 100）
pub const BASE: [f32; KINDS] = [0.0, 200.0, 200.0, 400.0, 900.0, 450.0, 100.0];

pub const NF: usize = 22;
pub const FEATURE_NAMES: [&str; NF] = [
    "仕",                              // 0  翻开的子（个数差）
    "相",                              // 1
    "马",                              // 2
    "车",                              // 3
    "炮",                              // 4
    "兵",                              // 5
    "过河兵",                          // 6
    "暗子是自己的（期望价值差）",      // 7
    "暗子是对方的（期望价值差）",      // 8
    "车能走的步数",                    // 9
    "马能走的步数",                    // 10
    "炮能走的步数",                    // 11
    "仕相兵帅能走的步数",              // 12
    "暗子能走的步数",                  // 13
    "在对方半边的车马炮兵",            // 14
    "九宫里自己的仕相",                // 15
    "对方将帅附近自己的车马炮",        // 16 离对方将帅横竖各 2 格以内
    "和对方将帅同一列的自己的车炮",    // 17
    "被对方吃得到的翻开的子（价值）",  // 18 红被威胁的减黑被威胁的，取负
    "不该走的一方被威胁的价值",        // 19 轮到红走时算黑被威胁的（正），轮到黑走时算红的（负）
    "暗子被对方吃得到的个数",          // 20
    "先手",                            // 21
];

#[derive(Clone, Debug)]
pub struct Weights(pub [f32; NF]);

/// 训练好的权重（weights.txt，SPSA 调出来的）；读不出来时用手写的初值
impl Default for Weights {
    fn default() -> Self {
        Weights::from_text(include_str!("../weights.txt")).unwrap_or_else(Weights::handwritten)
    }
}

impl Weights {
    /// 手写的初值（训练的起点）
    pub fn handwritten() -> Weights {
        Weights([
            200.0, 200.0, 400.0, 900.0, 450.0, 100.0, 80.0, 1.0, -0.3, 3.0, 4.0, 2.0, 1.0, 1.0, 20.0, 25.0, 30.0, 40.0, 0.10, 0.40, -10.0, 20.0,
        ])
    }
}

impl Weights {
    pub fn to_text(&self) -> String {
        self.0.iter().zip(FEATURE_NAMES.iter()).map(|(w, n)| format!("{:.4}\t{}\n", w, n)).collect()
    }
    pub fn from_text(t: &str) -> Option<Weights> {
        let mut w = [0f32; NF];
        let mut i = 0;
        for line in t.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if i >= NF {
                return None;
            }
            w[i] = line.split_whitespace().next()?.parse().ok()?;
            i += 1;
        }
        if i == NF {
            Some(Weights(w))
        } else {
            None
        }
    }
    pub fn load(path: &str) -> Option<Weights> {
        std::fs::read_to_string(path).ok().and_then(|t| Weights::from_text(&t))
    }
}

/// 特征，从红方看
pub fn features(p: &Pos) -> [f32; NF] {
    let mut f = [0f32; NF];
    let mut ev = [0f32; 2];
    let mut all = 0f32;
    for side in 0..2 {
        for k in 1..KINDS {
            let n = p.pool[side][k].max(0.0);
            ev[side] += n * BASE[k];
            all += n;
        }
    }
    let all = all.max(1e-6);
    let ev_one = [ev[0] / all, ev[1] / all];

    // 每一方能走到的格子（吃得到的格子），顺便数能走的步数
    let mut att = [0u128; 2];
    let mut buf = Vec::with_capacity(24);
    for s in 0..NSQ {
        let c = p.cells[s];
        if c.is_empty() {
            continue;
        }
        let side = c.side();
        let sign = if side == RED { 1.0 } else { -1.0 };
        buf.clear();
        p.piece_moves(s, &mut buf);
        let n = buf.len() as f32;
        for m in &buf {
            att[side as usize] |= 1u128 << m.to;
        }
        if c.dark() {
            f[7] += sign * ev_one[side as usize];
            f[8] += sign * ev_one[(side ^ 1) as usize];
            f[13] += sign * n;
            continue;
        }
        let k = c.kind();
        let r = rank_of(s);
        match k {
            R => f[9] += sign * n,
            N => f[10] += sign * n,
            C => f[11] += sign * n,
            _ => f[12] += sign * n,
        }
        if k != K {
            f[(k - 1) as usize] += sign;
        }
        if !own_half(side, r) {
            if k == P {
                f[6] += sign;
            }
            if matches!(k, R | N | C | P) {
                f[14] += sign;
            }
        } else if (k == A || k == B) && in_palace(side, file_of(s), r) {
            f[15] += sign;
        }
        // 对方将帅附近、同一列
        let ek = p.king[(side ^ 1) as usize];
        if ek != NONE && matches!(k, R | N | C) {
            let (ef, er) = (file_of(ek as usize), rank_of(ek as usize));
            if (file_of(s) - ef).abs() <= 2 && (r - er).abs() <= 2 {
                f[16] += sign;
            }
            if k != N && file_of(s) == ef {
                f[17] += sign;
            }
        }
    }
    // 被对方吃得到的子
    let mut threat = [0f32; 2];
    let mut dark_hit = [0f32; 2];
    for s in 0..NSQ {
        let c = p.cells[s];
        if c.is_empty() {
            continue;
        }
        let side = c.side() as usize;
        if att[side ^ 1] & (1u128 << s) == 0 {
            continue;
        }
        if c.dark() {
            dark_hit[side] += 1.0;
        } else if c.kind() != K {
            threat[side] += BASE[c.kind() as usize];
        }
    }
    f[18] = -(threat[0] - threat[1]);
    f[19] = if p.stm == RED { threat[1] } else { -threat[0] };
    f[20] = dark_hit[0] - dark_hit[1];
    f[21] = if p.stm == RED { 1.0 } else { -1.0 };
    f
}

/// 打分，从轮到走的一方看（单位：兵 = 100）
pub fn eval(p: &Pos, w: &Weights) -> i32 {
    let f = features(p);
    let mut s = 0f32;
    for i in 0..NF {
        s += f[i] * w.0[i];
    }
    let s = if p.stm == RED { s } else { -s };
    s.round().clamp(-20000.0, 20000.0) as i32
}
