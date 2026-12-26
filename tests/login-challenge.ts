import { strict as assert } from "node:assert";
import type { Browser } from "playwright";
import { origin } from "../packages/config";

// 暂停入口脚本，确认浏览器不用等 React 执行就能请求登录数据和当前路由。
export async function checkInitialLoad(browser: Browser) {
  const page = await browser.newPage();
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
      page.waitForResponse((r) => /\/assets\/login-[\w-]+\.js$/.test(r.url())),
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
    assert.equal(await page.locator(".social-options").count(), 0);
    resume();
    await page.locator(".social-options button").first().waitFor();
    assert.deepEqual([...calls].sort(), [registration, session].sort());
    assert(await page.evaluate(() => !window.__ioaTake));
    const refreshed = page.waitForResponse(origin + session);
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    );
    assert.equal((await refreshed).status(), 200);
    assert.equal(calls.length, 3);
    console.log(
      "PASS parallel login data before hydration, compressed assets, no-store and fresh session on return",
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
