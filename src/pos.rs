//! 棋盘和走法：只用大家都看得到的信息。
//!
//! 棋盘 9 列 × 10 行，下标 = 行 × 9 + 列。红方在 0–4 行，黑方在 5–9 行。
//! 每一格是一个 `Cell`：空，或者一个子。翻开的子记真正的颜色和兵种；扣着的子只记
//! 「谁来走」（它所在那半边的一方）和「按什么走」（它站的开局位置上的兵种）。
//! 扣着的子没走过，所以一直在开局位置上。
//!
//! 走法生成、将军判断都只读这些公开信息，所以裁判和电脑用同一套代码，电脑也不可能偷看暗子。

pub const NSQ: usize = 90;
pub const RED: u8 = 0;
pub const BLACK: u8 = 1;

pub const K: u8 = 0; // 帅将
pub const A: u8 = 1; // 仕士
pub const B: u8 = 2; // 相象
pub const N: u8 = 3; // 马
pub const R: u8 = 4; // 车
pub const C: u8 = 5; // 炮
pub const P: u8 = 6; // 兵卒
pub const KINDS: usize = 7;
pub const NONE: u8 = 255;

/// 每方 15 个会被洗进去的子：仕 2、相 2、马 2、车 2、炮 2、兵 5
pub const DECK: [u8; KINDS] = [0, 2, 2, 2, 2, 2, 5];

#[inline]
pub const fn sq(f: i32, r: i32) -> usize {
    (r * 9 + f) as usize
}
#[inline]
pub const fn file_of(s: usize) -> i32 {
    (s % 9) as i32
}
#[inline]
pub const fn rank_of(s: usize) -> i32 {
    (s / 9) as i32
}
#[inline]
pub const fn on_board(f: i32, r: i32) -> bool {
    f >= 0 && f < 9 && r >= 0 && r < 10
}
/// 这一行在 side 自己那半边
#[inline]
pub const fn own_half(side: u8, r: i32) -> bool {
    if side == RED {
        r <= 4
    } else {
        r >= 5
    }
}
#[inline]
pub const fn in_palace(side: u8, f: i32, r: i32) -> bool {
    f >= 3 && f <= 5 && if side == RED { r >= 0 && r <= 2 } else { r >= 7 && r <= 9 }
}

/// 开局位置上的兵种（红方那一半；黑方按行翻过来）。扣着的子按这个走
pub const fn home_kind(s: usize) -> u8 {
    let (f, r) = (file_of(s), rank_of(s));
    let r = if r >= 5 { 9 - r } else { r };
    match (r, f) {
        (0, 0) | (0, 8) => R,
        (0, 1) | (0, 7) => N,
        (0, 2) | (0, 6) => B,
        (0, 3) | (0, 5) => A,
        (0, 4) => K,
        (2, 1) | (2, 7) => C,
        (3, 0) | (3, 2) | (3, 4) | (3, 6) | (3, 8) => P,
        _ => NONE,
    }
}

/// 一格。0 是空；bit7 有子，bit6 扣着，bit3 颜色（扣着时是谁来走），bit0–2 兵种（扣着时是按什么走）
#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, Default)]
pub struct Cell(pub u8);

impl Cell {
    pub const EMPTY: Cell = Cell(0);
    #[inline]
    pub const fn piece(side: u8, kind: u8, dark: bool) -> Cell {
        Cell(0x80 | if dark { 0x40 } else { 0 } | (side << 3) | kind)
    }
    #[inline]
    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }
    #[inline]
    pub const fn side(self) -> u8 {
        (self.0 >> 3) & 1
    }
    #[inline]
    pub const fn kind(self) -> u8 {
        self.0 & 7
    }
    #[inline]
    pub const fn dark(self) -> bool {
        self.0 & 0x40 != 0
    }
    /// 0–31，给哈希用
    #[inline]
    const fn code(self) -> usize {
        ((self.0 >> 3) & 1) as usize * 16 + if self.dark() { 8 } else { 0 } + (self.0 & 7) as usize
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, Default)]
pub struct Move {
    pub from: u8,
    pub to: u8,
}

const fn splitmix(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E3779B97F4A7C15);
    let mut z = x;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
    z ^ (z >> 31)
}
const fn build_zob() -> [[u64; 32]; NSQ] {
    let mut t = [[0u64; 32]; NSQ];
    let mut i = 0;
    while i < NSQ {
        let mut j = 0;
        while j < 32 {
            t[i][j] = splitmix((i * 32 + j) as u64 * 0x1234_5679 + 7);
            j += 1;
        }
        i += 1;
    }
    t
}
static ZOB: [[u64; 32]; NSQ] = build_zob();
const ZOB_STM: u64 = 0xD1B5_4A32_D192_ED03;

/// 公开的局面：裁判和电脑都只看这个
#[derive(Clone)]
pub struct Pos {
    pub cells: [Cell; NSQ],
    /// 轮到谁走
    pub stm: u8,
    /// 还扣着的身份：pool[颜色][兵种]。真实对局里是精确的个数；电脑搜索时吃掉暗子不知道是什么，就不减（期望不变）
    pub pool: [[f32; KINDS]; 2],
    pub hash: u64,
    /// 将帅在哪；被吃掉是 NONE
    pub king: [u8; 2],
}

pub struct Undo {
    from_cell: Cell,
    to_cell: Cell,
    revealed: Option<(u8, u8)>,
    hash: u64,
    king: [u8; 2],
}

impl Pos {
    /// 开局：帅、将翻开摆原位，其余 30 个子扣着摆在双方 30 个开局位置上
    pub fn start() -> Pos {
        let mut cells = [Cell::EMPTY; NSQ];
        for s in 0..NSQ {
            let k = home_kind(s);
            if k == NONE {
                continue;
            }
            let side = if rank_of(s) <= 4 { RED } else { BLACK };
            cells[s] = if k == K { Cell::piece(side, K, false) } else { Cell::piece(side, k, true) };
        }
        let mut pool = [[0f32; KINDS]; 2];
        for side in 0..2 {
            for k in 0..KINDS {
                pool[side][k] = DECK[k] as f32;
            }
        }
        let mut p = Pos { cells, stm: RED, pool, hash: 0, king: [sq(4, 0) as u8, sq(4, 9) as u8] };
        p.hash = p.compute_hash();
        p
    }

    pub fn compute_hash(&self) -> u64 {
        let mut h = if self.stm == BLACK { ZOB_STM } else { 0 };
        for s in 0..NSQ {
            if !self.cells[s].is_empty() {
                h ^= ZOB[s][self.cells[s].code()];
            }
        }
        h
    }

    /// 扣着的子还有多少个
    pub fn dark_count(&self) -> usize {
        self.cells.iter().filter(|c| !c.is_empty() && c.dark()).count()
    }

    /// side 的子能不能吃 target：翻开的对方的子，或者任何扣着的子（不管在哪半边，吃了翻开，是自己的也照样拿掉）
    #[inline]
    fn can_take(target: Cell, side: u8) -> bool {
        !target.is_empty() && (target.dark() || target.side() != side)
    }

    /// 某一格上的子能走到哪（不管走完自己的将帅是否被吃）。扣着的子按开局位置的兵种走，
    /// 仕不出九宫、相不过河；翻开的仕、相不受九宫和河的限制
    pub fn piece_moves(&self, from: usize, out: &mut Vec<Move>) {
        let c = self.cells[from];
        if c.is_empty() {
            return;
        }
        let side = c.side();
        let (f0, r0) = (file_of(from), rank_of(from));
        let fr = from as u8;
        let mut push = |f: i32, r: i32, out: &mut Vec<Move>| {
            let t = sq(f, r);
            let tc = self.cells[t];
            if tc.is_empty() || Self::can_take(tc, side) {
                out.push(Move { from: fr, to: t as u8 });
            }
        };
        match c.kind() {
            R => {
                for (df, dr) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let (mut f, mut r) = (f0 + df, r0 + dr);
                    while on_board(f, r) {
                        let tc = self.cells[sq(f, r)];
                        if tc.is_empty() {
                            out.push(Move { from: fr, to: sq(f, r) as u8 });
                        } else {
                            if Self::can_take(tc, side) {
                                out.push(Move { from: fr, to: sq(f, r) as u8 });
                            }
                            break;
                        }
                        f += df;
                        r += dr;
                    }
                }
            }
            C => {
                for (df, dr) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let (mut f, mut r) = (f0 + df, r0 + dr);
                    while on_board(f, r) && self.cells[sq(f, r)].is_empty() {
                        out.push(Move { from: fr, to: sq(f, r) as u8 });
                        f += df;
                        r += dr;
                    }
                    f += df;
                    r += dr;
                    while on_board(f, r) {
                        let tc = self.cells[sq(f, r)];
                        if !tc.is_empty() {
                            if Self::can_take(tc, side) {
                                out.push(Move { from: fr, to: sq(f, r) as u8 });
                            }
                            break;
                        }
                        f += df;
                        r += dr;
                    }
                }
            }
            N => {
                for (df, dr, lf, lr) in [(1, 2, 0, 1), (-1, 2, 0, 1), (1, -2, 0, -1), (-1, -2, 0, -1), (2, 1, 1, 0), (2, -1, 1, 0), (-2, 1, -1, 0), (-2, -1, -1, 0)] {
                    let (f, r) = (f0 + df, r0 + dr);
                    if on_board(f, r) && self.cells[sq(f0 + lf, r0 + lr)].is_empty() {
                        push(f, r, out);
                    }
                }
            }
            B => {
                for (df, dr) in [(1, 1), (1, -1), (-1, 1), (-1, -1)] {
                    let (f, r) = (f0 + 2 * df, r0 + 2 * dr);
                    if !on_board(f, r) || !self.cells[sq(f0 + df, r0 + dr)].is_empty() {
                        continue;
                    }
                    if c.dark() && !own_half(side, r) {
                        continue;
                    }
                    push(f, r, out);
                }
            }
            A => {
                for (df, dr) in [(1, 1), (1, -1), (-1, 1), (-1, -1)] {
                    let (f, r) = (f0 + df, r0 + dr);
                    if !on_board(f, r) {
                        continue;
                    }
                    if c.dark() && !in_palace(side, f, r) {
                        continue;
                    }
                    push(f, r, out);
                }
            }
            K => {
                for (df, dr) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let (f, r) = (f0 + df, r0 + dr);
                    if in_palace(side, f, r) {
                        push(f, r, out);
                    }
                }
                // 将帅照面：同一列中间没有子，就能直接吃对方的将帅
                let other = self.king[(side ^ 1) as usize];
                if other != NONE && file_of(other as usize) == f0 {
                    let (lo, hi) = if r0 < rank_of(other as usize) { (r0, rank_of(other as usize)) } else { (rank_of(other as usize), r0) };
                    if ((lo + 1)..hi).all(|r| self.cells[sq(f0, r)].is_empty()) {
                        out.push(Move { from: fr, to: other });
                    }
                }
            }
            P => {
                let fwd = if side == RED { 1 } else { -1 };
                if on_board(f0, r0 + fwd) {
                    push(f0, r0 + fwd, out);
                }
                if !own_half(side, r0) {
                    for df in [1, -1] {
                        if on_board(f0 + df, r0) {
                            push(f0 + df, r0, out);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    /// side 所有能走的（不管走完自己的将帅是否被吃）
    pub fn pseudo_moves(&self, side: u8, out: &mut Vec<Move>) {
        for s in 0..NSQ {
            let c = self.cells[s];
            if !c.is_empty() && c.side() == side {
                self.piece_moves(s, out);
            }
        }
    }

    /// side 的将帅现在能不能被对方吃（被将军，或者已经没了）
    pub fn in_check(&self, side: u8) -> bool {
        let ks = self.king[side as usize];
        if ks == NONE {
            return true;
        }
        self.attacked(ks as usize, side ^ 1)
    }

    /// by 这一方有没有子能吃到 target 这一格
    pub fn attacked(&self, target: usize, by: u8) -> bool {
        let mut buf = Vec::with_capacity(24);
        for s in 0..NSQ {
            let c = self.cells[s];
            if c.is_empty() || c.side() != by {
                continue;
            }
            buf.clear();
            self.piece_moves(s, &mut buf);
            if buf.iter().any(|m| m.to as usize == target) {
                return true;
            }
        }
        false
    }

    /// 走一步。扣着的子走完翻开：`reveal` 是它翻开以后的（颜色, 兵种）——真实对局里由裁判按洗牌给，
    /// 电脑搜索时按还扣着的身份一个一个试。被吃的暗子直接拿掉
    pub fn make(&mut self, m: Move, reveal: Option<(u8, u8)>) -> Undo {
        let (from, to) = (m.from as usize, m.to as usize);
        let mc = self.cells[from];
        let tc = self.cells[to];
        let u = Undo { from_cell: mc, to_cell: tc, revealed: None, hash: self.hash, king: self.king };
        let mut u = u;
        let moved = if mc.dark() {
            let (s, k) = reveal.expect("扣着的子走动要给翻开以后的身份");
            let v = &mut self.pool[s as usize][k as usize];
            *v -= 1.0;
            u.revealed = Some((s, k));
            Cell::piece(s, k, false)
        } else {
            mc
        };
        if !tc.is_empty() {
            self.hash ^= ZOB[to][tc.code()];
            if !tc.dark() && tc.kind() == K {
                self.king[tc.side() as usize] = NONE;
            }
        }
        self.hash ^= ZOB[from][mc.code()] ^ ZOB[to][moved.code()] ^ ZOB_STM;
        if moved.kind() == K && !moved.dark() {
            self.king[moved.side() as usize] = to as u8;
        }
        self.cells[from] = Cell::EMPTY;
        self.cells[to] = moved;
        self.stm ^= 1;
        u
    }

    pub fn unmake(&mut self, m: Move, u: Undo) {
        self.cells[m.from as usize] = u.from_cell;
        self.cells[m.to as usize] = u.to_cell;
        if let Some((s, k)) = u.revealed {
            self.pool[s as usize][k as usize] += 1.0;
        }
        self.hash = u.hash;
        self.king = u.king;
        self.stm ^= 1;
    }

    /// 合规的走法：走完自己的将帅不能被吃。扣着的子走完翻开是谁不知道，判断时当它还是自己的子
    /// （只当挡子用）；翻开以后变成对方的子、反过来将自己的军，那是走棋的人自己的运气
    pub fn legal_moves(&self) -> Vec<Move> {
        let side = self.stm;
        let mut ps = Vec::with_capacity(64);
        self.pseudo_moves(side, &mut ps);
        let mut p = self.clone();
        let mut out = Vec::with_capacity(ps.len());
        for m in ps {
            // 吃掉对方的将帅：一定能走，走了就赢
            let tc = self.cells[m.to as usize];
            if !tc.is_empty() && !tc.dark() && tc.kind() == K {
                out.push(m);
                continue;
            }
            let mc = self.cells[m.from as usize];
            let rev = if mc.dark() { Some((side, mc.kind())) } else { None };
            // 当成自己的子试走：pool 可能被减到负数，unmake 会加回来
            let u = p.make(m, rev);
            let bad = p.in_check(side);
            p.unmake(m, u);
            if !bad {
                out.push(m);
            }
        }
        out
    }

    /// 写成一行字：90 格（每行 9 个，红方第 0 行在前）+ 轮到谁 + 还扣着的 14 个数。
    /// 空 `.`；翻开的红子大写、黑子小写（KABNRCP）；扣着的 `x`（在哪半边就是谁走，按开局位置的兵种走）
    pub fn to_line(&self) -> String {
        let mut s = String::with_capacity(140);
        for i in 0..NSQ {
            let c = self.cells[i];
            let ch = if c.is_empty() {
                '.'
            } else if c.dark() {
                'x'
            } else {
                let l = b"KABNRCP"[c.kind() as usize] as char;
                if c.side() == RED {
                    l
                } else {
                    l.to_ascii_lowercase()
                }
            };
            s.push(ch);
        }
        s.push(' ');
        s.push(if self.stm == RED { 'r' } else { 'b' });
        for side in 0..2 {
            for k in 1..KINDS {
                s.push(' ');
                s.push_str(&format!("{}", self.pool[side][k].round() as i32));
            }
        }
        s
    }

    pub fn from_line(line: &str) -> Option<Pos> {
        let mut it = line.split_whitespace();
        let board = it.next()?;
        if board.chars().count() != NSQ {
            return None;
        }
        let mut cells = [Cell::EMPTY; NSQ];
        let mut king = [NONE; 2];
        for (i, ch) in board.chars().enumerate() {
            cells[i] = match ch {
                '.' => Cell::EMPTY,
                'x' => {
                    let k = home_kind(i);
                    if k == NONE || k == K {
                        return None;
                    }
                    Cell::piece(if rank_of(i) <= 4 { RED } else { BLACK }, k, true)
                }
                _ => {
                    let side = if ch.is_ascii_uppercase() { RED } else { BLACK };
                    let k = "KABNRCP".find(ch.to_ascii_uppercase())? as u8;
                    if k == K {
                        king[side as usize] = i as u8;
                    }
                    Cell::piece(side, k, false)
                }
            };
        }
        let stm = match it.next()? {
            "r" => RED,
            "b" => BLACK,
            _ => return None,
        };
        let mut pool = [[0f32; KINDS]; 2];
        for side in 0..2 {
            for k in 1..KINDS {
                pool[side][k] = it.next()?.parse::<f32>().ok()?;
            }
        }
        let mut p = Pos { cells, stm, pool, hash: 0, king };
        p.hash = p.compute_hash();
        Some(p)
    }
}

/// 记谱用：「炮二平五」这样的写法。红方列号从右往左一到九，黑方从左往右１到９；扣着的子前面加「暗」
pub fn notate(p: &Pos, m: Move) -> String {
    let c = p.cells[m.from as usize];
    let side = c.side();
    let names: [[&str; 7]; 2] = [["帅", "仕", "相", "马", "车", "炮", "兵"], ["将", "士", "象", "马", "车", "炮", "卒"]];
    let nums_r = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    let nums_b = ["０", "１", "２", "３", "４", "５", "６", "７", "８", "９"];
    let file = |f: i32| if side == RED { 9 - f } else { f + 1 };
    let n = |k: i32| if side == RED { nums_r[k as usize] } else { nums_b[k as usize] };
    let (f0, r0, f1, r1) = (file_of(m.from as usize), rank_of(m.from as usize), file_of(m.to as usize), rank_of(m.to as usize));
    let fwd = if side == RED { r1 - r0 } else { r0 - r1 };
    let act = if fwd == 0 { "平" } else if fwd > 0 { "进" } else { "退" };
    let k = c.kind();
    let straight = matches!(k, R | C | P | K);
    let tail = if straight && f0 == f1 { n(fwd.abs()) } else { n(file(f1)) };
    format!("{}{}{}{}{}", if c.dark() { "暗" } else { "" }, names[side as usize][k as usize], n(file(f0)), act, tail)
}
