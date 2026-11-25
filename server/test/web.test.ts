// 网页文件：SDK 只和加载它的那个站说话，Stage 的服务把网页里 hb.lafi.sh 的 SDK 换成 Stage 的
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server";

const web = mkdtempSync(join(tmpdir(), "jq-web-"));
writeFileSync(join(web, "index.html"), '<script src="https://hb.lafi.sh/sdk/v1.js"></script>\n');
writeFileSync(join(web, "app.js"), 'const sdk = "https://hb.lafi.sh/sdk/v1.js";\n');
const servers: ReturnType<typeof startServer>[] = [];
afterAll(() => {
  for (const s of servers) s.stop();
});

function serve(site: string) {
  const port = 20790 + Math.floor(Math.random() * 1000);
  servers.push(startServer({ port, engines: 1, site, web, dev: false, log: () => {} }));
  return `http://localhost:${port}`;
}

test("Stage：网页里的 SDK 换成 Stage 的，别的文件不动", async () => {
  const base = serve("https://staging.hb.lafi.sh");
  expect(await (await fetch(`${base}/`)).text()).toContain('src="https://staging.hb.lafi.sh/sdk/v1.js"');
  expect(await (await fetch(`${base}/app.js`)).text()).toContain("https://hb.lafi.sh/sdk/v1.js");
});

test("正式：原样", async () => {
  const base = serve("https://hb.lafi.sh");
  expect(await (await fetch(`${base}/index.html`)).text()).toContain('src="https://hb.lafi.sh/sdk/v1.js"');
});
