import { strict as assert } from "node:assert";
import type { Browser } from "playwright";
import { origin } from "../packages/config";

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
