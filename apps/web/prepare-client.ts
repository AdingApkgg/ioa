import { strict as assert } from "node:assert";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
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
  css?: string[];
};
const { routes } = JSON.parse(json) as { routes: Record<string, Route> };
const modules: Record<string, string[]> = {};
for (const route of Object.values(routes)) {
  if (!route.index && !route.path) continue;
  const files = new Set([route.module, ...(route.imports ?? [])]);
  if (route.clientLoaderModule) files.add(route.clientLoaderModule);
  for (const file of files) assert(/^\/assets\/[\w.-]+\.js$/.test(file), "invalid preload URL");
  for (const file of route.css ?? []) {
    assert(/^\/assets\/[\w.-]+\.css$/.test(file), "invalid stylesheet URL");
    files.add(file);
  }
  modules[route.index ? "/" : `/${route.path}`] = [...files].filter(
    (file) => !html.includes(`href="${file}"`),
  );
}
for (const path of ["/", "/login", "/account", "/security", "/developer", "/admin"])
  assert(modules[path]?.length, `missing modules for ${path}`);
for (const route of Object.values(routes)) {
  if (!route.path || !["security", "developer", "admin"].includes(route.path)) continue;
  for (const path of ["/account", "/login"]) {
    assert(
      !modules[path]?.includes(route.module) && !html.includes(`href="${route.module}"`),
      `${path} preloads ${route.path}`,
    );
  }
}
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

// 直达登录页的 HTML 由 API 启动时裁剪，只公开当前已配置的登录方式。
// 登录框在首个文档内可用，不能用未验证的表单发起原生提交。
const loginPath = `${dir}/login/index.html`;
const login = await readFile(loginPath, "utf8");
const sheet = login.match(/<link rel="stylesheet" href="(\/assets\/[\w-]+\.css)"\s*\/?>/);
assert(sheet?.[1] && login.includes(marker) && login.includes('data-provider="google"'));
const css = await readFile(dir + sheet[1], "utf8");
assert(!/<\/style/i.test(css) && Buffer.byteLength(css) < 65536);
assert(!css.includes(".workspace"), "workspace styles must load with their routes");
assert(!css.includes(".app-mark"), "app identity styles must load with their routes");
const template = login
  .replace(marker, () => `<script>${script}</script>${marker}`)
  // 保留路由生成的 link 供 React 水合匹配。屏幕直接使用内联样式，外链不阻塞首次绘制。
  .replace(
    sheet[0],
    () =>
      `<style data-ioa-login>${css}</style>${sheet[0].replace("<link ", '<link media="print" ')}`,
  );
// 用包含全部入口的模板控制首屏传输量，避免工作区依赖重新进入登录页。
if (process.env.VITE_IOA_PRODUCTION === "1") {
  const bytes = gzipSync(template).length;
  assert(bytes <= 12 * 1024, `login template exceeds 12 KiB gzip budget (${bytes} bytes)`);
}
await mkdir("../../dist", { recursive: true });
await rename(loginPath, "../../dist/login.html");
await writeFile("../../dist/login.html", template);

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
