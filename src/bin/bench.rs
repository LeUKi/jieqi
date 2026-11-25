//! 测速：从几个对局中途的局面出发，按固定深度想一步，统计节点数、用时。单线程。
//! cargo run --release --bin bench -- [--depth 4] [--n 40] [--w weights.txt]

use jieqi::eval::Weights;
use jieqi::rng::Rng;
use jieqi::rules::Game;
use jieqi::search::{Limits, Searcher};
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
    let depth: i32 = get("--depth").and_then(|s| s.parse().ok()).unwrap_or(4);
    let n: usize = get("--n").and_then(|s| s.parse().ok()).unwrap_or(40);
    let w = get("--w").and_then(|p| Weights::load(&p)).unwrap_or_default();
    // 局面：随机走 6–40 步
    let mut rng = Rng::new(99);
    let mut positions = Vec::new();
    let mut seed = 0;
    while positions.len() < n {
        seed += 1;
        let mut g = Game::from_seed(seed);
        let plies = 6 + rng.below(34);
        for _ in 0..plies {
            let l = g.legal_moves();
            if l.is_empty() || g.outcome.is_some() {
                break;
            }
            g.play(l[rng.below(l.len())]).unwrap();
        }
        if g.outcome.is_none() {
            positions.push(g.pos.clone());
        }
    }
    let mut s = Searcher::new(w, 1);
    let lim = Limits { depth, nodes: u64::MAX, noise: 0 };
    let t0 = Instant::now();
    let mut nodes = 0u64;
    let mut max_ms = 0f64;
    for p in &positions {
        let t = Instant::now();
        s.best_move(p, lim);
        nodes += s.nodes;
        max_ms = max_ms.max(t.elapsed().as_secs_f64() * 1000.0);
    }
    let secs = t0.elapsed().as_secs_f64();
    println!(
        "深度 {}：{} 个局面，平均每步 {:.0}ms（最慢 {:.0}ms），{:.0} 节点/步，{:.0} 千节点/秒",
        depth,
        positions.len(),
        secs * 1000.0 / positions.len() as f64,
        max_ms,
        nodes as f64 / positions.len() as f64,
        nodes as f64 / secs / 1000.0
    );
}
