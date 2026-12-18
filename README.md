# 混乱揭棋

红黑全打乱的揭棋红包，跑在 LINUX DO 社区的 [lafish 红包站](https://hb.lafi.sh) 上。大厅里最多 8 张棋桌，和电脑或真人下，赢一局拿一份；没座位的人站在桌边提建议，被采用就有机会开盲盒。

线上的网页是 <https://jieqi.lafi.sh/>，要从红包页里打开：身份和红包信息都由红包站给。

## 怎么下

- 除将、帅外的 30 个棋子红黑混在一起，背面朝上随机摆在开局位置上。
- 暗子在谁那半边就由谁走，第一步按所在位置的棋子走法走，走完翻开。翻开是哪方的棋子，就归哪方。
- 任何暗子双方都能吃，吃的时候翻开；是自己的棋子也照样拿掉。
- 吃掉对方的将（帅）就赢。送将也能走，走了被吃掉就输。
- 开局前公布整局洗牌加盐以后的哈希，下完公开洗牌和盐，谁都能核对中途没有换过棋子。电脑只看得到公开的局面。

赢一局能拿多少在开局前就定好：底价逐次增加，另有连胜、吃车马炮、悬赏的加成。完整的规则和取舍见 hb 仓库的 [docs/jieqi-design.md](https://github.com/LeUKi/hb/blob/main/docs/jieqi-design.md)，后来按试玩改的见 [docs/jieqi-feedback-2026-11-26.md](https://github.com/LeUKi/hb/blob/main/docs/jieqi-feedback-2026-11-26.md)。

## 发红包时填什么

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 有电脑对手 | 开 | 坐下的人可以选马上和电脑下 |
| 只和电脑下 | 关 | 不等真人，坐下就和电脑下 |
| 几张棋桌 | 8 | 1–8 |
| 每人最多赢几次有奖 | 5 | 1–10。第 1 胜拿得最少，越往后越多 |
| 每人最多拿 | 奖池的 1/30 | 底价、加成、盲盒加在一起算 |
| 加成系数 | 1 | 0–3，0 就是没有加成 |
| 电脑难度 | 2 级 | 1 级、2 级、3 级 |
| 每步限时 | 30 秒 | 20、30、60 秒。超时就离开座位，桌边的人可以接着下 |

奖池、截止时间、标题是红包站的通用字段。LDC 红包、🐟额红包和三方积分红包都能用（`meta.points`）。

## 怎么做的

分四块：

- **判定器**（`judge/judge.js`，在红包站上运行）：只管记账和领取。每次获胜、每次盲盒开中，服务签一张凭证（ES256），网页用 `hb.submit` 交给判定器；判定器用写在代码里的公钥验签，把差额记上。
- **服务**（`server/`，Bun、WebSocket、SQLite）：一个红包一个房间，管棋桌、入座、限时、观战、悬赏、盲盒和账。没翻开的棋子不会发给网页。
- **电脑棋手**（`src/`，Rust）：裁判规则和搜索。服务开几个 `jqengine` 进程，一行请求一行回答。
- **网页**（`web/`，three.js）：3D 棋房。作为红包的附带网页打开，用 `hb.identity()` 拿到身份令牌，去服务认人。

## 本地运行

需要 Rust 1.86、[Bun](https://bun.sh) 1.3，走红包流程时还要 Node.js 22，都可以用更新的版本。

```sh
cargo build --release
cd server && bun install
```

网页要在红包页里打开，本机用红包站开发包的模拟器代替红包页。先生成一把签凭证的私钥：

```sh
mkdir -p secrets && bun -e 'const k=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);await Bun.write("secrets/k1.jwk",JSON.stringify(await crypto.subtle.exportKey("jwk",k.privateKey)))'
```

把它的 `x`、`y` 临时换进 `judge/judge.js` 里 `k1` 的公钥，别提交。然后开两个终端：

```sh
bun server/scripts/dev-hb.ts
```

```sh
cd judge && npm install && npm run page -- --port 8770
```

模拟器在 <http://127.0.0.1:8770>。

只想连服务、不开网页的话，用 `cd server && DEV=1 bun run src/server.ts`，再连 `ws://localhost:8790/ws?id=1&name=你`，不用认人。

## 测试

```sh
cargo test --release
cargo run --release --bin dumpgames -- 300 > server/test/games.jsonl
cd server && bun test
cd ../judge && npm install && npm test && npm run check
```

`games.jsonl` 是 Rust 随机下的 300 局，用来逐步对照 TypeScript 版的规则，要先生成。

## 电脑棋手

### 分档

| 档 | 想几层 | 节点上限 | 选步随机 | 每步（单核） | 对下一档 |
|---|---|---|---|---|---|
| 1 级 | 1 | 5 万 | 0–150 分 | 几毫秒 | — |
| 2 级 | 3 | 100 万 | 0–20 分 | 约 0.03 秒 | 对 1 级得 76% |
| 3 级 | 5 | 300 万 | 无 | 平均约 0.3–0.8 秒，最慢约 1.3 秒 | 对 2 级得 64% |

### 命令

```bash
cargo test --release                       # 裁判的测试（开局 44 步、两层 1920 步和标准象棋一致、长将判负……）
cargo run --release --bin arena -- --a 3 --b 2 --games 200          # 两种电脑对下
cargo run --release --bin gen -- --games 4000 --out data/r1.txt     # 自对弈出训练数据
cargo run --release --bin tune -- --data data/r1.txt --out weights.txt  # Texel 调参（按对局结果；试过，不管用）
cargo run --release --bin spsa -- --iters 600 --pairs 32 --lim d2n0 --out wts/spsa.txt   # SPSA：按胜负直接调权重
cargo run --release --bin bench -- --depth 5             # 测速
```

## 部署

```sh
docker build -t jieqi .
```

要准备的文件和启动命令写在 [deploy/compose.yml](deploy/compose.yml) 开头。签名钥匙第一次启动时由服务生成，私钥只在服务器上；判定器从 `<网页>/judge/judge.js` 和 `tests.json` 取，公钥和网页地址都已经换好，在红包站的“新判定器”页面发布，再把编号写进 `JUDGE_ID` 重启。

## 仓库里有什么

| 路径 | 内容 |
| --- | --- |
| `src/pos.rs`、`src/rules.rs` | 公开的局面和走法；裁判（洗牌、翻子、判胜负） |
| `src/eval.rs`、`src/search.rs` | 电脑：打分和搜索。翻子当机会节点，按还扣着的身份取平均 |
| `src/selfplay.rs`、`src/bin/` | 自对弈、调参、对战、测速 |
| `weights.txt` | 训练好的打分权重，编译时嵌进去 |
| `server/src/` | 服务：房间（`room.ts`）、规则的 TypeScript 版（`rules.ts`）、定价（`pricing.ts`）、悬赏和盲盒、认人、凭证、存档 |
| `server/test/`、`server/scripts/` | 测试；本机联调和网页自动操作的脚本 |
| `web/` | 网页。`rules.js`、`bounty.js` 和 `vendor/` 由 `server/scripts/build-web.ts` 生成 |
| `judge/judge.js`、`judge/tests.json`、`judge/simulate.json` | 判定器和它的测试 |
| `judge/` 里其余的文件 | 红包站的开发包 |

## 许可

代码用 MIT 许可（[LICENSE](LICENSE)）。`judge/` 里开发包的文件来自 [LeUKi/hb](https://github.com/LeUKi/hb) 的 `kit/`，也是 MIT。网页用到的 [three.js](https://threejs.org) 和 [Motion](https://motion.dev) 构建时从 npm 取，不在仓库里。
