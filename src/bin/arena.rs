//! 两种电脑对下，看谁强、各走一步要多久。
//! cargo run --release --bin arena -- --a 3 --b 2 --games 200 [--wa weights.txt] [--wb weights.txt] [--threads 16]
//! --a/--b 是分档（1–3），也可以写成 d4n0（深度 4、随机 0）

use jieqi::eval::Weights;
use jieqi::search::Limits;
use jieqi::selfplay::play;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

fn lim(s: &str) -> Limits {
    if let Ok(t) = s.parse::<u8>() {
        return Limits::tier(t);
    }
    // d4n0 或 d4n0k2000000
    let mut l = Limits { depth: 3, nodes: 50_000_000, noise: 0 };
    let mut cur = ' ';
    let mut num = String::new();
    let mut flush = |c: char, n: &str, l: &mut Limits| {
        if n.is_empty() {
            return;
        }
        let v: i64 = n.parse().unwrap();
        match c {
            'd' => l.depth = v as i32,
            'n' => l.noise = v as i32,
            'k' => l.nodes = v as u64,
            _ => {}
        }
    };
    for ch in s.chars() {
        if ch.is_ascii_digit() {
            num.push(ch);
        } else {
            flush(cur, &num, &mut l);
            num.clear();
            cur = ch;
        }
    }
    flush(cur, &num, &mut l);
    l
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
    let a = lim(&get("--a").unwrap_or("3".into()));
    let b = lim(&get("--b").unwrap_or("2".into()));
    let games: usize = get("--games").and_then(|s| s.parse().ok()).unwrap_or(100);
    let threads: usize = get("--threads").and_then(|s| s.parse().ok()).unwrap_or(16);
    let seed0: u64 = get("--seed").and_then(|s| s.parse().ok()).unwrap_or(1000);
    let wa = get("--wa").and_then(|p| Weights::load(&p)).unwrap_or_default();
    let wb = get("--wb").and_then(|p| Weights::load(&p)).unwrap_or_default();
    let next = Arc::new(AtomicUsize::new(0));
    let res = Arc::new(Mutex::new((0f32, 0usize, 0usize, std::collections::HashMap::<String, usize>::new())));
    let t0 = Instant::now();
    let hs: Vec<_> = (0..threads)
        .map(|_| {
            let (next, res, wa, wb) = (next.clone(), res.clone(), wa.clone(), wb.clone());
            std::thread::spawn(move || loop {
                let i = next.fetch_add(1, Ordering::SeqCst);
                if i >= games {
                    break;
                }
                // 同一个洗牌两边各执一次红
                let seed = seed0 + (i / 2) as u64;
                let a_red = i % 2 == 0;
                let r = if a_red { play(seed, (&wa, a), (&wb, b), 2) } else { play(seed, (&wb, b), (&wa, a), 2) };
                let red = r.outcome.red_score();
                let a_score = if a_red { red } else { 1.0 - red };
                let mut g = res.lock().unwrap();
                g.0 += a_score;
                g.1 += 1;
                g.2 += r.plies;
                *g.3.entry(format!("{:?}", r.outcome.reason)).or_insert(0) += 1;
            })
        })
        .collect();
    for h in hs {
        h.join().unwrap();
    }
    let g = res.lock().unwrap();
    let score = g.0 / g.1 as f32;
    let elo = if score > 0.0 && score < 1.0 { -400.0 * (1.0 / score - 1.0).log10() } else if score >= 1.0 { 999.0 } else { -999.0 };
    let secs = t0.elapsed().as_secs_f64();
    println!(
        "A {:?} 对 B {:?}：{} 局，A 得分 {:.1}%（约 {:+.0} 分），平均 {:.0} 步一局，用时 {:.1}s（每步约 {:.1}ms，{} 线程）",
        a,
        b,
        g.1,
        score * 100.0,
        elo,
        g.2 as f64 / g.1 as f64,
        secs,
        secs * 1000.0 * threads as f64 / g.2 as f64,
        threads
    );
    println!("结局：{:?}", g.3);
}
