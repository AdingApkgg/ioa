import { strict as assert } from "node:assert";
import type { Browser, Page } from "playwright";
import { origin } from "../packages/config";

// 登录页和登录配置模块可能都有 login- 前缀，按路由清单识别入口。
async function loginHint(page: Page) {
  const url = await page.evaluate(() => {
    const router = window as Window & {
      __reactRouterManifest?: { routes: { login: { module: string } } };
    };
    return router.__reactRouterManifest?.routes.login.module ?? "";
  });
  assert.match(url, /^\/assets\/[\w.-]+\.js$/);
  return page.locator(`link[rel="modulepreload"][href="${url}"]`);
}

// 暂停首页的会话响应，确保登录脚本能先到，又不提前读取登录配置或用户资料。
async function checkHomeHints(
  browser: Browser,
  suffix: string,
  connection?: { saveData: boolean; effectiveType: string },
) {
  const page = await browser.newPage();
  const calls: string[] = [];
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  try {
    page.setDefaultTimeout(10000);
    if (connection) {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "connection", { value });
      }, connection);
    }
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (path.startsWith("/api/")) calls.push(`${req.method()} ${path}`);
    });
    await page.route("**/api/auth/get-session", async (route) => {
      await gate;
      await route.fulfill({ body: "null", contentType: "application/json" });
    });
    await page.goto(`${origin}/${suffix}`);
    const hint = await loginHint(page);
    const expected = !suffix && !connection;
    assert.equal(await hint.count(), expected ? 1 : 0);
    if (expected) assert.equal(await hint.getAttribute("fetchpriority"), "low");
    assert.equal(await page.locator('a[href="/login"]').count(), 0);
    assert.deepEqual(calls, ["GET /api/auth/get-session"]);
    resume();
    await page.locator('a[href="/login"]').first().waitFor();
    assert.deepEqual(calls, ["GET /api/auth/get-session"]);
  } finally {
    resume();
    await page.context().close();
  }
}

// 公开配置和静态模块可以提前加载。会话必须在激活页面后重查，不能提前登录或验证。
export async function checkPublicNavigation(browser: Browser) {
  await checkHomeHints(browser, "");
  await checkHomeHints(browser, "?prompt=login");
  await checkHomeHints(browser, "#admin");
  await checkHomeHints(browser, "", { saveData: true, effectiveType: "4g" });
  await checkHomeHints(browser, "", { saveData: false, effectiveType: "slow-2g" });
  console.log(
    "PASS homepage hints during session wait, no query, fragment, data saver or 2G hints",
  );
  const page = await browser.newPage({ viewport: { width: 390, height: 830 } });
  const session = "/api/auth/get-session";
  const registration = "/api/v1/registration";
  const calls: string[] = [];
  let documents = 0;
  try {
    page.setDefaultTimeout(10000);
    await page.context().addCookies([{ name: "probe", value: "1", url: origin }]);
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.resourceType() === "document") documents++;
      if (path.startsWith("/api/")) calls.push(`${request.method()} ${path}`);
    });
    await page.route("**/api/v1/registration", (route) =>
      route.fulfill({
        json: { open: false, invitations: true, github: true, mailAvailable: true },
      }),
    );
    await page.goto(origin);
    const login = page.locator('a[href="/login"]').first();
    const loading = page.waitForRequest(origin + registration);
    await login.hover();
    const headers = await (await loading).allHeaders();
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.referer, undefined);
    assert.deepEqual(calls, [`GET ${session}`, `GET ${registration}`]);
    await (await loginHint(page)).first().waitFor({ state: "attached" });
    await login.click();
    await page.locator('[data-provider="github"]:enabled').waitFor();
    assert.deepEqual(calls, [`GET ${session}`, `GET ${registration}`, `GET ${session}`]);
    const recover = page.locator('a[href="/recover"]');
    const prepared = page.waitForResponse(origin + registration);
    await recover.focus();
    await prepared;
    await recover.press("Enter");
    await page.locator("#value").waitFor();
    assert.equal(calls.length, 4);
    assert.equal(calls[3], `GET ${registration}`);
    await page.locator('footer a[href="/info/privacy"]').click();
    await page.locator("section.sheet").waitFor();
    await page.waitForFunction(() => {
      const sheet = document.querySelector(".workspace .sheet");
      return sheet && getComputedStyle(sheet).borderRadius !== "0px";
    });
    assert.equal(documents, 1);
    assert(calls.every((value) => value === `GET ${session}` || value === `GET ${registration}`));

    // 未消费的请求不跨页面生命周期。节省流量时点击照常按需请求。
    await page.goto(origin);
    const unused = page.waitForResponse(origin + registration);
    await login.focus();
    await unused;
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      Object.defineProperty(navigator, "connection", { value: { saveData: true } });
    });
    const before = calls.length;
    await page.locator('a[href="/docs"]').first().focus();
    await login.focus();
    assert.equal(calls.length, before);
    const active = page.waitForRequest(origin + registration);
    await login.press("Enter");
    await page.locator('[data-provider="github"]:enabled').waitFor();
    assert.match((await (await active).allHeaders()).cookie ?? "", /probe=1/);
    assert.equal(calls.length, before + 2);
    await page.route("**/api/v1/*/*", (route) => route.abort());
    for (const path of ["recover", "register"]) {
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      await page.route(
        "**/api/v1/registration",
        async (route) => {
          await gate;
          return route.fulfill({ json: { open: false, mailAvailable: true, invitations: false } });
        },
        { times: 1 },
      );
      const email = page.locator("input[type=email]");
      const submit = page.locator("button[type=submit]");
      try {
        await page.locator(`a[href="/${path}"]`).click();
        await page
          .getByRole("heading", { name: path === "recover" ? "找回密码" : "创建 iOA 账号" })
          .waitFor();
        await email.fill("draft@example.test");
        assert(await submit.isDisabled());
        await page.locator("form").evaluate((form) => (form as HTMLFormElement).requestSubmit());
      } finally {
        resume();
      }
      if (path === "recover") {
        await page.locator("button[type=submit]:enabled").waitFor();
        assert.equal(await email.inputValue(), "draft@example.test");
        await page.locator('a[href="/login"]').click();
        await page.locator('[data-provider="github"]:enabled').waitFor();
      } else {
        await page.getByRole("heading", { name: "注册尚未开放" }).waitFor();
        assert.equal(await email.count(), 0);
      }
    }
    assert(!calls.some((c) => c.startsWith("POST ")));
    console.log(
      "PASS early input with disabled submission, retained draft, paused invitations and zero posts",
    );
    console.log(
      "PASS public navigation, anonymous single-use hints, fresh session, pagehide and data saver",
    );
  } finally {
    await page.context().close();
  }
}

// 暂停入口脚本，确认浏览器不用等 React 执行就能请求登录数据和当前路由。
export async function checkInitialLoad(browser: Browser) {
  const page = await browser.newPage();
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("request", (r) => {
    if (r.method() !== "GET") failures.push(r.method());
  });
  page.setDefaultTimeout(10000);
  const registration = "/api/v1/registration";
  const session = "/api/auth/get-session";
  const calls: string[] = [];
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  try {
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith("/api/")) calls.push(path);
    });
    await page.route("**/assets/entry.client-*.js", async (route) => {
      await gate;
      await route.continue();
    });
    const [doc, config, current, route] = await Promise.all([
      page.goto(`${origin}/login`, { waitUntil: "commit" }),
      page.waitForResponse(origin + registration),
      page.waitForResponse(origin + session),
      page.waitForResponse((r) => /\/assets\/login-(?!options-)[\w-]+\.js$/.test(r.url())),
      page.waitForRequest("**/assets/entry.client-*.js"),
    ]);
    assert(doc);
    for (const r of [doc, config, current]) {
      assert.equal(r.status(), 200);
      assert.match(r.headers()["cache-control"] ?? "", /no-store/);
    }
    assert.match(route.headers()["cache-control"] ?? "", /immutable/);
    for (const r of [doc, route])
      assert.match(r.headers()["content-encoding"] ?? "", /^(?:br|gzip)$/);
    const inline = await page.locator("style[data-ioa-login]").textContent();
    assert(inline?.includes(".social-options") && !inline.includes(".workspace"));
    assert.equal(await page.locator("link[rel=preload][as=style]").count(), 0);
    const email = page.locator("#email");
    const password = page.locator("#password");
    await email.fill("early@example.test");
    await password.fill("typing-before-hydration");
    await password.press("Enter");
    const buttons = page.locator(".social-options button");
    assert((await buttons.count()) > 0);
    assert.equal(await buttons.locator("svg").count(), await buttons.count());
    assert.equal(await page.locator("[data-provider]:enabled").count(), 0);
    assert(await page.locator("button[type=submit]").isDisabled());
    resume();
    await page.locator("[data-provider]:enabled").first().waitFor();
    assert.equal(await email.inputValue(), "early@example.test");
    assert.equal(await password.inputValue(), "typing-before-hydration");
    assert.deepEqual(failures, []);
    assert.deepEqual([...calls].sort(), [registration, session].sort());
    assert(await page.evaluate(() => !window.__ioaTake));
    const refreshed = page.waitForResponse(origin + session);
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    );
    assert.equal((await refreshed).status(), 200);
    assert.equal(calls.length, 3);
    console.log(
      "PASS login icons and preserved input before hydration, compressed assets, no-store and fresh session on return",
    );
  } finally {
    resume();
    await page.context().close();
  }
}

// 仅在隔离浏览器中控制组件完成的时机，不依赖外网，也不修改服务端的验证规则。
export async function checkLoginChallenge(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 830 } });
  try {
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      window.turnstile = {
        render(node, options) {
          node.textContent = "isolated challenge";
          for (const name of [
            "callback",
            "expired-callback",
            "timeout-callback",
            "error-callback",
          ]) {
            node.addEventListener(name, () =>
              (options[name] as (value: string) => void)("fixture"),
            );
          }
          return "fixture";
        },
        remove() {},
      };
    });
    await page.route("**/api/v1/registration", (route) =>
      route.fulfill({
        json: { open: false, siteKey: "isolated", github: true },
      }),
    );
    let starts = 0;
    await page.route("**/api/v1/social/start", (route) => {
      starts++;
      assert.deepEqual(route.request().postDataJSON(), {
        provider: "github",
        challenge: "fixture",
      });
      return route.fulfill({ status: 403, json: { error: "challenge_required" } });
    });
    await page.goto(`${origin}/login`);
    const widget = page.getByText("isolated challenge", { exact: true });
    const github = page.getByRole("button", { name: "使用 GitHub 登录", exact: true });
    const password = page.locator("button[type=submit]");
    async function ready(enabled: boolean) {
      await page.waitForFunction(
        (value) =>
          !!document.querySelector("button[type=submit]") &&
          (document.querySelector("button[type=submit]") as HTMLButtonElement).disabled !== value,
        enabled,
      );
      assert.equal(await password.isEnabled(), enabled);
      assert.equal(await github.isEnabled(), enabled);
    }
    await widget.waitFor();
    await github.waitFor();
    await ready(false);
    assert(await page.getByRole("button", { name: "使用通行密钥登录" }).isEnabled());
    await github.evaluate((button) => (button as HTMLButtonElement).click());
    for (const event of ["expired-callback", "timeout-callback", "error-callback"]) {
      await widget.dispatchEvent("callback");
      await ready(true);
      await widget.dispatchEvent(event);
      await ready(false);
    }
    await widget.dispatchEvent("callback");
    await ready(true);
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    );
    await ready(false);
    await widget.dispatchEvent("callback");
    await ready(true);
    // 二次会话检查尚未返回时，安全验证令牌也可能过期。
    await page.route(
      "**/api/auth/get-session",
      async (route) => {
        await widget.dispatchEvent("expired-callback");
        await page.waitForFunction(
          () => !(document.querySelector("input[name=challenge]") as HTMLInputElement).value,
        );
        await route.fulfill({ body: "null", contentType: "application/json" });
      },
      { times: 1 },
    );
    await github.click();
    await page.getByText("等待安全验证…").waitFor();
    assert.equal(starts, 0);
    await widget.dispatchEvent("callback");
    await ready(true);
    await github.click();
    await page.getByText("请完成安全验证后重试。").waitFor();
    await ready(false);
    assert.equal(starts, 1);
    console.log(
      "PASS login waits for challenge, expires during session check, refreshes on return and after rejection",
    );
  } finally {
    await page.context().close();
  }
}
