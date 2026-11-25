//! 自对弈出训练数据：每一行「红方得分<TAB>公开局面」。
//! cargo run --release --bin gen -- --games 5000 --out data/round1.txt [--w weights.txt] [--lim d2n40] [--threads 16] [--seed 1]

use jieqi::eval::Weights;
use jieqi::search::Limits;
use jieqi::selfplay::play;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

fn parse_lim(s: &str) -> Limits {
    let mut l = Limits { depth: 2, nodes: 50_000_000, noise: 40 };
    let (mut cur, mut num) = (' ', String::new());
    let mut apply = |c: char, n: &str, l: &mut Limits| {
        if let Ok(v) = n.parse::<i64>() {
            match c {
                'd' => l.depth = v as i32,
                'n' => l.noise = v as i32,
                'k' => l.nodes = v as u64,
                _ => {}
            }
        }
    };
    for ch in s.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_digit() {
            num.push(ch);
        } else {
            apply(cur, &num, &mut l);
            num.clear();
            cur = ch;
        }
    }
    l
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
    let games: usize = get("--games").and_then(|s| s.parse().ok()).unwrap_or(1000);
    let threads: usize = get("--threads").and_then(|s| s.parse().ok()).unwrap_or(16);
    let seed0: u64 = get("--seed").and_then(|s| s.parse().ok()).unwrap_or(1);
    let out = get("--out").unwrap_or("data/gen.txt".into());
    let w = get("--w").and_then(|p| Weights::load(&p)).unwrap_or_default();
    let lim = parse_lim(&get("--lim").unwrap_or("d2n40".into()));
    if let Some(dir) = std::path::Path::new(&out).parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let file = Arc::new(Mutex::new(std::io::BufWriter::new(std::fs::File::create(&out).unwrap())));
    let next = Arc::new(AtomicUsize::new(0));
    let stats = Arc::new(Mutex::new((0usize, 0usize, [0usize; 3])));
    let hs: Vec<_> = (0..threads)
        .map(|_| {
            let (file, next, stats, w) = (file.clone(), next.clone(), stats.clone(), w.clone());
            std::thread::spawn(move || loop {
                let i = next.fetch_add(1, Ordering::SeqCst);
                if i >= games {
                    break;
                }
                let r = play(seed0 * 1_000_003 + i as u64, (&w, lim), (&w, lim), 4);
                let y = r.outcome.red_score();
                let mut buf = String::new();
                for (ply, p) in r.positions.iter().enumerate() {
                    if ply < 6 {
                        continue;
                    }
                    buf.push_str(&format!("{}\t{}\n", y, p));
                }
                file.lock().unwrap().write_all(buf.as_bytes()).unwrap();
                let mut s = stats.lock().unwrap();
                s.0 += 1;
                s.1 += r.positions.len();
                s.2[if y == 1.0 { 0 } else if y == 0.0 { 2 } else { 1 }] += 1;
                if s.0 % 500 == 0 {
                    eprintln!("{} 局，{} 个局面，红胜/和/黑胜 {:?}", s.0, s.1, s.2);
                }
            })
        })
        .collect();
    for h in hs {
        h.join().unwrap();
    }
    file.lock().unwrap().flush().unwrap();
    let s = stats.lock().unwrap();
    eprintln!("完成：{} 局，{} 个局面，红胜/和/黑胜 {:?}，写到 {}", s.0, s.1, s.2, out);
}
