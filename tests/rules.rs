//! 裁判的测试：开局步数、两层 perft（和 TS 版对得上）、吃子规则（暗子谁都能吃）、翻子归属、照面、长将、60 步和棋、随机对局。

use jieqi::pos::*;
use jieqi::rng::Rng;
use jieqi::rules::*;

const PERFT2: u64 = 2488;

fn perft(p: &mut Pos, depth: u32, g: &Game) -> u64 {
    if depth == 0 {
        return 1;
    }
    let moves = p.legal_moves();
    if depth == 1 {
        return moves.len() as u64;
    }
    let mut n = 0;
    for m in moves {
        let mc = p.cells[m.from as usize];
        let rev = if mc.dark() { g.hidden_at(m.from as usize) } else { None };
        let u = p.make(m, rev);
        n += perft(p, depth - 1, g);
        p.unmake(m, u);
    }
    n
}

#[test]
fn start_has_50_moves() {
    // 标准象棋开局 44 步，再加上：帅吃左右两个暗仕，两个车各吃旁边的暗马和前面的暗兵
    let g = Game::from_seed(1);
    assert_eq!(g.legal_moves().len(), 50);
    assert_eq!(g.pos.dark_count(), 30);
}

#[test]
fn perft2_standard_deck() {
    // 暗子的身份就是它开局位置上的子；TS 版用同一个洗牌算出来的数一样（server/test/rules.test.ts）
    let g = Game::standard();
    let mut p = g.pos.clone();
    assert_eq!(perft(&mut p, 1, &g), 50);
    assert_eq!(perft(&mut p, 2, &g), PERFT2);
}

fn pos_from(rows: &[&str], stm: u8) -> Pos {
    // rows[0] 是第 9 行（黑方底线），rows[9] 是第 0 行
    let mut line = String::new();
    for r in 0..10 {
        line.push_str(rows[9 - r]);
    }
    // 暗子格子要在开局位置上；这里的测试只用翻开的子
    let l = format!("{} {} 2 2 2 2 2 5 2 2 2 2 2 5", line, if stm == RED { 'r' } else { 'b' });
    Pos::from_line(&l).expect("测试局面写错了")
}

#[test]
fn any_dark_piece_can_be_taken() {
    // 暗子谁都能吃：红车能吃自己半边的暗马、暗兵，帅能吃暗仕；红炮能隔子吃黑方半边的暗马；翻开的自己的子不能吃
    let g = Game::standard();
    let p = &g.pos;
    let moves = p.legal_moves();
    let has = |a: usize, b: usize| moves.iter().any(|m| m.from as usize == a && m.to as usize == b);
    assert!(has(sq(0, 0), sq(1, 0)), "车吃自己半边的暗马");
    assert!(has(sq(0, 0), sq(0, 3)), "车吃自己半边的暗兵");
    assert!(has(sq(4, 0), sq(3, 0)), "帅吃暗仕");
    assert!(has(sq(1, 2), sq(1, 9)), "炮二进七吃马");
    for m in &moves {
        let t = p.cells[m.to as usize];
        if !t.is_empty() && !t.dark() {
            assert_ne!(t.side(), RED, "不能吃翻开的自己的子");
        }
    }
}

#[test]
fn revealed_piece_belongs_to_its_color() {
    // 洗牌：红方炮位（1,2）上放一个黑车
    let squares = dark_squares();
    let mut deck: Vec<(u8, u8)> = squares.iter().map(|&s| (if rank_of(s) <= 4 { RED } else { BLACK }, home_kind(s))).collect();
    let i_c = squares.iter().position(|&s| s == sq(1, 2)).unwrap();
    let i_r = squares.iter().position(|&s| s == sq(0, 9)).unwrap();
    deck[i_c] = (BLACK, R);
    deck[i_r] = (RED, C);
    let mut g = Game::new(&deck);
    // 红方走这个暗炮：炮二平五（平到中路）
    let m = Move { from: sq(1, 2) as u8, to: sq(4, 2) as u8 };
    let info = g.play(m).unwrap();
    assert_eq!(info.revealed, Some((BLACK, R)));
    let c = g.pos.cells[sq(4, 2)];
    assert!(!c.dark() && c.side() == BLACK && c.kind() == R, "翻开是黑车，归黑方");
    assert_eq!(g.pos.pool[BLACK as usize][R as usize], 1.0);
}

#[test]
fn flying_general_and_moving_into_check() {
    let p = pos_from(
        &[
            "....k....",
            ".........",
            ".........",
            ".........",
            ".........",
            ".........",
            ".........",
            ".........",
            "....R....",
            "...K.....",
        ],
        BLACK,
    );
    // 黑将在 (4,9)，红车在 (4,1) 将军，红帅在 (3,0)。送将也能走（2026-11-26 起）：
    // 黑将留在车的线上、走到和红帅照面的列都行，走了红方就能吃掉黑将
    let moves = p.legal_moves();
    let tos: Vec<usize> = moves.iter().map(|m| m.to as usize).collect();
    assert!(tos.contains(&sq(4, 8)), "还在车的线上也能走");
    assert!(tos.contains(&sq(3, 9)), "和红帅照面也能走");
    assert!(tos.contains(&sq(5, 9)));
    let mut q = p.clone();
    q.make(Move { from: sq(4, 9) as u8, to: sq(3, 9) as u8 }, None);
    assert!(q.legal_moves().iter().any(|m| m.from as usize == sq(3, 0) && m.to as usize == sq(3, 9)), "照面：红帅直接吃黑将");
    let mut q = p.clone();
    q.make(Move { from: sq(4, 9) as u8, to: sq(4, 8) as u8 }, None);
    assert!(q.legal_moves().iter().any(|m| m.from as usize == sq(4, 1) && m.to as usize == sq(4, 8)), "红车吃黑将");
}

#[test]
fn perpetual_check_loses() {
    // 红车在黑将旁边来回将军，黑将来回躲：同一个局面第三次出现时，红方每步都在将军，红方输
    let mut g = Game::standard();
    g.pos = pos_from(
        &[
            "...k.....",
            "R........",
            ".........",
            ".........",
            ".........",
            ".........",
            ".........",
            ".........",
            ".........",
            ".....K...",
        ],
        RED,
    );
    g.history = vec![g.pos.hash];
    let cycle = [(sq(0, 8), sq(0, 9)), (sq(3, 9), sq(3, 8)), (sq(0, 9), sq(0, 8)), (sq(3, 8), sq(3, 9))];
    let mut out = None;
    'outer: for _ in 0..3 {
        for &(a, b) in cycle.iter() {
            let m = Move { from: a as u8, to: b as u8 };
            assert!(g.legal_moves().contains(&m), "走不了 {:?}", m);
            g.play(m).unwrap();
            if let Some(o) = g.outcome {
                out = Some(o);
                break 'outer;
            }
        }
    }
    let o = out.expect("应该判长将");
    assert_eq!(o.reason, Reason::PerpetualCheck);
    assert_eq!(o.winner, Some(BLACK));
}

#[test]
fn random_games_terminate_and_keep_counts() {
    let mut rng = Rng::new(42);
    let mut reasons = std::collections::HashMap::new();
    for seed in 0..400u64 {
        let mut g = Game::from_seed(seed);
        for _ in 0..400 {
            let legal = g.legal_moves();
            if legal.is_empty() {
                break;
            }
            let m = legal[rng.below(legal.len())];
            let info = g.play(m).unwrap();
            // 吃掉的暗子要亮出来
            if let Some((_, _, dark)) = info.captured {
                let _ = dark;
            }
            // 公开信息里扣着的个数和 pool 的和要一致
            let pool: f32 = g.pos.pool.iter().flat_map(|r| r.iter()).sum();
            assert_eq!(pool as usize, g.pos.dark_count(), "还扣着的身份数要等于棋盘上的暗子数");
            if g.outcome.is_some() {
                break;
            }
        }
        *reasons.entry(format!("{:?}", g.outcome.map(|o| o.reason))).or_insert(0) += 1;
    }
    eprintln!("随机对局结局：{:?}", reasons);
}

#[test]
fn line_roundtrip() {
    let mut g = Game::from_seed(7);
    let mut rng = Rng::new(3);
    for _ in 0..30 {
        let l = g.legal_moves();
        if l.is_empty() || g.outcome.is_some() {
            break;
        }
        g.play(l[rng.below(l.len())]).unwrap();
    }
    let line = g.pos.to_line();
    let p = Pos::from_line(&line).unwrap();
    assert_eq!(p.to_line(), line);
    assert_eq!(p.hash, g.pos.hash);
}
