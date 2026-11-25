//! 自对弈：裁判握洗牌，两边的电脑各自只看公开局面。记下每一步之前的公开局面和最后的结果，给训练用。

use crate::eval::Weights;
use crate::pos::*;
use crate::rng::Rng;
use crate::rules::{Game, Outcome, Reason};
use crate::search::{Limits, Searcher};

pub struct Record {
    /// 每一步走之前的公开局面（`Pos::to_line`）
    pub positions: Vec<String>,
    pub outcome: Outcome,
    pub plies: usize,
}

pub const MAX_PLIES: usize = 300;

/// 下一局。开头 `random_plies` 步随便走（让对局多样一些）
pub fn play(seed: u64, red: (&Weights, Limits), black: (&Weights, Limits), random_plies: usize) -> Record {
    let mut g = Game::from_seed(seed);
    let mut rng = Rng::new(seed ^ 0xABCD_EF01);
    let mut engines = [Searcher::new(red.0.clone(), seed.wrapping_mul(3)), Searcher::new(black.0.clone(), seed.wrapping_mul(7))];
    let lims = [red.1, black.1];
    let mut positions = Vec::new();
    while g.outcome.is_none() && g.moves.len() < MAX_PLIES {
        let side = g.pos.stm as usize;
        let legal = g.legal_moves();
        if legal.is_empty() {
            break;
        }
        positions.push(g.pos.to_line());
        let m = if g.moves.len() < random_plies {
            legal[rng.below(legal.len())]
        } else {
            let (hist, avoid) = repetition_info(&g);
            match engines[side].choose(&g.pos, lims[side], &hist, &avoid) {
                Some((m, _)) => m,
                None => break,
            }
        };
        g.play(m).expect("电脑只会走合规的步");
    }
    let outcome = g.outcome.unwrap_or(Outcome { winner: None, reason: Reason::NoCapture });
    Record { positions, outcome, plies: g.moves.len() }
}

/// 给电脑的重复局面信息：上一次吃子以后出现过的局面；走了裁判就判自己输（长将）的步。
/// 只试翻开的子的走法——暗子走动要翻开，裁判知道它是什么，电脑不能借这个偷看
pub fn repetition_info(g: &Game) -> (Vec<u64>, Vec<Move>) {
    let n = g.plies_no_capture as usize;
    let hist: Vec<u64> = g.history[g.history.len().saturating_sub(n + 1)..].to_vec();
    let side = g.pos.stm;
    let mut avoid = Vec::new();
    for m in g.legal_moves() {
        if g.pos.cells[m.from as usize].dark() {
            continue;
        }
        let mut g2 = g.clone();
        if g2.play(m).is_ok() {
            if let Some(o) = g2.outcome {
                if o.winner == Some(side ^ 1) {
                    avoid.push(m);
                }
            }
        }
    }
    (hist, avoid)
}
