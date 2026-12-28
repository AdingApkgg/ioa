import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { chromium, type Page } from "playwright";

// 只读生产构建。所有请求都由隔离夹具处理，不使用真实用户、站点或验证服务。
const origin = "https://ioa.test";
const options = "/api/v1/login-options";
const session = "/api/auth/get-session";
const start = "/api/v1/social/start";
const providers = ["google", "github", "discord", "telegram"];
const login = (await readFile("dist/login.html", "utf8")).replace(
  "<head>",
  `<head><meta name="ioa-login" content="${providers.join(" ")} challenge">`,
);
assert(login.includes('name="ioa-login"'));
assert(gzipSync(login).byteLength <= 12 * 1024);
const settings = {
  siteKey: "fixture",
  mailAvailable: true,
  ...Object.fromEntries(providers.map((name) => [name, true])),
};
const widget = (quiet: boolean) => `window.turnstile = {
  quiet: ${quiet},
  render(el, options) {
    if (this.quiet) {
      this.quiet = false;
      return "0";
    }
    const wrapper = document.createElement('div');
    const frame = document.createElement('span');
    frame.style.cssText = 'display:inline-block;height:65px;min-width:300px';
    wrapper.attachShadow({mode:'closed'}).append(frame);
    el.append(wrapper);
    const id = setTimeout(() => options.callback('fixture'), 80);
    return String(id);
  },
  remove(id) { clearTimeout(Number(id)); }
}`;
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  headless: true,
  args: [
    "--no-proxy-server",
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND",
  ],
});

// 用请求闸门逐段核对可见状态，不靠睡眠猜测脚本、验证或网络谁先到。
function pause() {
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return { wait, resume };
}
async function layout(page: Page) {
  const { calls, errors } = await intercept(page, "gateway");
  const entry = pause();
  const challenge = pause();
  const current = pause();
  const reply = pause();
  for (const [pattern, gate] of [
    ["**/assets/entry.client-*.js", entry],
    ["https://challenges.cloudflare.com/turnstile/v0/api.js*", challenge],
    [origin + session, current],
    [origin + start, reply],
  ] as const) {
    await page.route(pattern, async (route) => {
      await gate.wait;
      await route.fallback();
    });
  }
  const controls = page.locator("#email, #password, [type=submit], [data-provider], .passkey");
  const positions = () =>
    controls.evaluateAll((list) =>
      list.map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        if (
          width < 44 ||
          height < 44 ||
          x < 0 ||
          x + width > innerWidth ||
          y < 0 ||
          y + height > innerHeight
        )
          throw new Error("login control outside viewport");
        return [x, y, width, height];
      }),
    );
  try {
    await page.goto(`${origin}/login`, { waitUntil: "commit" });
    const loading = page.getByText("正在加载安全验证…");
    await loading.waitFor();
    await page.locator(".passkey").waitFor();
    const initial = await positions();
    assert.equal(initial.length, 8);
    assert.equal(await page.locator("[data-provider]:enabled").count(), 0);
    await page.locator("#email").fill("draft@example.test");
    entry.resume();
    await page.locator("input[name=challenge]").waitFor({ state: "attached" });
    assert(await loading.isVisible());
    assert.deepEqual(await positions(), initial);
    // 即使提示比验证框晚一帧隐藏，控件也不能被推走或挡住。
    const slot = page.locator("[data-ioa-slot]");
    const overlap = await slot.evaluate((el) => {
      const host = el.querySelector<HTMLElement>(".check-host");
      const hint = el.querySelector<HTMLElement>(".check-loading");
      if (!host || !hint) throw new Error("missing challenge host or hint");
      const box = document.createElement("div");
      box.style.height = "65px";
      host.append(box);
      hint.style.display = "flex";
      const { x, y } = box.getBoundingClientRect();
      const height = el.getBoundingClientRect().height;
      const reachable = document.elementFromPoint(x + 10, y + 10) === box;
      box.style.height = "100px";
      const expanded = el.getBoundingClientRect().height;
      box.remove();
      hint.style.removeProperty("display");
      return { height, reachable, expanded };
    });
    assert.deepEqual(overlap, { height: 65, reachable: true, expanded: 100 });
    assert.deepEqual(await positions(), initial);
    challenge.resume();
    await page.getByText("正在确认登录状态…").waitFor();
    assert(await loading.isHidden());
    assert.equal(await page.locator("[data-provider]:enabled").count(), 0);
    // 行内组件的基线不能在 65px 的验证区下方另留一行间隙。
    assert.equal(await slot.evaluate((el) => el.clientHeight), 65, "inline widget height");
    assert.deepEqual(await positions(), initial);
    current.resume();
    await page.locator('[data-provider="github"]:enabled').waitFor();
    const github = page.getByRole("button", { name: "使用 GitHub 登录" });
    await github.press("Enter");
    await page.getByRole("status").filter({ hasText: "正在前往 GitHub" }).waitFor();
    assert.deepEqual(await positions(), initial);
    assert.equal(await page.locator('button[aria-busy="true"]').count(), 1);
    assert.equal(await github.getAttribute("aria-busy"), "true");
    assert.equal(await page.locator("[type=submit]").innerText(), "登录并继续");
    assert.equal(await page.locator("[data-provider]:enabled").count(), 0);
    assert.equal(
      await github.evaluate((el) => getComputedStyle(el, "::before").animationName),
      "none",
    );
    assert.equal(await page.locator("#email").inputValue(), "draft@example.test");
    reply.resume();
    await page.locator("p[role=alert]:focus").waitFor();
    await page.locator('[data-provider="github"]:enabled').waitFor();
    assert.equal(await page.locator("#email").inputValue(), "draft@example.test");
    assert.deepEqual(calls.slice(0, 2).sort(), [options, session].sort());
    assert.deepEqual(calls.slice(2), [start]);
    assert.deepEqual(errors, []);
    console.log("PASS stable sign-in controls and keyboard feedback", page.viewportSize());
  } finally {
    for (const gate of [entry, challenge, current, reply]) gate.resume();
  }
}

type Mode = "cold" | "stalled" | "script" | "quiet" | "partial" | "gateway";
async function intercept(page: Page, mode: Mode) {
  const calls: string[] = [];
  const errors: string[] = [];
  page.setDefaultTimeout(mode === "quiet" || mode === "partial" ? 18000 : 12000);
  page.on("pageerror", (error) => errors.push(error.message));
  let scriptFailed = mode === "script";
  await page.route("**/*", async (route) => {
    const req = route.request();
    const { origin: host, pathname: path } = new URL(req.url());
    if (host === "https://challenges.cloudflare.com" && path === "/turnstile/v0/api.js") {
      if (scriptFailed) return route.abort();
      return route.fulfill({
        contentType: "application/javascript",
        body: widget(mode === "quiet"),
      });
    }
    if (host === origin) {
      if (path === "/login") {
        await delay(190);
        return route.fulfill({ contentType: "text/html;charset=utf-8", body: login });
      }
      if (/^\/assets\/[\w.-]+\.(js|css)$/.test(path) || ["/sky.svg", "/icon.svg"].includes(path)) {
        await delay(75);
        return route.fulfill({ path: `apps/web/build/client${path}` });
      }
      if (path === options || path === session) {
        const first = !calls.includes(path);
        calls.push(path);
        if (mode === "stalled" && first) {
          // 维持挂起，等待实际的请求时限触发。
          return;
        }
        await delay(170);
        return route.fulfill({ json: path === options ? settings : null });
      }
      if (req.method() === "POST" && path === start) {
        calls.push(path);
        assert.deepEqual(req.postDataJSON(), { provider: "github", challenge: "fixture" });
        if (mode === "gateway")
          return route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Gateway</h1>" });
        return route.fulfill({ status: 409, json: { error: "already_signed_in" } });
      }
    }
    errors.push(path);
    return route.abort();
  });
  return {
    calls,
    errors,
    recoverScript() {
      scriptFailed = false;
    },
  };
}
async function fixture(page: Page, mode: Mode) {
  const { calls, errors, recoverScript } = await intercept(page, mode);
  if (mode === "partial") {
    // 头已返回，读取响应体时触发期限。浏览器可能只给出 AbortError。
    await page.addInitScript((endpoint) => {
      const send = window.fetch.bind(window);
      const partial = async (...args: Parameters<typeof window.fetch>) => {
        const [url, init] = args;
        const res = await send(url, init);
        if (new URL(res.url).pathname !== endpoint) return res;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("{"));
              init?.signal?.addEventListener(
                "abort",
                () => controller.error(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            },
          }),
        );
      };
      Object.assign(window, { fetch: partial });
    }, start);
  }
  await page.addInitScript(() => {
    const seen = new Set<string>();
    function mark(name: string) {
      if (seen.has(name)) return;
      seen.add(name);
      performance.mark(name);
    }
    new MutationObserver(() => {
      const buttons = document.querySelectorAll("button[data-provider]");
      if (buttons.length !== 4) return;
      if (
        !seen.has("icons") &&
        [...buttons].every((b) => b.querySelector("svg")?.getBoundingClientRect().width)
      )
        mark("icons");
      if ([...buttons].every((b) => b.matches(":enabled"))) mark("enabled");
    }).observe(document, { attributes: true, childList: true, subtree: true });
    document.addEventListener(
      "click",
      (e) => {
        if (e.target instanceof Element && e.target.closest("[data-provider]")) mark("click");
      },
      true,
    );
  });
  await page.goto(`${origin}/login`, { waitUntil: "domcontentloaded" });
  const github = page.locator('button[data-provider="github"]');
  if (mode === "stalled") {
    await page.locator("#email").fill("draft@example.test");
    await page.getByText("无法加载登录配置和会话。", { exact: false }).first().waitFor();
    assert.equal(await page.locator("[data-provider]:enabled").count(), 0);
    assert.equal(calls.length, 2);
    const retry = page.getByRole("button", { name: "重新加载" });
    await retry.click();
    assert.equal(await page.locator("#email").inputValue(), "draft@example.test");
  } else if (mode === "script" || mode === "quiet") {
    const retry = page.getByRole("button", { name: "重试验证" });
    await retry.waitFor();
    if (mode === "quiet")
      await page.getByRole("status").filter({ hasText: "仍在等待验证" }).waitFor();
    assert(await github.isDisabled());
    recoverScript();
    await retry.click();
  }
  await page.waitForFunction(
    () =>
      performance.getEntriesByName("enabled").length &&
      performance.getEntriesByName("first-contentful-paint").length,
  );
  const count = mode === "stalled" ? 2 : 1;
  assert.deepEqual(calls.sort(), Array(count).fill([options, session]).flat().sort());
  assert.equal(await page.locator("[data-provider]:enabled").count(), 4);
  const interrupted = mode === "partial" || mode === "gateway";
  if (interrupted) await page.locator("#email").fill("draft@example.test");
  await github.click();
  if (interrupted) {
    const notice = page.locator("p[role=alert]");
    await notice.waitFor();
    assert.equal(
      await notice.textContent(),
      mode === "partial" ? "登录请求超时，请重新验证后再试。" : "暂时无法登录，请稍后重试。",
    );
    assert.equal(await page.locator("#email").inputValue(), "draft@example.test");
    await page.locator('button[data-provider="github"]:enabled').waitFor();
  } else await page.getByRole("link", { name: "绑定或管理外部账号" }).waitFor();
  // 仅用于回收本页的预取请求，并检查是否有迟到的重复提交。耗时只读前面记录的时点。
  await page.waitForLoadState("networkidle");
  assert.equal(calls.length, count * 2 + 1);
  assert.equal(calls.at(-1), start);
  assert.deepEqual(errors, []);
  return page.evaluate(() => {
    function time(key: string) {
      const value = performance.getEntriesByName(key)[0];
      if (!value) throw new Error(`missing ${key}`);
      return Math.round(value.startTime);
    }
    return {
      fcp: time("first-contentful-paint"),
      icons: time("icons"),
      enabled: time("enabled"),
      clickToStart: time(`${location.origin}/api/v1/social/start`) - time("click"),
    };
  });
}

async function checkAccount() {
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  try {
    const requests: string[] = [];
    const errors: string[] = [];
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const req = route.request();
      const { origin: host, pathname: path } = new URL(req.url());
      requests.push(path);
      if (host === origin && req.method() === "GET") {
        if (path === "/account") return route.fulfill({ path: "apps/web/build/client/index.html" });
        if (path === "/api/v1/workspace/account")
          return route.fulfill({
            json: {
              data: { me: { email: "reader@example.test", name: "读者" }, devices: [], grants: [] },
            },
          });
        if (/^\/(assets|avatars)\/[\w.-]+\.(js|css|svg)$/.test(path) || path === "/icon.svg")
          return route.fulfill({ path: `apps/web/build/client${path}` });
      }
      errors.push(path);
      return route.abort();
    });
    await page.goto(`${origin}/account`);
    await page.getByText("reader@example.test", { exact: false }).waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector(".workspace .sheet");
      return el && parseFloat(getComputedStyle(el).paddingLeft) > 0;
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((path) => path.startsWith("/api/")),
      ["/api/v1/workspace/account"],
    );
    assert(
      !requests.some((path) => /^\/assets\/(security|admin|developer|applications)-/.test(path)),
    );
    assert(requests.some((path) => /^\/assets\/account-/.test(path)));
    console.log("PASS account route loads only its own workspace data and modules");
  } finally {
    await page.context().close();
  }
}
try {
  await checkAccount();
  for (const viewport of [
    { width: 320, height: 640 },
    { width: 1280, height: 800 },
  ]) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce", locale: "zh-CN" });
    try {
      await layout(page);
    } finally {
      await page.context().close();
    }
  }
  const samples: Awaited<ReturnType<typeof fixture>>[] = [];
  for (const mode of [
    "cold",
    "cold",
    "cold",
    "cold",
    "cold",
    "stalled",
    "script",
    "quiet",
    "partial",
    "gateway",
  ] as const) {
    const page = await browser.newPage({ viewport: { width: 390, height: 860 }, locale: "zh-CN" });
    try {
      const row = await fixture(page, mode);
      console.log(mode, JSON.stringify(row));
      if (mode === "cold") samples.push(row);
    } finally {
      await page.context().close();
    }
  }
  const budgets = { fcp: 500, icons: 500, enabled: 900, clickToStart: 100 };
  for (const key of Object.keys(budgets) as (keyof typeof budgets)[]) {
    const sorted = samples.map((s) => s[key]).sort((a, b) => a - b);
    const p75 = sorted[Math.ceil(0.75 * sorted.length) - 1];
    console.log(key, "P75", p75, "ms");
    assert(p75 !== undefined && p75 <= budgets[key], `${key} exceeds ${budgets[key]} ms`);
  }
  console.log("PASS isolated login budget, deadlines, retry and single POST");
} finally {
  await browser.close();
}
