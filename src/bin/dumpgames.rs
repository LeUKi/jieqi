//! 给 TypeScript 版规则做对照：随机下若干局，每一步写下合规走法（排好序）、走了哪一步、公开的结果，
//! 最后写结局。输出一行一个 JSON。
//! cargo run --release --bin dumpgames -- 300 > server/test/games.jsonl

use jieqi::rng::Rng;
use jieqi::rules::Game;

fn main() {
    let n: u64 = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(200);
    let mut rng = Rng::new(20261125);
    for seed in 0..n {
        let mut r = Rng::new(seed * 7919 + 1);
        let deck = Game::shuffled(&mut r);
        let mut g = Game::new(&deck);
        let mut plies = Vec::new();
        for _ in 0..260 {
            if g.outcome.is_some() {
                break;
            }
            let mut legal: Vec<(u8, u8)> = g.legal_moves().iter().map(|m| (m.from, m.to)).collect();
            if legal.is_empty() {
                break;
            }
            legal.sort();
            // 偏向吃子，让对局更快结束、多出现吃将和长将
            let caps: Vec<&(u8, u8)> = legal.iter().filter(|(_, t)| !g.pos.cells[*t as usize].is_empty()).collect();
            let &(f, t) = if !caps.is_empty() && rng.below(3) == 0 { caps[rng.below(caps.len())] } else { &legal[rng.below(legal.len())] };
            let line = g.pos.to_line();
            let info = g.play(jieqi::pos::Move { from: f, to: t }).unwrap();
            let rev = info.revealed.map(|(s, k)| format!("[{},{}]", s, k)).unwrap_or("null".into());
            let cap = info.captured.map(|(s, k, d)| format!("[{},{},{}]", s, k, d)).unwrap_or("null".into());
            plies.push(format!(
                "{{\"pos\":\"{}\",\"legal\":[{}],\"move\":[{},{}],\"revealed\":{},\"captured\":{},\"check\":{}}}",
                line,
                legal.iter().map(|(a, b)| format!("[{},{}]", a, b)).collect::<Vec<_>>().join(","),
                f,
                t,
                rev,
                cap,
                info.check
            ));
        }
        let out = g.outcome.map(|o| format!("{{\"winner\":{},\"reason\":\"{:?}\"}}", o.winner.map(|w| w.to_string()).unwrap_or("null".into()), o.reason)).unwrap_or("null".into());
        println!(
            "{{\"deck\":[{}],\"plies\":[{}],\"outcome\":{}}}",
            deck.iter().map(|(s, k)| format!("[{},{}]", s, k)).collect::<Vec<_>>().join(","),
            plies.join(","),
            out
        );
    }
}
