# 全乱揭棋服务：电脑棋手（Rust，jqengine）+ 游戏服务（Bun）+ 网页（web/）。
# 构建：docker build -t jieqi .   运行：见 deploy/compose.yml
# 服务器是 ARM（arm64），在 Apple 芯片的 Mac 上构建出来就是 arm64。

# 1. 电脑棋手
FROM rust:1.86-slim-bookworm AS engine
WORKDIR /src
COPY Cargo.toml Cargo.lock weights.txt ./
COPY src ./src
RUN cargo build --release --bin jqengine

# 2. 网页：规则、悬赏模板打包成 rules.js、bounty.js，three.js 和 Motion 拷进 vendor/（要 node_modules，只在这一步用）
FROM oven/bun:1.3.13-debian@sha256:e95356cb8e1de62ad69ab3bd3584ba947013d27650a226804d2fc0af4e17dac2 AS web
WORKDIR /app/server
COPY server/package.json server/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY server/src ./src
COPY server/scripts/build-web.ts ./scripts/build-web.ts
COPY web ../web
RUN bun run scripts/build-web.ts

# 3. 运行：不带 node_modules，基础层和 Docker Hub 上的 oven/bun 一样
FROM oven/bun:1.3.13-debian@sha256:e95356cb8e1de62ad69ab3bd3584ba947013d27650a226804d2fc0af4e17dac2
WORKDIR /app/server
COPY --from=engine /src/target/release/jqengine /app/target/release/jqengine
COPY server/package.json ./
COPY server/src ./src
COPY --from=web /app/web /app/web
# 判定器原文件：服务启动时换上这台服务器的公钥和网页地址，写到网页的 judge/ 下
COPY judge/judge.js judge/tests.json /app/judge/
ENV JQENGINE=/app/target/release/jqengine \
    PORT=8790 \
    DB=/data/jieqi.sqlite \
    WEB=/app/web \
    JUDGE_SRC=/app/judge \
    KEY_FILE=/secrets/jieqi.jwk
VOLUME /data
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=3s CMD bun -e "fetch('http://127.0.0.1:8790/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "run", "src/server.ts"]
