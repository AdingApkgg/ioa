import { strict as assert } from "node:assert";
import { chromium, type Page } from "playwright";
import { demo, origin, required, resource } from "../packages/config";

const { createClient, verifyEvent }: typeof import("../packages/sdk/index") = await import(
  required("IOA_SDK_ENTRY")
);

import { community } from "./astrodx";
import { compose, enroll, totp } from "./helpers";
import { checkLoginChallenge } from "./login-challenge";
import { diagnostics } from "./p4";
import { platformTests, webRotation } from "./p5";

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ["--no-proxy-server"],
});
const issuer = `${origin}/api/auth`;
const post = (p: Page, path: string, data: object) =>
  p.request.post(`${origin}/api/v1/${path}`, { headers: { Origin: origin }, data });
const get = async (p: Page, path: string) => {
  const r = await p.request.get(`${origin}/api/v1/${path}`);
  assert.equal(r.status(), 200, path);
  return r.json();
};
const ok = async (p: Page, path: string, data: object) => {
  const res = await post(p, path, data);
  if (!res.ok()) throw new Error(`${path} HTTP ${res.status()} ${(await res.json()).error}`);
  return res.json();
};
async function waitForSocialWindow() {
  assert(/^ioap0[a-f0-9]{10}$/.test(required("COMPOSE_PROJECT_NAME")));
  const scan = await compose(
    "exec",
    "-T",
    "valkey",
    "valkey-cli",
    "--scan",
    "--pattern",
    "ioa:rate:social:*",
  );
  for (const key of scan.trim().split("\n").filter(Boolean)) {
    const ttl = Number(await compose("exec", "-T", "valkey", "valkey-cli", "--raw", "PTTL", key));
    assert(ttl === -2 || (ttl >= 0 && ttl <= 60000));
    if (ttl >= 0) {
      console.log("P3 waiting for social rate window, ms", ttl);
      await Bun.sleep(ttl + 200);
    }
  }
}
const methods = new WeakMap<Page, { totpURI: string; backupCodes: string[] }>();
const login = async (name: string, password: string, mfa = true) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(10000);
  page.on("response", (r) => {
    if (r.status() >= 400) console.log("P3 HTTP", r.status(), new URL(r.url()).pathname);
  });
  page.on("pageerror", (e) => console.log("P3 browser error", e.name));
  const r = await page.request.post(`${issuer}/sign-in/email`, {
    headers: { Origin: origin },
    data: { email: `${name}@example.com`, password },
  });
  assert.equal(r.status(), 200);
  if (mfa) methods.set(page, await enroll(page, password));
  return page;
};
const token = async (params: Record<string, string>, path = "/oauth2/token") => {
  const r = await fetch(issuer + path, {
    method: "POST",
    body: new URLSearchParams({ ...params, resource }),
  });
  const json = await r.json();
  if (!r.ok) console.log("Protocol response", r.status, json.error);
  return { status: r.status, json };
};
const call = (path: string, access: string, method = "GET") =>
  fetch(resource + path, { method, headers: { Authorization: `Bearer ${access}` } });
try {
  await checkLoginChallenge(browser);
  const admin = await login("operator-a", required("REVIEW_PASSWORD"));
  const owner = await login("operator-b", required("WEB_OWNER_PASSWORD"));
  const user = await login("traveler", required("DEMO_PASSWORD"), false);
  const conflict = await post(user, "social/start", { provider: "github" });
  assert.equal(conflict.status(), 409);
  assert.equal((await conflict.json()).error, "already_signed_in");
  const failure = async (
    requestId: string | undefined,
    reason: string,
    status: number,
    action = "identity.login.failed",
  ) => {
    assert(requestId);
    const matches = (await get(admin, "admin/operations")).recent.filter(
      (row: Entry) => row.requestId === requestId,
    );
    assert.equal(matches.length, 1, `expected one audit for ${reason}`);
    const [event] = matches;
    assert.equal(event.action, action);
    assert.equal(event.result, "denied");
    assert.equal(event.failure.reason, reason);
    assert.equal(event.failure.status, status);
    return event;
  };
  const refused = await failure(conflict.headers()["x-request-id"], "already_signed_in", 409);
  assert.equal(refused.actor, null);
  assert.equal(refused.provider, "github");
  const badOrigin = await user.request.post(`${origin}/api/v1/social/start`, {
    headers: { Origin: "https://other.example", "X-Request-Id": "from-client" },
    data: { provider: "github", challenge: "private-input" },
  });
  assert.equal(badOrigin.status(), 403);
  const badId = badOrigin.headers()["x-request-id"];
  assert(badId);
  assert.notEqual(badId, "from-client");
  const rejected = await failure(badId, "invalid_origin", 403);
  assert.equal(rejected.actor, null);
  assert(!rejected.provider && !JSON.stringify(rejected).includes("private-input"));
  const visitor = await browser.newPage();
  const invalidProvider = await post(visitor, "social/start", { provider: "private-input" });
  assert.equal(invalidProvider.status(), 403);
  const disabled = await failure(invalidProvider.headers()["x-request-id"], "link_disabled", 403);
  assert(!disabled.provider && !JSON.stringify(disabled).includes("private-input"));
  const wrongPassword = await visitor.request.post(`${issuer}/sign-in/email`, {
    headers: { Origin: origin },
    data: { email: "traveler@example.com", password: "invalid-password" },
  });
  assert.equal(wrongPassword.status(), 401);
  const credentials = await failure(
    wrongPassword.headers()["x-request-id"],
    "credential_rejected",
    401,
  );
  assert.equal(credentials.actor, null);
  assert.equal(credentials.failure.step, "password");
  assert(!JSON.stringify(credentials).includes("traveler"));
  const noIntent = await visitor.request.get(`${issuer}/passkey/generate-authenticate-options`);
  assert.equal(noIntent.status(), 403);
  await failure(noIntent.headers()["x-request-id"], "invalid_intent", 403);
  await admin.goto(`${origin}/admin`);
  await admin.getByText("安全事件与管理记录", { exact: true }).click();
  const filter = admin.locator("#audit-query");
  await filter.fill("invalid_origin");
  await admin.getByText(badId, { exact: true }).waitFor();
  await admin
    .getByText("发起登录 · HTTP 403 · 请求来源不符（invalid_origin）", { exact: true })
    .waitFor();
  await filter.fill(badId);
  await admin.getByText(badId, { exact: true }).waitFor();
  await filter.fill("link_disabled");
  await admin.getByText(disabled.requestId, { exact: true }).waitFor();
  assert.equal(await admin.getByText(badId, { exact: true }).count(), 0);
  console.log("PASS anonymous password, invalid provider, passkey intent and admin failure search");
  await user.goto(`${origin}/login`);
  await user.getByText(/已登录/).waitFor();
  const manageLink = { name: "绑定或管理外部账号" };
  const manage = user.getByRole("link", manageLink);
  await manage.waitFor();
  assert.equal(await manage.getAttribute("href"), "/security");
  await visitor.goto(`${origin}/login`);
  for (const label of ["GitHub", "Google", "Discord", "Telegram"]) {
    const button = { name: `使用 ${label} 登录`, exact: true };
    await visitor.getByRole("button", button).waitFor();
    assert.equal(await user.getByRole("button", button).count(), 0);
  }
  assert.equal(await visitor.getByRole("link", manageLink).count(), 0);
  // 页面打开后另一个标签完成登录时，点击不应再向登录接口发送冲突请求。
  let starts = 0;
  visitor.on("request", (req) => {
    if (req.url() === `${origin}/api/v1/social/start`) starts++;
  });
  await visitor.route("**/api/auth/get-session", (route) =>
    route.fulfill({ json: { user: { name: "Traveler" } } }),
  );
  await visitor.getByRole("button", { name: "使用 GitHub 登录", exact: true }).click();
  await visitor.getByRole("link", manageLink).waitFor();
  assert.equal(starts, 0);
  await visitor.context().close();
  console.log("PASS anonymous social buttons, signed-in security link and login conflict");
  const draft = (appId: string, kind: string, scopes: string[]) => ({
    appId,
    kind,
    scopes,
    environment: "production",
    callback: kind === "web" ? `${demo}/api/auth/ioa/callback` : `${demo}/production/callback`,
    homepage: demo,
    privacy: `${demo}/privacy`,
    purpose: "隔离联调",
  });
  async function create(kind: string, scopes: string[]) {
    const { id: appId } = await ok(owner, "developer/apps", {
      name: kind === "web" ? "INOTE Community" : `iOA ${kind}`,
    });
    const version = await ok(owner, "developer/revisions", draft(appId, kind, scopes));
    const values = { appId, id: version.id, digest: version.digest };
    await ok(owner, "developer/submit", values);
    console.log("Review", kind);
    await ok(admin, "admin/reviews", { ...values, decision: "approve", reason: "独立审核" });
    const client = (await get(owner, "me")).versions.find(
      (v: { id: string }) => v.id === version.id,
    ).clientId;
    assert(client);
    return { appId, client, id: version.id };
  }
  const machine = await create("machine", ["app:read", "usage:read"]);
  const { secret } = await ok(owner, "developer/claim", machine);
  const creds = {
    grant_type: "client_credentials",
    client_id: machine.client,
    client_secret: secret,
    scope: "app:read usage:read",
  };
  const issued = await token(creds);
  assert.equal(issued.status, 200);
  assert(!issued.json.id_token && !issued.json.refresh_token);
  const access = issued.json.access_token;
  assert.equal((await call("/app", access)).status, 200);
  assert.equal((await call("/usage", access)).status, 200);
  assert.equal((await call("/me", access)).status, 401);
  assert.equal((await token({ ...creds, scope: "account:read" })).status, 400);
  assert((await token({ ...creds, client_secret: "incorrect" })).status >= 400);
  assert.equal((await call("/app/revoke", access, "POST")).status, 204);
  assert.equal((await call("/app", access)).status, 401);
  assert.equal((await post(owner, "developer/claim", machine)).status(), 409);
  assert.equal(
    (await token({ client_id: machine.client, scope: "openid" }, "/device/code")).status,
    400,
  );
  console.log("PASS M2M scopes, resource isolation, credential verification and token revocation");
  const device = await create("device", ["openid", "account:read", "grant:read"]);
  const start = async () => {
    const r = await token(
      { client_id: device.client, scope: "openid account:read grant:read" },
      "/device/code",
    );
    assert.equal(r.status, 200);
    assert.equal(r.json.verification_uri, `${origin}/device`);
    return r.json;
  };
  const poll = (d: { device_code: string }) =>
    token({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: d.device_code,
      client_id: device.client,
    });
  const d = await start();
  assert.equal((await poll(d)).json.error, "authorization_pending");
  const input = { code: d.user_code };
  assert.equal((await post(user, "device/approve", input)).status(), 409);
  await ok(user, "device/inspect", input);
  assert(!(await post(owner, "device/inspect", input)).ok());
  await ok(user, "device/approve", input);
  assert.equal((await post(user, "device/approve", input)).status(), 409);
  await Bun.sleep(5200);
  const done = await poll(d);
  assert.equal(done.status, 200);
  assert.equal((await call("/me", done.json.access_token)).status, 200);
  assert.equal((await call("/grant", done.json.access_token)).status, 200);
  assert((await poll(d)).status >= 400);
  const grant = (await get(user, "me")).grants.find(
    (g: { name: string }) => g.name === "iOA device",
  );
  await ok(user, "me/grants", { id: grant.id });
  assert.equal((await call("/me", done.json.access_token)).status, 401);
  const denied = await start();
  await ok(user, "device/inspect", { code: denied.user_code });
  await ok(user, "device/deny", { code: denied.user_code });
  assert.equal((await poll(denied)).json.error, "access_denied");
  console.log(
    "PASS device approval, denial, user isolation, grant revocation and one-time exchange",
  );
  const native = await create("native", [
    "openid",
    "profile",
    "account:read",
    "grant:read",
    "offline_access",
  ]);
  assert(native.client);
  const api = await createClient({ issuer, clientId: machine.client, clientSecret: secret });
  const scoped = await api.machine(["app:read"]);
  assert.equal((await api.read("app", scoped.tokens.access_token)).client_id, machine.client);
  await assert.rejects(() => api.read("usage", scoped.tokens.access_token), /insufficient_scope/);
  await api.revokeMachine(scoped.tokens.access_token);
  const handset = await createClient({ issuer, clientId: device.client });
  const requestCode = await handset.startDevice(["openid", "account:read"]);
  await user.setViewportSize({ width: 390, height: 850 });
  await user.goto(`${origin}/device`);
  await user.getByLabel("设备验证码").fill(requestCode.user_code);
  const inspect = user.waitForResponse((r) => r.url() === `${origin}/api/v1/device/inspect`);
  await user.getByRole("button", { name: "核对设备" }).click();
  const review = await inspect;
  const detail = await review.json();
  console.log("Device browser", review.status(), detail.error ?? "ok", Boolean(detail.purpose));
  assert.equal(review.status(), 200);
  await user.getByText("隔离联调").waitFor();
  if (process.env.IOA_P8 === "1") await user.locator('.device-app [data-icon="blocks"]').waitFor();
  await user.getByRole("checkbox").check();
  const shot = async (p: Page, key: string) => {
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.screenshot({
      mask: [p.locator("[data-device-code]")],
      maskColor: "#cbd5e1",
      fullPage: true,
      path: `.p3/${key}.png`,
    });
  };
  await shot(user, "device");
  await user.getByRole("button", { name: "授权此设备" }).click();
  await user.getByText(/授权成功/).waitFor();
  const deviceTokens = await handset.waitForDevice(requestCode);
  assert.equal(
    (await handset.read("me", deviceTokens.tokens.access_token)).sub,
    deviceTokens.subject,
  );
  await assert.rejects(
    () => handset.read("grant", deviceTokens.tokens.access_token),
    /insufficient_scope/,
  );
  const desktop = await createClient({ issuer, clientId: native.client });
  const redirect = `${demo}/production/callback`;
  const loginRequest = desktop.authorize(redirect, [
    "openid",
    "profile",
    "account:read",
    "grant:read",
    "offline_access",
  ]);
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(new URL(demo).port),
    fetch(req) {
      const path = new URL(req.url).pathname;
      return new Response(path === "/production/callback" ? "ok" : "unknown", {
        status: path === "/production/callback" ? 200 : 404,
      });
    },
  });
  let userAccess = "";
  try {
    await user.goto(loginRequest.url);
    await user.getByRole("button", { name: "允许访问" }).click();
    await user.waitForURL((u) => u.pathname === "/production/callback");
    const cb = user.url();
    const wrong = new URL(cb);
    wrong.searchParams.set("state", "other");
    await assert.rejects(() => loginRequest.finish(wrong.href), /invalid_callback/);
    const signed = await loginRequest.finish(cb);
    userAccess = signed.tokens.access_token;
    assert.equal((await desktop.read("me", userAccess)).sub, signed.subject);
    assert.equal((await desktop.read("grant", userAccess)).client_id, native.client);
    await assert.rejects(() => loginRequest.finish(cb), /invalid_callback/);
    await assert.rejects(() => desktop.read("app", userAccess), /invalid_token/);
    assert(signed.tokens.refresh_token);
    const refreshed = await desktop.refresh(signed.tokens.refresh_token);
    assert.equal(refreshed.subject, signed.subject);
    assert(refreshed.tokens.refresh_token);
    const refresh = refreshed.tokens.refresh_token;
    await desktop.revokeRefresh(refresh);
    await assert.rejects(() => desktop.refresh(refresh));
  } finally {
    await listener.stop(true);
  }
  console.log(
    "PASS SDK device browser, machine scopes, native PKCE callback, state, ID token and scoped APIs",
  );
  if (process.env.IOA_P4 === "1") {
    await diagnostics(owner, user, native.client, machine.client);
    if (process.env.IOA_P5 === "1")
      await platformTests(owner, user, machine, native, secret, userAccess, login, admin);
    if (process.env.IOA_COMMUNITY_DIR) {
      const site = await create("web", ["openid", "account:read"]);
      const webSecret =
        process.env.IOA_P5 === "1"
          ? await webRotation(owner, site)
          : (await ok(owner, "developer/claim", site)).secret;
      await community(user, site.client, webSecret);
    } else console.log("SKIP AstroDX (IOA_COMMUNITY_DIR unset)");
  }
  const external = async (p: Page, password: string) => {
    const { url } = await ok(p, "external/start", { password });
    const upstream = await p.request.get(url, { maxRedirects: 0 });
    assert.equal(upstream.status(), 302);
    return upstream.headers().location ?? "";
  };
  const githubIssuer = "https://github.com/login/oauth";
  const social = async (
    p: Page,
    provider: string,
    password?: string,
    scenario?: "deny" | "invalid-identity",
  ) => {
    const started = await ok(p, password ? "external/start" : "social/start", {
      provider,
      password,
    });
    assert.equal(new URL(started.url).origin, required("IOA_LINK_ISSUER"));
    const upstream = await p.request.get(started.url, {
      maxRedirects: 0,
      headers: scenario ? { "X-IOA-Test": scenario } : {},
    });
    assert.equal(upstream.status(), 302);
    const callback = upstream.headers().location ?? "";
    assert(callback.startsWith(`${issuer}/callback/${provider}?`));
    const query = new URL(callback).searchParams;
    if (provider === "github") {
      assert(callback.includes(`iss=${encodeURIComponent(githubIssuer)}`));
      assert.deepEqual(query.getAll("iss"), [githubIssuer]);
    }
    if (provider === "discord") assert.deepEqual(query.getAll("iss"), ["https://discord.com"]);
    if (scenario === "deny") assert.equal(query.get("error"), "access_denied");
    else assert(query.get("code"));
    return callback;
  };
  const callbacks = new WeakMap<Page, string>();
  const finish = async (p: Page, url: string) => {
    const response = await p.request.get(url, { maxRedirects: 0 });
    assert.equal(response.status(), 303, "social callback");
    const id = response.headers()["x-request-id"];
    assert(id);
    callbacks.set(p, id);
    return response.headers().location;
  };
  type Entry = {
    action: string;
    result: string;
    actor: string | null;
    target: string | null;
    provider?: string;
    requestId: string;
  };
  const recent = async (): Promise<Entry[]> => (await get(admin, "admin/operations")).recent;
  const loginFailure = "/login#social-failed";
  const providers = [
    ["github", "https://github.com", owner, "WEB_OWNER_PASSWORD", "operator-b", 0],
    ["google", "https://accounts.google.com", user, "DEMO_PASSWORD", "traveler", 0],
    ["discord", "https://discord.com", admin, "REVIEW_PASSWORD", "operator-a", 0],
    ["telegram", "https://oauth.telegram.org", admin, "REVIEW_PASSWORD", "operator-a", 1],
  ] as const;
  // 拒绝授权和跨提供方 Cookie 检查使用首个窗口，后两组各需 17 和 18 次。
  for (const provider of ["discord", "telegram"]) {
    const anon = await browser.newPage();
    const denied = await social(anon, provider, undefined, "deny");
    assert.equal(await finish(anon, denied), loginFailure);
    const rejected = await failure(
      callbacks.get(anon),
      "access_denied",
      303,
      "identity.callback.failed",
    );
    assert.equal(rejected.actor, null);
    assert.equal(rejected.provider, provider);
    assert.equal(await (await anon.request.get(`${issuer}/get-session`)).json(), null);
    await anon.context().close();
  }
  // 复用 Cookie 隔离检查的 GitHub 请求，验证旧回调省略 iss 也能进入两步验证。
  const legacy = await browser.newPage();
  const legacyCallback = new URL(await social(legacy, "github"));
  legacyCallback.searchParams.delete("iss");
  await ok(legacy, "social/start", { provider: "google" });
  const names = (await legacy.context().cookies(origin)).map((cookie) => cookie.name);
  assert(names.includes("ioa.social.github") && names.includes("ioa.social.google"));
  await waitForSocialWindow();
  for (const [provider, expectedIssuer, current, credential, name, index] of providers) {
    if (provider === "discord") await waitForSocialWindow();
    const anon = await browser.newPage();
    const password = required(credential);
    const session = async () => (await anon.request.get(`${issuer}/get-session`)).json();
    assert.equal(await finish(anon, await social(anon, provider)), loginFailure);
    const unlinked = await failure(callbacks.get(anon), "linked_login", 303);
    assert.equal(unlinked.actor, null);
    assert.equal(unlinked.provider, provider);
    assert.equal(await session(), null);
    if (provider === "discord" || provider === "telegram") {
      const invalid = await social(current, provider, password, "invalid-identity");
      assert.equal(await finish(current, invalid), "/security?link=failed");
      assert.equal((await get(current, "external")).rows.length, 0);
    }
    const binding = await social(current, provider, password);
    assert.equal(await finish(anon, binding), loginFailure);
    if (provider === "github") {
      // 错误和重复的 iss 必须在消费 state 或兑换授权码之前拒绝。
      const wrong = new URL(binding);
      wrong.searchParams.set("iss", "https://github.com");
      assert.equal(await finish(current, wrong.href), loginFailure);
      assert.equal(
        (await failure(callbacks.get(current), "issuer", 303, "identity.callback.failed")).actor,
        null,
      );
      const duplicate = new URL(binding);
      duplicate.searchParams.append("iss", githubIssuer);
      assert.equal(await finish(current, duplicate.href), loginFailure);
      assert.equal((await get(current, "external")).rows.length, 0);
    }
    assert.equal(await finish(current, binding), "/security?link=ok");
    const link = (await get(current, "external")).rows[0];
    assert.equal(link.issuer, expectedIssuer);
    const loginEvents = async () =>
      (await recent()).filter(
        (event) => event.target === link.id && event.action === "identity.login",
      );
    assert(
      (await recent()).some(
        (event) =>
          event.requestId === callbacks.get(current) &&
          event.action === "identity.link" &&
          event.target === link.id &&
          event.provider === provider,
      ),
    );
    assert.equal((await loginEvents()).length, 0);
    if (provider === "github") {
      assert.equal(await finish(legacy, legacyCallback.href), "/mfa");
      assert.equal(await (await legacy.request.get(`${issuer}/get-session`)).json(), null);
      await legacy.context().close();
    }
    if (provider === "discord") {
      // 必须在已绑定后验证；未绑定用户不论有没有 iss 都会被拒绝。
      const missingIssuer = new URL(await social(anon, provider));
      missingIssuer.searchParams.delete("iss");
      assert.equal(await finish(anon, missingIssuer.href), loginFailure);
      assert.equal(await session(), null);
    }
    const cb = await social(anon, provider);
    const mfa = methods.get(current);
    if (provider === "github") assert(mfa);
    assert.equal(await finish(anon, cb), mfa ? "/mfa" : "/account");
    const callbackId = callbacks.get(anon);
    let loginId = callbackId;
    if (mfa) {
      assert.equal(await session(), null);
      assert(
        (await recent()).some(
          (event) =>
            event.action === "identity.challenge" &&
            event.target === link.id &&
            event.provider === provider &&
            event.requestId === callbackId,
        ),
      );
      assert.equal((await loginEvents()).length, 0);
      const github = provider === "github";
      if (github) {
        // 两个 GitHub 挑战未完成时，同一账号另开一个密码登录窗口，不能认作 GitHub 登录。
        const other = await login(name, password, false);
        const passwordFactor = await other.request.post(`${issuer}/two-factor/verify-backup-code`, {
          headers: { Origin: origin },
          data: { code: mfa.backupCodes[0] },
        });
        assert.equal(passwordFactor.status(), 200);
        await other.context().close();
        const wrong = await anon.request.post(`${issuer}/two-factor/verify-totp`, {
          headers: { Origin: origin },
          data: { code: "invalid" },
        });
        assert(!wrong.ok());
        const attempt = await failure(wrong.headers()["x-request-id"], "factor_invalid", 401);
        assert.equal(attempt.provider, "github");
        assert.equal(attempt.target, callbackId);
        assert.equal(attempt.failure.step, "totp");
        const ownActivity = (await get(current, "security")).activity;
        assert(
          ownActivity.some(
            (e: Entry) =>
              e.action === "identity.login.failed" &&
              e.provider === "github" &&
              e.result === "denied",
          ),
        );
        assert(!JSON.stringify(ownActivity).includes(callbackId ?? "missing"));
        assert.equal(await session(), null);
        assert.equal((await loginEvents()).length, 0);
      }
      if (provider === "discord") {
        const wrong = await anon.request.post(`${issuer}/two-factor/verify-backup-code`, {
          headers: { Origin: origin },
          data: { code: "not-a-recovery-code" },
        });
        const attempt = await failure(wrong.headers()["x-request-id"], "factor_invalid", 401);
        assert.equal(attempt.provider, provider);
        assert.equal(attempt.target, callbackId);
        assert.equal(attempt.failure.step, "backup_code");
        assert.equal(await session(), null);
      }
      const code = github ? await totp(mfa.totpURI) : mfa.backupCodes[index];
      assert(code);
      const verify = github ? "verify-totp" : "verify-backup-code";
      const complete = await anon.request.post(`${issuer}/two-factor/${verify}`, {
        headers: { Origin: origin },
        data: { code },
      });
      assert.equal(complete.status(), 200);
      loginId = complete.headers()["x-request-id"];
      assert(loginId && loginId !== callbackId);
      assert(
        (await recent()).some(
          (event) =>
            event.action === `/two-factor/${verify}` &&
            event.requestId === loginId &&
            event.result === "ok" &&
            event.target === callbackId,
        ),
      );
    }
    assert.equal((await session()).user.email, `${name}@example.com`);
    assert.equal(await finish(anon, cb), loginFailure);
    const replay = await failure(
      callbacks.get(anon),
      "pending_state",
      303,
      "identity.callback.failed",
    );
    assert.equal(replay.actor, null);
    const events = await loginEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0]?.requestId, loginId);
    assert.equal(events[0]?.provider, provider);
    assert.equal(events[0]?.result, "ok");
    const activity = (await get(anon, "security")).activity;
    assert(
      activity.some(
        (event: Entry) => event.action === "identity.login" && event.provider === provider,
      ),
    );
    if (provider === "github") {
      await anon.goto(`${origin}/security`);
      await anon.getByText("GitHub 登录成功", { exact: true }).waitFor();
      await anon.getByText("GitHub 登录失败（动态码验证）", { exact: true }).waitFor();
    }
    const list = (await get(current, "external")).rows;
    assert.equal(list.length, 1);
    assert.equal(list[0].issuer, expectedIssuer);
    await ok(current, "external/unlink", { id: list[0].id, password });
    assert.equal((await get(current, "external")).rows.length, 0);
    await anon.context().close();
  }
  const metrics = await compose(
    "exec",
    "-T",
    "api",
    "bun",
    "-e",
    "console.log(await (await fetch('http://127.0.0.1:3000/metrics')).text())",
  );
  for (const [action, status] of [
    ["socialstart", 200],
    ["linkstart", 200],
    ["githubcallback", 303],
    ["totp", 200],
    ["backupcode", 200],
  ]) {
    assert(
      metrics.includes(`ioa_request_ms_count{action="${action}",status="${status}"} `),
      `missing counter ${action}`,
    );
  }
  // 邮件与 Webhook 有自己的 state 标签。请求指标只允许固定操作、HTTP 状态和桶边界。
  const requestMetric =
    /^ioa_request_ms_(?:count|sum|bucket)\{action="[a-z]+",status="[0-9]{3}"(?:,le="(?:[0-9]+|\+Inf)")?\} [0-9.]+$/;
  for (const line of metrics.split("\n")) {
    if (line.startsWith("ioa_request_ms_")) assert(requestMetric.test(line));
  }
  assert(!metrics.includes("@"));
  for (const name of ["dropped", "suppressed"])
    assert(metrics.includes(`ioa_login_audit_${name}_total 0\n`));
  console.log(
    "PASS login denials by origin, conflicts, callbacks, invalid TOTP, replay and user attribution",
  );
  console.log(
    "PASS linked login audit after MFA, direct login, password isolation and callback correlation",
  );
  console.log(
    "PASS P10 GitHub, Google, Discord and Telegram fixtures, consent denial, PKCE, issuer, subject, nonce, explicit binding, no email merge, isolated callback, TOTP, recovery codes, replay and unlink",
  );
  const back = await external(owner, required("WEB_OWNER_PASSWORD"));
  const returned = async (p: Page, url: string) =>
    (await p.request.get(url, { maxRedirects: 0 })).headers().location;
  assert.equal(await returned(user, back), "/security?link=failed");
  assert.equal(await returned(owner, back), "/security?link=ok");
  assert.equal(await returned(owner, back), "/security?link=failed");
  const linked = (await get(owner, "external")).rows;
  assert.equal(linked.length, 1);
  assert.equal(
    await returned(user, await external(user, required("DEMO_PASSWORD"))),
    "/security?link=failed",
  );
  assert.equal((await get(user, "external")).rows.length, 0);
  await ok(owner, "external/unlink", {
    password: required("WEB_OWNER_PASSWORD"),
    id: linked[0].id,
  });
  assert.equal((await get(owner, "external")).rows.length, 0);
  await user.goto(`${origin}/security`);
  const link = user.locator("form").filter({ hasText: "绑定外部账号" });
  await link.getByLabel("当前密码").fill(required("DEMO_PASSWORD"));
  await link.getByRole("button").click();
  await user.getByText(/· 已绑定/).waitFor();
  console.log(
    "PASS external OIDC proof, session and state isolation, collision, unlink and browser relink",
  );
  await ok(user, "developer/apply", { publisher: "新主体", contact: "traveler@example.com" });
  const profile = (await get(user, "me")).profiles[0];
  await ok(admin, "admin/developers", {
    submission: profile.submission,
    decision: "approve",
    reason: "隔离验收",
  });
  const appId = native.appId;
  const member = { appId, email: "traveler@example.com" };
  await ok(owner, "team/invite", { ...member, role: "viewer" });
  assert.equal((await get(user, "team")).shared[0].role, "viewer");
  const version = draft(appId, "native", ["openid"]);
  assert.equal((await post(user, "developer/revisions", version)).status(), 404);
  await ok(owner, "team/invite", { ...member, role: "editor" });
  const edit = await ok(user, "developer/revisions", version);
  const archive = await ok(user, "security/export", { password: required("DEMO_PASSWORD") });
  assert.equal(archive.external.length, 1);
  assert.equal(archive.collaborations[0].role, "editor");
  if (process.env.IOA_P6 === "1")
    assert(archive.reports.some((r: { status: string }) => r.status === "paused"));
  assert(!JSON.stringify(archive).includes("other-site-id"));
  assert.equal((await post(user, "developer/submit", { appId, ...edit })).status(), 404);
  await user.goto(`${origin}/developer`);
  await user.getByText("协作编辑").waitFor();
  if (process.env.IOA_P9 === "1")
    await (await import("./p9")).checkAccess(user, native.client, 404);
  await shot(user, "team-mobile");
  const collab = (await get(owner, "team")).members[0];
  await ok(owner, "team/remove", { appId, id: collab.id });
  assert.equal((await get(user, "team")).shared.length, 0);
  assert.equal((await post(user, "developer/revisions", version)).status(), 404);
  console.log("PASS viewer, editor drafts, owner-only submission and immediate removal");
  const endpoint = "http://peer:3100/events";
  assert.equal(
    (
      await post(owner, "team/subscribe", { appId, endpoint: "https://other.example/events" })
    ).status(),
    403,
  );
  const hook = await ok(owner, "team/subscribe", { appId, endpoint });
  const status = async (paused: boolean) =>
    ok(admin, "admin/status", { appId, paused, reason: "演练" });
  const traceStatus = async (p: Page) =>
    (await p.request.get(`${origin}/api/v1/developer/traces?client_id=${native.client}`)).status();
  if (process.env.IOA_P9 === "1") {
    const { checkAccess } = await import("./p9");
    await checkAccess(owner, native.client, 200);
    await checkAccess(user, native.client, 404);
  }
  await status(true);
  if (process.env.IOA_P9 === "1")
    await (await import("./p9")).checkAccess(owner, native.client, 404);
  if (process.env.IOA_P4 === "1") assert.equal(await traceStatus(owner), 404);
  assert.equal((await call("/me", userAccess)).status, 401);
  await status(false);
  assert.equal((await call("/me", userAccess)).status, 200);
  const inbox = async () => (await fetch(`${required("IOA_LINK_ISSUER")}/receipts`)).json();
  for (let i = 0; i < 50; i++) {
    const all = (await get(owner, "team")).attempts;
    if (all.length === 3 && all.every((e: { state: string }) => e.state === "sent")) break;
    await Bun.sleep(450);
  }
  const rows = await inbox();
  assert.equal(rows.length, 4);
  const ids = new Set<string>();
  for (const row of rows) {
    assert(verifyEvent(hook.secret, row.timestamp, row.body, row.signature));
    assert(!verifyEvent(hook.secret, row.timestamp, `${row.body} `, row.signature));
    assert(!verifyEvent(hook.secret, row.timestamp, row.body, row.signature, Date.now() + 600000));
    const msg = JSON.parse(row.body);
    assert.equal(msg.app_id, appId);
    assert(!row.body.includes("@") && !row.body.includes("token"));
    ids.add(msg.id);
  }
  assert.equal(ids.size, 3);
  await owner.goto(`${origin}/developer`);
  const panel = owner.locator('[data-app="iOA native"]');
  await panel.getByText("Webhook 订阅").click();
  await panel.locator('[data-event="app.paused"]').waitFor();
  await panel.getByText("团队与转交").click();
  await panel.screenshot({ path: ".p3/webhooks.png" });
  console.log("PASS signed webhook delivery, idempotent retry, stale and altered body refused");
  await ok(owner, "team/offer", member);
  let previousReport: string | undefined;
  if (process.env.IOA_P6 === "1") {
    const myGrant = (await get(user, "me")).grants.find(
      (item: { revisionId: string }) => item.revisionId === native.id,
    );
    previousReport = (await ok(user, "me/reports", { grantId: myGrant.id, category: "spam" })).id;
    assert(previousReport);
    await ok(admin, "admin/quotas", {
      id: native.id,
      appId,
      environment: "production",
      version: 2,
      perMinute: 77,
      reason: "核实转交前配额",
    });
  }
  const pending = (await get(user, "team")).incoming[0];
  assert.equal((await post(user, "team/accept", pending)).status(), 403);
  if (process.env.IOA_P8 === "1") {
    const blocked = await post(user, "developer/archive", { appId });
    assert.equal(blocked.status(), 403);
    assert.equal((await blocked.json()).error, "mfa_required");
  }
  await enroll(user, required("DEMO_PASSWORD"));
  await ok(owner, "team/cancel", { id: pending.id, appId });
  assert.equal((await post(user, "team/accept", pending)).status(), 409);
  await ok(owner, "team/offer", member);
  const current = (await get(user, "team")).incoming[0];
  assert.equal((await post(user, "team/subscribe", { appId, endpoint })).status(), 404);
  if (process.env.IOA_P4 === "1") {
    await ok(owner, "team/invite", { ...member, role: "viewer" });
    await start();
    const cookie = (await user.context().cookies(origin))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const keys = await (await fetch(`${issuer}/jwks`)).json();
    const child = Bun.spawn(["timeout", "-k", "35", "310", "bash", "scripts/recovery-test.sh"], {
      stdin: "pipe",
      stdout: "inherit",
      stderr: "inherit",
    });
    child.stdin.write(
      `${JSON.stringify({ access: userAccess, revoked: done.json.access_token, cookie, keys })}\n`,
    );
    await child.stdin.end();
    assert.equal(await child.exited, 0, "cold recovery");
  }
  await ok(user, "team/accept", current);
  if (process.env.IOA_P9 === "1") {
    const { checkAccess } = await import("./p9");
    for (const p of [owner, user]) {
      await checkAccess(p, native.client, 404);
      const legacy = await get(p, "developer/stats");
      assert(!legacy.some((r: { name: string }) => r.name === "iOA native"));
    }
    console.log(
      "PASS P9 owner only, paused and transferred client hidden in trends and legacy stats",
    );
  }
  if (process.env.IOA_P4 === "1") {
    assert.equal(await traceStatus(owner), 404);
    assert.equal(await traceStatus(user), 404);
    console.log("PASS suspended and transferred application traces inaccessible");
  }
  assert.equal((await post(user, "team/accept", current)).status(), 409);
  assert.equal((await call("/me", userAccess)).status, 401);
  assert.equal((await post(owner, "developer/revisions", version)).status(), 404);
  assert.equal((await get(owner, "team")).hooks.length, 0);
  const next = await ok(user, "developer/revisions", version);
  await ok(user, "developer/submit", { appId, ...next });
  await ok(admin, "admin/reviews", { appId, ...next, decision: "approve", reason: "复核新主体" });
  assert.equal((await call("/me", userAccess)).status, 401);
  if (previousReport) {
    const decision = {
      id: previousReport,
      expected: "pending",
      action: "pause",
      reason: "历史版本不得暂停新主体",
    };
    assert.equal((await post(admin, "admin/reports", decision)).status(), 409);
    await ok(admin, "admin/reports", { ...decision, action: "dismiss" });
    const mine = await get(user, "me");
    const active = mine.versions.find((r: { id: string }) => r.id === next.id);
    assert(active.status === "active" && active.perMinute === null && active.quotaVersion === null);
    assert.equal(mine.applications.find((r: { id: string }) => r.id === appId).paused, false);
    console.log(
      "PASS previous report cannot pause new owner, closed without suspension, quota cleared on transfer",
    );
  }
  assert.equal((await inbox()).length, 4);
  assert.equal((await get(user, "team")).hooks.length, 0);
  console.log(
    "PASS MFA transfer cancel, accept, replay, old owner/credentials/hooks revoked, new owner reviewed",
  );
  if (process.env.IOA_P8 === "1") {
    await (await import("./p6")).waitForManagementWindow();
    await (await import("./p8")).publishing(owner, admin, user);
  }
  if (process.env.IOA_P9 === "1") {
    const duplicate = await create("machine", ["app:read"]);
    await (await import("./p9")).analytics(owner, user, machine.client, duplicate.client);
  }
  // operator-a 没有开发者资料。沿用本轮已验证会话，不给测试账号写入开发者资格。
  await (await import("./p6")).waitForManagementWindow();
  await admin.goto(`${origin}/developer`);
  await admin.getByRole("button", { name: "创建应用" }).waitFor();
  assert.equal(await admin.getByRole("heading", { name: "开发者申请" }).count(), 0);
  assert.deepEqual((await get(admin, "me")).profiles, []);
  const direct = await ok(admin, "developer/apps", { name: "管理员免申请演练" });
  const candidate = await ok(
    admin,
    "developer/revisions",
    draft(direct.id, "machine", ["app:read"]),
  );
  const values = { appId: direct.id, ...candidate };
  await ok(admin, "developer/submit", values);
  const ownQueue = await get(admin, "admin/reviews");
  assert(!ownQueue.applications.some((a: { id: string }) => a.id === direct.id));
  assert(!ownQueue.versions.some((v: { id: string }) => v.id === candidate.id));
  for (const decision of ["approve", "reject"])
    assert.equal(
      (await post(admin, "admin/reviews", { ...values, decision, reason: "禁止自审" })).status(),
      404,
    );
  await ok(owner, "admin/reviews", { ...values, decision: "approve", reason: "独立审核" });
  const mine = await get(admin, "me");
  assert.deepEqual(mine.profiles, []);
  const live = mine.versions.find((v: { id: string }) => v.id === candidate.id);
  assert(live?.clientId && live.status === "active");
  const delivery = await ok(admin, "developer/claim", values);
  const application = await createClient({
    issuer,
    clientId: live.clientId,
    clientSecret: delivery.secret,
  });
  const issuedByAdmin = await application.machine(["app:read"]);
  const summary = await application.read("app", issuedByAdmin.tokens.access_token);
  assert.equal(summary.publisher, "iOA");
  await application.revokeMachine(issuedByAdmin.tokens.access_token);
  console.log(
    "PASS admin direct creation, separate review and OAuth access without a developer row",
  );
} finally {
  await Promise.all(browser.contexts().map((c) => c.close()));
  await browser.close();
}
