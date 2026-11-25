//! Texel 调参：让打分的 sigmoid 去贴自对弈的结果。
//! cargo run --release --bin tune -- --data data/round1.txt [--w weights.txt] --out weights.txt [--iters 3000]
//!
//! 打分（从红方看）= 特征 · 权重；预测红方得分 = 1 / (1 + 10^(-K·打分/400))。
//! 先按现在的权重找最合适的 K，再用 Adam 把均方误差往下压。

use jieqi::eval::{features, Weights, FEATURE_NAMES, NF};
use jieqi::pos::Pos;
use std::sync::Arc;

fn sigmoid(k: f64, s: f64) -> f64 {
    1.0 / (1.0 + 10f64.powf(-k * s / 400.0))
}

fn error(xs: &[([f32; NF], f32)], w: &[f64; NF], k: f64) -> f64 {
    let mut e = 0.0;
    for (f, y) in xs {
        let s: f64 = (0..NF).map(|i| f[i] as f64 * w[i]).sum();
        let d = *y as f64 - sigmoid(k, s);
        e += d * d;
    }
    e / xs.len() as f64
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
    let data = get("--data").expect("--data 数据文件");
    let out = get("--out").unwrap_or("weights.txt".into());
    let iters: usize = get("--iters").and_then(|s| s.parse().ok()).unwrap_or(3000);
    let w0 = get("--w").and_then(|p| Weights::load(&p)).unwrap_or_default();

    let text = std::fs::read_to_string(&data).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    eprintln!("读到 {} 个局面，算特征……", lines.len());
    let lines = Arc::new(lines.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    let threads = 16;
    let chunk = (lines.len() + threads - 1) / threads;
    let hs: Vec<_> = (0..threads)
        .map(|t| {
            let lines = lines.clone();
            std::thread::spawn(move || {
                let mut v = Vec::new();
                for l in lines.iter().skip(t * chunk).take(chunk) {
                    let (y, p) = match l.split_once('\t') {
                        Some(x) => x,
                        None => continue,
                    };
                    if let (Ok(y), Some(pos)) = (y.parse::<f32>(), Pos::from_line(p)) {
                        // 被将军的局面先跳过（局面不安静，打分不准）
                        if pos.in_check(pos.stm) {
                            continue;
                        }
                        v.push((features(&pos), y));
                    }
                }
                v
            })
        })
        .collect();
    let mut xs = Vec::new();
    for h in hs {
        xs.extend(h.join().unwrap());
    }
    eprintln!("能用的局面 {} 个", xs.len());

    let mut w = [0f64; NF];
    for i in 0..NF {
        w[i] = w0.0[i] as f64;
    }
        // K 固定为 1：让权重自己找到尺度，打分就是「分」（400 分约等于九成胜率）
    let k = 1.0;
    let best_e = error(&xs, &w, k);
    eprintln!("K = {:.2}，开始时误差 {:.6}", k, best_e);

    // 特征的尺度差得很远（个数、期望价值、步数），按每个特征的平均绝对值缩放学习率
    let mut scale = [0f64; NF];
    for (f, _) in &xs {
        for i in 0..NF {
            scale[i] += (f[i] as f64).abs();
        }
    }
    for i in 0..NF {
        scale[i] = (scale[i] / xs.len() as f64).max(1e-3);
    }
    let (mut m, mut v) = ([0f64; NF], [0f64; NF]);
    let (b1, b2, lr) = (0.9, 0.999, 2.0);
    let ln10 = std::f64::consts::LN_10;
    for it in 1..=iters {
        let mut g = [0f64; NF];
        for (f, y) in &xs {
            let s: f64 = (0..NF).map(|i| f[i] as f64 * w[i]).sum();
            let p = sigmoid(k, s);
            // d/dw (y - p)^2 = -2 (y - p) p (1 - p) (K ln10 / 400) f
            let c = -2.0 * (*y as f64 - p) * p * (1.0 - p) * k * ln10 / 400.0;
            for i in 0..NF {
                g[i] += c * f[i] as f64;
            }
        }
        for i in 0..NF {
            g[i] /= xs.len() as f64;
            m[i] = b1 * m[i] + (1.0 - b1) * g[i];
            v[i] = b2 * v[i] + (1.0 - b2) * g[i] * g[i];
            let mh = m[i] / (1.0 - b1.powi(it as i32));
            let vh = v[i] / (1.0 - b2.powi(it as i32));
            w[i] -= lr / scale[i] * mh / (vh.sqrt() + 1e-12);
        }
        if it % 500 == 0 || it == iters {
            eprintln!("第 {} 轮，误差 {:.6}", it, error(&xs, &w, k));
        }
    }
    let mut ws = [0f32; NF];
    for i in 0..NF {
        ws[i] = w[i] as f32;
        eprintln!("{:>8.2} → {:>8.2}  {}", w0.0[i], ws[i], FEATURE_NAMES[i]);
    }
    std::fs::write(&out, Weights(ws).to_text()).unwrap();
    eprintln!("写到 {}", out);
}
