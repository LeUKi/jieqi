// 网页文件：SDK 只和加载它的那个站说话，Stage 的服务把网页里 hb.lafi.sh 的 SDK 换成 Stage 的
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server";

const web = mkdtempSync(join(tmpdir(), "jq-web-"));
writeFileSync(join(web, "index.html"), '<script src="https://hb.lafi.sh/sdk/v1.js"></script>\n<script src="vendor/lib.js"></script>\n<script type="module" src="app.js"></script>\n');
mkdirSync(join(web, "vendor"));
writeFileSync(join(web, "vendor", "lib.js"), "window.lib = 1;\n");
writeFileSync(join(web, "rules.js"), "export const x = 1;\n");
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

test("脚本带版本：改了文件版本就变，带当前版本的长缓存", async () => {
  const base = serve("https://hb.lafi.sh");
  const html = await (await fetch(`${base}/`)).text();
  const ver = html.match(/app\.js\?v=(\w+)/)?.[1];
  expect(ver).toBeTruthy();
  expect(html).toContain(`src="vendor/lib.js?v=${ver}"`);
  expect(html).toContain('src="https://hb.lafi.sh/sdk/v1.js"');
  const map = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)![1]);
  expect(map.imports["./rules.js"]).toBe(`./rules.js?v=${ver}`);
  expect(html.indexOf("importmap")).toBeLessThan(html.indexOf('type="module"'));
  expect((await fetch(`${base}/app.js?v=${ver}`)).headers.get("cache-control")).toContain("immutable");
  expect((await fetch(`${base}/app.js`)).headers.get("cache-control")).toBe("no-cache");
  await Bun.sleep(20);
  writeFileSync(join(web, "rules.js"), "export const x = 2;\n");
  const ver2 = (await (await fetch(`${base}/`)).text()).match(/app\.js\?v=(\w+)/)?.[1];
  expect(ver2).not.toBe(ver);
  expect((await fetch(`${base}/app.js?v=${ver}`)).headers.get("cache-control")).toBe("no-cache");
});
