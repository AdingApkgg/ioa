// 在断网命名空间中运行。用真实构建文件和合成会话检查边缘交付，不访问 Cloudflare。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const load = createRequire(import.meta.url);
const { Miniflare, Response, convertV4MiniflareOptions } = load(
  process.env.MINIFLARE_ROOT || "miniflare",
);
const { chromium } = load(process.env.PLAYWRIGHT_ROOT || "playwright");
const dir = resolve(process.argv[2]);
const read = (file) => readFileSync(resolve(dir, file), "utf8");
const config = JSON.parse(read("wrangler.json"));
const origin = "https://ioa.saop.cc";
assert.equal(config.workers_dev, false);
assert.equal(config.preview_urls, false);
assert.deepEqual(config.routes, [
  `${origin}/assets/*`,
  `${origin}/icon.svg`,
  `${origin}/sky.svg`,
  `${origin}/`,
  `${origin}/login`,
]);
const matches = (url) =>
  config.routes.some((r) => (r.endsWith("*") ? url.startsWith(r.slice(0, -1)) : r === url));
for (const path of [
  "/login?state=local",
  "/?code=example",
  "/api/auth/get-session",
  "/api/v1/registration",
  "/login/",
  "/register",
  "/security",
  "/account",
  "/admin",
  "/consent",
]) {
  assert(!matches(origin + path));
}
const rules = {};
let path;
for (const row of read("public/_headers").trimEnd().split("\n")) {
  if (row.startsWith("/")) {
    path = row;
    rules[path] = { set: {} };
  } else {
    const [, key, value] = row.match(/^ {2}([\w-]+): (.+)$/);
    rules[path].set[key.toLowerCase()] = value;
  }
}
const options = {
  host: "127.0.0.1",
  cf: false,
  modules: true,
  script: read(config.main),
  compatibilityDate: config.compatibility_date,
  outboundService: () => new Response("origin", { status: 404 }),
  assets: {
    directory: resolve(dir, config.assets.directory),
    routerConfig: { has_user_worker: true },
    assetConfig: {
      html_handling: config.assets.html_handling,
      not_found_handling: config.assets.not_found_handling,
      headers: { version: 2, rules },
    },
  },
};
const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);

let browser;
try {
  for (const [route, file] of [
    ["/login", "login.html"],
    ["/", "index.html"],
    ["/icon.svg", "icon.svg"],
    ["/sky.svg", "sky.svg"],
    ...readdirSync(resolve(dir, "public/assets")).map((f) => [`/assets/${f}`, `assets/${f}`]),
  ]) {
    const result = await mf.dispatchFetch(origin + route, {
      headers: { cookie: "session=fixture", authorization: "Bearer fixture" },
    });
    assert.equal(result.status, 200, route);
    assert.equal(result.headers.get("set-cookie"), null);
    assert.equal(await result.text(), read(`public/${file}`));
    for (const [key, value] of Object.entries(rules["/*"].set)) {
      assert.equal(result.headers.get(key), value, `${route} ${key}`);
    }
    if (file.endsWith(".html")) {
      assert.match(result.headers.get("cache-control"), /no-store/);
      const head = await mf.dispatchFetch(origin + route, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
    } else if (file.startsWith("assets/")) {
      assert.match(result.headers.get("cache-control"), /immutable/);
    }
  }
  const missing = await mf.dispatchFetch(`${origin}/assets/next-release.js`);
  assert.equal(await missing.text(), "origin");
  const post = await mf.dispatchFetch(`${origin}/login`, { method: "POST" });
  // 只有 GET / HEAD 可读取表单。静态资源服务直接拒绝 POST。
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("set-cookie"), null);
  console.log("PASS static documents, headers, files, route scope and fallback");

  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    args: ["--no-proxy-server"],
  });
  const paints = [];
  for (const entry of ["/login", "/login", "/login", "/"]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 860 }, hasTouch: true });
    page.setDefaultTimeout(7000);
    const errors = [];
    const calls = [];
    page.on("pageerror", (e) => errors.push(e.name));
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === "GET" && matches(req.url())) {
        const response = await mf.dispatchFetch(req.url());
        const headers = Object.fromEntries(response.headers);
        for (const h of ["content-length", "content-encoding", "transfer-encoding"])
          delete headers[h];
        return route.fulfill({
          status: response.status,
          headers,
          body: Buffer.from(await response.arrayBuffer()),
        });
      }
      if (url.origin === origin && req.method() === "GET") {
        calls.push(url.pathname);
        if (url.pathname === "/api/auth/get-session") {
          return route.fulfill({
            contentType: "application/json",
            headers: { "X-iOA-Login": "google github discord telegram challenge" },
            body: "null",
          });
        }
        if (url.pathname === "/api/v1/registration") {
          return route.fulfill({
            json: {
              google: true,
              github: true,
              telegram: true,
              discord: true,
              mode: "invite",
              open: false,
              invitations: true,
              siteKey: "local",
            },
          });
        }
      }
      if (url.origin === "https://challenges.cloudflare.com") {
        return route.fulfill({
          contentType: "text/javascript",
          body: 'window.turnstile={render(_,o){window.pass=()=>o.callback("fixture");return "id"},remove(){}}',
        });
      }
      errors.push(url.pathname);
      return route.abort();
    });
    await page.goto(origin + entry);
    if (entry === "/login") {
      await page.waitForFunction(
        () => performance.getEntriesByName("first-contentful-paint").length > 0,
      );
      paints.push(
        await page.evaluate(() => {
          const [nav] = performance.getEntriesByType("navigation");
          const [paint] = performance.getEntriesByName("first-contentful-paint");
          return { ttfb: Math.round(nav.responseStart), fcp: Math.round(paint.startTime) };
        }),
      );
    }
    if (entry === "/") await page.locator('a[href="/login"]').first().tap();
    await page.waitForFunction(() => window.pass !== undefined);
    assert.equal(await page.locator("button[data-provider]:disabled svg").count(), 4);
    await page.evaluate(() => window.pass());
    await page.waitForFunction(
      () => document.querySelectorAll("button[data-provider]:enabled").length === 4,
    );
    assert.equal(calls.filter((x) => x === "/api/v1/registration").length, 1);
    assert.equal(calls.filter((x) => x === "/api/auth/get-session").length, entry === "/" ? 2 : 1);
    assert.deepEqual(errors, []);
    console.log("PASS isolated Chromium", entry, "4 icons and real-time checks, no submission");
    await page.context().close();
  }
  console.log("Isolated browser measurements without WAN or TLS (ms)", JSON.stringify(paints));
} finally {
  await browser?.close();
  await mf.dispose();
}
