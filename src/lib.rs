//! 混乱揭棋：裁判（rules）和电脑棋手（engine）。
//!
//! - `pos`：公开的局面和走法。裁判和电脑共用，电脑只能拿到这个，所以不会偷看暗子。
//! - `rules`：裁判，握着洗牌，走子、翻子、判胜负。
//! - `eval`、`search`：电脑。翻子当成机会节点，按还扣着的身份取平均。
//! - `selfplay`：自对弈，给训练用。

pub mod eval;
pub mod pos;
pub mod rng;
pub mod rules;
pub mod search;
pub mod selfplay;
