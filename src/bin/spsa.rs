//! SPSA：直接拿对局胜负调权重。每一轮把权重往一个随机方向推一点（w+）、反方向推一点（w−），
//! 两组对下若干局（同一个洗牌两边各执一次红），哪边赢得多，权重就往哪边走一步。
//! cargo run --release --bin spsa -- --iters 600 --pairs 32 --lim d2n0 [--w weights.txt] --out wts/spsa.txt

use jieqi::eval::{Weights, FEATURE_NAMES, NF};
use jieqi::rng::Rng;
use jieqi::search::Limits;
use jieqi::selfplay::play;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

fn parse_lim(s: &str) -> Limits {
    let mut l = Limits { depth: 2, nodes: 50_000_000, noise: 0 };
    let (mut cur, mut num) = (' ', String::new());
    for ch in s.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_digit() {
            num.push(ch);
        } else {
            if let Ok(v) = num.parse::<i64>() {
                match cur {
                    'd' => l.depth = v as i32,
                    'n' => l.noise = v as i32,
                    'k' => l.nodes = v as u64,
                    _ => {}
                }
            }
            num.clear();
            cur = ch;
        }
    }
    l
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
    let iters: usize = get("--iters").and_then(|s| s.parse().ok()).unwrap_or(600);
    let pairs: usize = get("--pairs").and_then(|s| s.parse().ok()).unwrap_or(32);
    let threads: usize = get("--threads").and_then(|s| s.parse().ok()).unwrap_or(16);
    let lim = parse_lim(&get("--lim").unwrap_or("d2n0".into()));
    let out = get("--out").unwrap_or("wts/spsa.txt".into());
    let w0 = get("--w").and_then(|p| Weights::load(&p)).unwrap_or_else(Weights::handwritten);
    let mut theta: Vec<f64> = w0.0.iter().map(|&x| x as f64).collect();
    // 每个权重推多远：大约是它自己的 8%，太小的给个下限
    let mins = [10.0, 10.0, 15.0, 30.0, 15.0, 5.0, 5.0, 0.08, 0.05, 0.4, 0.4, 0.4, 0.3, 0.3, 4.0, 4.0, 5.0, 6.0, 0.02, 0.05, 2.0, 4.0];
    let c: Vec<f64> = (0..NF).map(|i| (theta[i].abs() * 0.08).max(mins[i])).collect();
    let mut rng = Rng::new(get("--seed").and_then(|s| s.parse().ok()).unwrap_or(7));
    let mut seed_base = 50_000_000u64;
    for it in 1..=iters {
        let delta: Vec<f64> = (0..NF).map(|_| if rng.below(2) == 0 { -1.0 } else { 1.0 }).collect();
        let mut wp = [0f32; NF];
        let mut wm = [0f32; NF];
        for i in 0..NF {
            wp[i] = (theta[i] + c[i] * delta[i]) as f32;
            wm[i] = (theta[i] - c[i] * delta[i]) as f32;
        }
        let (wp, wm) = (Weights(wp), Weights(wm));
        let next = Arc::new(AtomicUsize::new(0));
        let score = Arc::new(Mutex::new(0f64));
        let games = pairs * 2;
        let base = seed_base;
        seed_base += pairs as u64;
        let hs: Vec<_> = (0..threads)
            .map(|_| {
                let (next, score, wp, wm) = (next.clone(), score.clone(), wp.clone(), wm.clone());
                std::thread::spawn(move || loop {
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= games {
                        break;
                    }
                    let seed = base + (i / 2) as u64;
                    let plus_red = i % 2 == 0;
                    let r = if plus_red { play(seed, (&wp, lim), (&wm, lim), 6) } else { play(seed, (&wm, lim), (&wp, lim), 6) };
                    let red = r.outcome.red_score() as f64;
                    *score.lock().unwrap() += if plus_red { red } else { 1.0 - red };
                })
            })
            .collect();
        for h in hs {
            h.join().unwrap();
        }
        let s = *score.lock().unwrap() / games as f64;
        // 学习率慢慢变小
        let lr = 1.5 / (1.0 + it as f64 / 300.0);
        for i in 0..NF {
            theta[i] += lr * c[i] * (2.0 * s - 1.0) * delta[i];
        }
        if it % 10 == 0 || it == iters {
            let w = Weights(std::array::from_fn(|i| theta[i] as f32));
            std::fs::write(&out, w.to_text()).unwrap();
            eprintln!("第 {} 轮，w+ 得分 {:.2}；车 {:.0} 马 {:.0} 炮 {:.0} 兵 {:.0} 仕 {:.0} 相 {:.0}", it, s, theta[3], theta[2], theta[4], theta[5], theta[0], theta[1]);
        }
    }
    eprintln!("写到 {}", out);
    for i in 0..NF {
        eprintln!("{:>8.2} → {:>8.2}  {}", w0.0[i], theta[i], FEATURE_NAMES[i]);
    }
}
