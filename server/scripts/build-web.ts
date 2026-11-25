// 网页用的规则：把服务的 rules.ts 打包成 web/rules.js（网页算能走的格子、按局面串摆子，和服务用同一份）；
// 再把 three.js 和 Motion 拷进 web/vendor/。
// 服务启动时会自己跑一遍；改了 rules.ts 想马上看网页，就手动跑：bun run scripts/build-web.ts
export async function buildWeb() {
  const out = await Bun.build({
    entrypoints: [new URL("../src/rules.ts", import.meta.url).pathname],
    outdir: new URL("../../web", import.meta.url).pathname,
    target: "browser",
    format: "esm",
    naming: "rules.js",
  });
  if (!out.success) throw new Error(out.logs.map(String).join("\n"));
  const defs = await Bun.build({
    entrypoints: [new URL("../src/bounty-defs.ts", import.meta.url).pathname],
    outdir: new URL("../../web", import.meta.url).pathname,
    target: "browser",
    format: "esm",
    naming: "bounty.js",
  });
  if (!defs.success) throw new Error(defs.logs.map(String).join("\n"));
  // three.js 和 Motion 自己托管（不靠外面的 CDN，国内也打得开），版本跟着 package.json
  const web = new URL("../../web/vendor/", import.meta.url).pathname;
  const mod = (p: string) => new URL(`../node_modules/${p}`, import.meta.url).pathname;
  await Bun.write(web + "three.min.js", Bun.file(mod("three/build/three.min.js")));
  await Bun.write(web + "motion.js", Bun.file(mod("motion/dist/motion.js")));
}
if (import.meta.main) {
  await buildWeb();
  console.log("web/rules.js 已生成");
}
