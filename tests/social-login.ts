import { strict as assert } from "node:assert";
import { chromium, type Page } from "playwright";
import { socialLabels } from "../apps/web/app/lib/api";
import { type SocialProvider, socialIssuers } from "../packages/auth/social";
import { localOrigin, origin, production, required } from "../packages/config";
import { compose, enroll } from "./helpers";
import { checkInitialLoad, checkPublicNavigation } from "./login-challenge";

// 只运行在一次性的 P3 栈。所有第三方身份都由本地 peer 提供。
assert(!production && /^ioap0[a-f0-9]{10}$/.test(required("COMPOSE_PROJECT_NAME")));
const peer = localOrigin("IOA_LINK_ISSUER", "127.0.0.1");
const providers = ["github", "google", "discord", "telegram"] as const;
const password = required("REVIEW_PASSWORD");
const email = "operator-a@example.com";
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ["--no-proxy-server"],
});

async function freshPage() {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.route("**/*", (route) =>
    [origin, peer].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  return page;
}

async function get(page: Page, path: string) {
  const response = await page.request.get(origin + path, { maxRedirects: 0 });
  assert.equal(response.status(), 200, path);
  return response.json();
}

async function authorize(page: Page, provider: SocialProvider, bind: boolean) {
  const label = bind ? `绑定 ${socialLabels[provider]}` : `使用 ${socialLabels[provider]} 登录`;
  if (bind) await page.locator("#social-password").fill(password);
  const [callback] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.origin === origin && url.pathname === `/api/auth/callback/${provider}`;
    }),
    page.getByRole("button", { name: label, exact: true }).click(),
  ]);
  assert.equal(callback.status(), 303);
  if (!bind)
    await page.waitForURL(
      (url) => url.origin === origin && ["/account", "/mfa", "/login"].includes(url.pathname),
      { waitUntil: "commit" },
    );
  assert.equal(callback.headers().location, bind ? "/security?link=ok" : "/account");
  const id = callback.headers()["x-request-id"];
  assert(id);
  return id;
}

type Event = {
  actor: string;
  action: string;
  target: string;
  result: string;
  requestId: string;
  provider?: SocialProvider;
};

try {
  await checkInitialLoad(browser);
  await checkPublicNavigation(browser);
  const owner = await freshPage();
  const flags = await get(owner, "/api/v1/registration");
  assert.equal(flags.mode, "invite");
  assert.equal(flags.open, false);
  const signIn = await owner.request.post(`${origin}/api/auth/sign-in/email`, {
    headers: { Origin: origin },
    data: { email, password },
  });
  assert.equal(signIn.status(), 200);
  await enroll(owner, password);
  const uid = (await get(owner, "/api/auth/get-session")).user.id;
  assert(uid);
  const recent = async (): Promise<Event[]> =>
    (await get(owner, "/api/v1/admin/operations")).recent;
  const bindings = new Map<SocialProvider, string>();
  await owner.goto(`${origin}/security`);
  for (const provider of providers) {
    assert.equal(flags[provider], true);
    const id = await authorize(owner, provider, true);
    await owner.getByText(`${socialLabels[provider]} · 已绑定`, { exact: true }).waitFor();
    const events = (await recent()).filter((e) => e.requestId === id);
    assert.equal(events.length, 1);
    const [linked] = events;
    assert(linked?.action === "identity.link" && linked.actor === uid && linked.result === "ok");
    assert(linked.provider === provider && linked.target);
    bindings.set(provider, linked.target);
  }
  assert.equal(new Set(bindings.values()).size, 4);
  console.log("PASS one MFA account, four distinct UI bindings, invite only");

  for (const provider of providers) {
    const page = await freshPage();
    try {
      let prompts = 0;
      const views: string[] = [];
      page.on("request", (req) => {
        const path = new URL(req.url()).pathname;
        if (path.startsWith("/api/v1/workspace/"))
          views.push(path.slice("/api/v1/workspace/".length));
        if (path === "/mfa" || path.startsWith("/api/auth/two-factor/")) prompts++;
      });
      await page.goto(`${origin}/login`);
      const id = await authorize(page, provider, false);
      await page.waitForURL(`${origin}/account`);
      const target = bindings.get(provider);
      await page.getByRole("heading", { name: "账号中心", exact: true }).waitFor();
      assert.equal((await get(page, "/api/auth/get-session")).user.id, uid);
      // 不需要旧的 Valkey 短时标记。为本次隔离账号模拟隔夜会话，不修改凭据有效期。
      await compose(
        "exec",
        "-T",
        "postgres",
        "psql",
        "-U",
        "ioa",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        `update session set created_at=now()-interval '2 days' where user_id=(select id from "user" where email='operator-a@example.com')`,
      );
      const security = await get(page, "/api/v1/security");
      assert(security.enabled && security.confirmed && security.staffVerified);
      await page.goto(`${origin}/security`);
      await page.getByText(`${socialLabels[provider]} 登录成功`, { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "验证动态码", exact: true }).count(), 0);
      for (let i = 0; i < 2; i++) {
        await page.goto(`${origin}/admin`);
        await page.getByRole("heading", { name: "应用审核", exact: true }).waitFor();
      }
      assert.equal(prompts, 0);
      assert.deepEqual(views, ["account", "security", "admin", "admin"]);
      const events = await recent();
      const logins = events.filter((e) => e.target === target && e.action === "identity.login");
      assert.equal(logins.length, 1);
      const [login] = logins;
      assert(login?.requestId === id && login.provider === provider && login.actor === uid);
      assert.equal(login.result, "ok");
      assert.equal(events.filter((e) => e.requestId === id).length, 1);
      assert(!events.some((e) => e.action === "identity.challenge" && e.target === target));
      await page.getByRole("button", { name: "退出登录", exact: true }).click();
      await page.getByRole("link", { name: "登录 iOA", exact: true }).waitFor();
      assert.equal((await page.request.get(`${origin}/api/v1/admin/reviews`)).status(), 401);
      console.log("PASS", provider, "direct login, aged session, admin re-entry, audit, logout");
    } finally {
      await page.context().close();
    }
  }
  const { rows } = await get(owner, "/api/v1/external");
  assert.equal(rows.length, bindings.size);
  for (const [provider, id] of bindings) {
    assert(
      rows.some(
        (row: { id: string; issuer: string }) =>
          row.id === id && row.issuer === socialIssuers[provider],
      ),
    );
  }
  assert.equal((await get(owner, "/api/v1/registration")).open, false);
  console.log("PASS all bindings unchanged, original admin still signed in, registration closed");
} finally {
  await browser.close();
}
