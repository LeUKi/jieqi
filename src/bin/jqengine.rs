//! 电脑棋手进程：游戏服务开几个，用标准输入输出一行一行地问。只拿得到公开局面。
//!
//! 请求（一行，字段用 | 分开）：
//!   go|<编号>|<档 1-3>|<公开局面>|<上一次吃子以后出现过的局面，用 ; 分开>|<不走的步，from-to 用 , 分开>
//!   ping
//!   quit
//! 回答（一行）：
//!   best|<编号>|<from>|<to>|<分数>|<节点数>|<毫秒>
//!   none|<编号>           （没有能走的）
//!   err|<编号>|<原因>
//!   pong
//! from、to 是 0–89 的格子编号（行 × 9 + 列，红方第 0 行）。

use jieqi::eval::Weights;
use jieqi::pos::{Move, Pos};
use jieqi::search::{Limits, Searcher};
use std::io::{BufRead, Write};
use std::time::Instant;

fn main() {
    let w = std::env::args().nth(1).and_then(|p| Weights::load(&p)).unwrap_or_default();
    let mut s = Searcher::new(w, std::process::id() as u64 ^ 0x5eed);
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let line = line.trim();
        if line == "quit" {
            break;
        }
        if line == "ping" {
            let _ = writeln!(out, "pong");
            let _ = out.flush();
            continue;
        }
        let f: Vec<&str> = line.split('|').collect();
        if f.len() < 4 || f[0] != "go" {
            let _ = writeln!(out, "err|?|看不懂的请求");
            let _ = out.flush();
            continue;
        }
        let id = f[1];
        let tier: u8 = f[2].parse().unwrap_or(3);
        let pos = match Pos::from_line(f[3]) {
            Some(p) => p,
            None => {
                let _ = writeln!(out, "err|{}|局面写错了", id);
                let _ = out.flush();
                continue;
            }
        };
        let hist: Vec<u64> = f.get(4).map(|h| h.split(';').filter(|x| !x.is_empty()).filter_map(Pos::from_line).map(|p| p.hash).collect()).unwrap_or_default();
        let avoid: Vec<Move> = f
            .get(5)
            .map(|a| {
                a.split(',')
                    .filter_map(|x| {
                        let (p, q) = x.split_once('-')?;
                        Some(Move { from: p.parse().ok()?, to: q.parse().ok()? })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let t0 = Instant::now();
        match s.choose(&pos, Limits::tier(tier), &hist, &avoid) {
            Some((m, sc)) => {
                let _ = writeln!(out, "best|{}|{}|{}|{}|{}|{}", id, m.from, m.to, sc, s.nodes, t0.elapsed().as_millis());
            }
            None => {
                let _ = writeln!(out, "none|{}", id);
            }
        }
        let _ = out.flush();
    }
}
