# 混乱揭棋：裁判和电脑棋手

红包站「混乱揭棋」的规则和电脑，设计稿在 hb 仓库的 `docs/jieqi-design.md`（第 0 节规则，第 1 节玩法）。

- `src/pos.rs`：公开的局面和走法。裁判和电脑共用一套；电脑只拿得到这个，所以不会偷看暗子。
- `src/rules.rs`：裁判。握着洗牌，走子、翻子，判胜负（吃将、无子可走、长将判负、重复判和、60 回合不吃子判和）。
- `src/eval.rs`、`src/search.rs`：电脑。翻子当机会节点，按还扣着的身份取平均。分 3 档（`Limits::tier`）。
- `src/selfplay.rs`：自对弈。
- `weights.txt`：训练好的打分权重（SPSA 按对局胜负调的），编译时嵌进去。手写的初值在 `Weights::handwritten()`。

## 电脑分档（2026-11-25）

| 档 | 想几层 | 节点上限 | 选步随机 | 每步（单核） | 对下一档 |
|---|---|---|---|---|---|
| 1 级 | 1 | 5 万 | 0–150 分 | 几毫秒 | — |
| 2 级 | 3 | 100 万 | 0–20 分 | 约 0.03 秒 | 对 1 级得 76% |
| 3 级 | 5 | 300 万 | 无 | 平均约 0.3–0.8 秒，最慢约 1.3 秒 | 对 2 级得 64% |

## 命令

```bash
cargo test --release                       # 裁判的测试（开局 44 步、两层 1920 步和标准象棋一致、长将判负……）
cargo run --release --bin arena -- --a 3 --b 2 --games 200          # 两种电脑对下
cargo run --release --bin gen -- --games 4000 --out data/r1.txt     # 自对弈出训练数据
cargo run --release --bin tune -- --data data/r1.txt --out weights.txt  # Texel 调参（按对局结果；试过，不管用）
cargo run --release --bin spsa -- --iters 600 --pairs 32 --lim d2n0 --out wts/spsa.txt   # SPSA：按胜负直接调权重
cargo run --release --bin bench -- --depth 5             # 测速
```

## 游戏服务（server/，Bun + TypeScript）

- `src/rules.ts`：规则的 TypeScript 版，和 Rust 版一模一样（`test/rules.test.ts` 拿 Rust 随机下的 300 局、四万多步逐步对照）。
- `src/engine.ts`：电脑进程池，开几个 `jqengine`，一行请求一行回答。
- `src/pricing.ts`：每次赢拿多少（底价 + 加成，截到个人上限）、开局预留。
- `src/room.ts`：一个红包一个房间：棋桌、入座、和电脑下（先找真人时等 20 秒）、人和人下、棋钟、超时代走和移出座位、离座、观战、胜负和记账、开局公布洗牌承诺。
- `src/server.ts`：HTTP + WebSocket。现在只开了本机试玩（`DEV=1`，网址里带 `?id=&name=`）。

```bash
cargo build --release                                   # 先编出 jqengine
cargo run --release --bin dumpgames -- 300 > server/test/games.jsonl   # 规则对照用的数据
cd server && bun test                                   # 规则对照、定价、端到端
DEV=1 bun run src/server.ts                             # 本机起服务，ws://localhost:8790/ws?id=1&name=你
```

