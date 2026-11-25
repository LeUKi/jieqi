//! 裁判：握着整局的洗牌，按规则走子、翻子、判胜负。只有裁判知道暗子是什么。
//!
//! 胜负（设计稿第 0 节、第 1 节「写死的规则」）：
//! - 吃掉对方的将帅就赢（翻子可能让对方的子将到自己，下一步就会被吃）。
//! - 轮到的一方没有合规的走法就输（象棋里被将死、被困毙都算输）。
//! - 同一个局面出现第三次：这一段里一方每步都在将军，这一方输（长将判负）；否则和棋（长捉第一版也判和）。
//! - 双方各走 60 步没有吃子，和棋。

use crate::pos::*;
use crate::rng::Rng;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Reason {
    KingCaptured,
    NoMoves,
    PerpetualCheck,
    Repetition,
    NoCapture,
    Resign,
    Timeout,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Outcome {
    /// 赢的一方；和棋是 None
    pub winner: Option<u8>,
    pub reason: Reason,
}

impl Outcome {
    /// 从红方看的分数：赢 1、和 0.5、输 0
    pub fn red_score(&self) -> f32 {
        match self.winner {
            Some(RED) => 1.0,
            Some(_) => 0.0,
            None => 0.5,
        }
    }
}

/// 一步走完以后公开的东西
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct MoveInfo {
    pub mv: Move,
    pub side: u8,
    /// 扣着的子走完翻开是什么（颜色, 兵种）
    pub revealed: Option<(u8, u8)>,
    /// 吃掉的子（颜色, 兵种, 吃之前是不是扣着的）。被吃的暗子当场亮给所有人
    pub captured: Option<(u8, u8, bool)>,
    /// 这一步将军了没有（给对方的将帅）
    pub check: bool,
}

/// 30 个扣着的子按开局位置的顺序（红方 0–4 行在前，从下往上、从左往右）
pub fn dark_squares() -> Vec<usize> {
    (0..NSQ).filter(|&s| home_kind(s) != NONE && home_kind(s) != K).collect()
}

pub const NO_CAPTURE_PLIES: u32 = 120;

#[derive(Clone)]
pub struct Game {
    pub pos: Pos,
    /// 每一格扣着的子真正是什么：side << 3 | kind；没有是 255
    hidden: [u8; NSQ],
    pub history: Vec<u64>,
    pub moves: Vec<MoveInfo>,
    pub plies_no_capture: u32,
    pub outcome: Option<Outcome>,
}

impl Game {
    /// 按给定的洗牌开局：`deck[i]` 是第 i 个暗子位置（`dark_squares()` 的顺序）上的（颜色, 兵种）
    pub fn new(deck: &[(u8, u8)]) -> Game {
        let squares = dark_squares();
        assert_eq!(deck.len(), squares.len(), "要 30 个子");
        let mut cnt = [[0u8; KINDS]; 2];
        let mut hidden = [255u8; NSQ];
        for (i, &(s, k)) in deck.iter().enumerate() {
            assert!(s < 2 && k != K && (k as usize) < KINDS);
            cnt[s as usize][k as usize] += 1;
            hidden[squares[i]] = (s << 3) | k;
        }
        for s in 0..2 {
            for k in 0..KINDS {
                assert_eq!(cnt[s][k], DECK[k], "每方要 仕2 相2 马2 车2 炮2 兵5");
            }
        }
        let pos = Pos::start();
        Game { history: vec![pos.hash], pos, hidden, moves: Vec::new(), plies_no_capture: 0, outcome: None }
    }

    /// 洗牌：红黑 30 个子混在一起打乱
    pub fn shuffled(rng: &mut Rng) -> Vec<(u8, u8)> {
        let mut deck = Vec::with_capacity(30);
        for s in 0..2u8 {
            for k in 0..KINDS as u8 {
                for _ in 0..DECK[k as usize] {
                    deck.push((s, k));
                }
            }
        }
        rng.shuffle(&mut deck);
        deck
    }

    pub fn from_seed(seed: u64) -> Game {
        let mut rng = Rng::new(seed);
        Game::new(&Game::shuffled(&mut rng))
    }

    /// 每个暗子就是它开局位置上的子（颜色、兵种都和标准象棋一样）。测试用
    pub fn standard() -> Game {
        let deck: Vec<(u8, u8)> = dark_squares().iter().map(|&s| (if rank_of(s) <= 4 { RED } else { BLACK }, home_kind(s))).collect();
        Game::new(&deck)
    }

    pub fn hidden_at(&self, s: usize) -> Option<(u8, u8)> {
        let h = self.hidden[s];
        if h == 255 {
            None
        } else {
            Some((h >> 3, h & 7))
        }
    }

    pub fn legal_moves(&self) -> Vec<Move> {
        if self.outcome.is_some() {
            return Vec::new();
        }
        self.pos.legal_moves()
    }

    /// 走一步（要是合规的）。返回公开的信息；对局结束时 `outcome` 有值
    pub fn play(&mut self, m: Move) -> Result<MoveInfo, &'static str> {
        if self.outcome.is_some() {
            return Err("对局已经结束");
        }
        if !self.legal_moves().contains(&m) {
            return Err("这一步不合规");
        }
        let side = self.pos.stm;
        let (from, to) = (m.from as usize, m.to as usize);
        let mc = self.pos.cells[from];
        let tc = self.pos.cells[to];
        let revealed = if mc.dark() { self.hidden_at(from) } else { None };
        let captured = if tc.is_empty() {
            None
        } else if tc.dark() {
            let (s, k) = self.hidden_at(to).expect("暗子要有身份");
            Some((s, k, true))
        } else {
            Some((tc.side(), tc.kind(), false))
        };
        self.pos.make(m, revealed);
        // 被吃的暗子当场亮出来：它的身份不再扣着
        if let Some((s, k, true)) = captured {
            self.pos.pool[s as usize][k as usize] -= 1.0;
        }
        self.hidden[from] = 255;
        self.hidden[to] = 255;
        let check = self.pos.in_check(side ^ 1);
        let info = MoveInfo { mv: m, side, revealed, captured, check };
        self.moves.push(info);
        self.history.push(self.pos.hash);
        self.plies_no_capture = if captured.is_some() { 0 } else { self.plies_no_capture + 1 };

        if let Some((_, K, false)) = captured {
            self.outcome = Some(Outcome { winner: Some(side), reason: Reason::KingCaptured });
        } else if let Some(o) = self.repetition() {
            self.outcome = Some(o);
        } else if self.plies_no_capture >= NO_CAPTURE_PLIES {
            self.outcome = Some(Outcome { winner: None, reason: Reason::NoCapture });
        } else if self.pos.legal_moves().is_empty() {
            self.outcome = Some(Outcome { winner: Some(side), reason: Reason::NoMoves });
        }
        Ok(info)
    }

    /// 认输、超时：由服务调用
    pub fn finish(&mut self, loser: u8, reason: Reason) {
        if self.outcome.is_none() {
            self.outcome = Some(Outcome { winner: Some(loser ^ 1), reason });
        }
    }

    /// 同一个局面第三次出现时判：这一段里只有一方每步都将军，这一方输；不然和棋
    fn repetition(&self) -> Option<Outcome> {
        let h = *self.history.last()?;
        let seen: Vec<usize> = self.history.iter().enumerate().filter(|(_, &x)| x == h).map(|(i, _)| i).collect();
        if seen.len() < 3 {
            return None;
        }
        // history[i] 是走完第 i 步（moves[i-1]）以后的局面；这一段是 moves[first..now]
        let first = seen[seen.len() - 3];
        let seg = &self.moves[first..];
        let mut all_check = [true, true];
        let mut any = [false, false];
        for mi in seg {
            any[mi.side as usize] = true;
            if !mi.check {
                all_check[mi.side as usize] = false;
            }
        }
        let red = any[0] && all_check[0];
        let black = any[1] && all_check[1];
        Some(match (red, black) {
            (true, false) => Outcome { winner: Some(BLACK), reason: Reason::PerpetualCheck },
            (false, true) => Outcome { winner: Some(RED), reason: Reason::PerpetualCheck },
            _ => Outcome { winner: None, reason: Reason::Repetition },
        })
    }

    /// 开局公布用：整局洗牌写成一行字（30 个两位：颜色 r/b + 兵种 ABNRCP）
    pub fn deck_line(deck: &[(u8, u8)]) -> String {
        deck.iter().map(|&(s, k)| format!("{}{}", if s == RED { 'r' } else { 'b' }, b"KABNRCP"[k as usize] as char)).collect()
    }
}
