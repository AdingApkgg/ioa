import { strict as assert } from "node:assert";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

// SPA 默认只预载根路由。按本次构建的清单生成各页面的依赖表，避免浏览器等入口执行完再发现路由。
const dir = "build/client";
const html = await readFile(`${dir}/index.html`, "utf8");
const manifest = html.match(/href="(\/assets\/manifest-[\w-]+\.js)"/)?.[1];
assert(manifest && html.includes("</head>"), "missing router manifest or <head>");
const source = await readFile(dir + manifest, "utf8");
const json = source.match(/^window\.__reactRouterManifest\s*=\s*(\{.*\});?\s*$/s)?.[1];
assert(json, "unexpected router manifest format");
type Route = {
  index?: boolean;
  path?: string;
  module: string;
  clientLoaderModule?: string;
  imports?: string[];
};
const { routes } = JSON.parse(json) as { routes: Record<string, Route> };
const modules: Record<string, string[]> = {};
for (const route of Object.values(routes)) {
  if (!route.index && !route.path) continue;
  const files = new Set([route.module, ...(route.imports ?? [])]);
  if (route.clientLoaderModule) files.add(route.clientLoaderModule);
  for (const file of files) assert(/^\/assets\/[\w.-]+\.js$/.test(file), "invalid preload URL");
  modules[route.index ? "/" : `/${route.path}`] = [...files].filter(
    (file) => !html.includes(`href="${file}"`),
  );
}
assert(modules["/"] && modules["/login"] && modules["/:section"]);
const build = await Bun.build({
  entrypoints: ["./startup.ts"],
  target: "browser",
  format: "iife",
  minify: true,
  define: {
    IOA_MODULES: JSON.stringify(modules),
    IOA_PRODUCTION: String(process.env.VITE_IOA_PRODUCTION === "1"),
  },
});
assert(build.success && build.outputs.length === 1 && build.outputs[0]);
const script = await build.outputs[0].text();
assert(!/<\/script/i.test(script));
// 放在样式表之前，避免首屏请求被阻塞到 CSS 下载完成。
const marker = '<link rel="modulepreload"';
assert(html.includes(marker));
await writeFile(
  `${dir}/index.html`,
  html.replace(marker, () => `<script>${script}</script>${marker}`),
);

// 压缩只用于静态产物，不涉及带 Cookie 的 API 响应。保留原件给不支持压缩的客户端。
for (const file of [
  "index.html",
  ...(await readdir(`${dir}/assets`))
    .filter((file) => /\.(js|css)$/.test(file))
    .map((file) => `assets/${file}`),
]) {
  const path = `${dir}/${file}`;
  const data = await readFile(path);
  if (data.length < 512) continue;
  await writeFile(
    `${path}.br`,
    brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }),
  );
  await writeFile(`${path}.gz`, gzipSync(data, { level: 9 }));
}
