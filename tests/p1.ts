import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { type BrowserContext, chromium, type Locator, type Page } from "playwright";
import type { Snapshot } from "../apps/api/management";
import { hash } from "../packages/auth/review";
import { origin, required, resource } from "../packages/config";
import { compose, enroll, inbox, totp } from "./helpers";

const demo = required("DEMO_ORIGIN");
const issuer = `${origin}/api/auth`;
const email = "builder@example.com";
const password = randomBytes(24).toString("hex");
const name = "星图日历";
const scopes = ["openid", "profile", "offline_access", "account:read"];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ["--no-proxy-server"],
});
const issues: string[] = [];
const create = async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 890 } });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => issues.push(e.name));
  page.on("response", (r) => {
    if (r.status() >= 400) console.log("HTTP", r.status(), new URL(r.url()).pathname);
  });
  return page;
};
const button = (p: Page | Locator, title: string) =>
  p.getByRole("button", { name: title, exact: true }).click();
const heading = (p: Page, title: string) =>
  p.getByRole("heading", { name: title, exact: true }).waitFor();
const fill = (p: Page | Locator, label: string, value: string) =>
  p.getByLabel(label, { exact: true }).fill(value);
const view = async (p: Page, path: string) => {
  await p.goto(origin + path);
  await p.locator(".workspace").waitFor();
};
const shot = async (p: Page, file: string) => {
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await p.screenshot({ path: `.p1/${file}.png`, fullPage: true });
};
const post = (p: Page, path: string, data: Record<string, unknown>) =>
  p.request.post(`${origin}/api/${path}`, { headers: { Origin: origin }, data });
async function login(p: Page, email: string, password: string) {
  const r = await post(p, "auth/sign-in/email", { email, password });
  assert.equal(r.status(), 200);
}
async function snapshot(p: Page): Promise<Snapshot> {
  const r = await p.request.get(`${origin}/api/v1/me`);
  assert.equal(r.status(), 200);
  return r.json();
}
const authUrl = (client: string, env: string, requested = scopes) => {
  const verifier = randomBytes(32).toString("base64url");
  const redirect = env === "web" ? "https://client.test/return" : `${demo}/${env}/callback`;
  const url = new URL(`${issuer}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client,
    state: crypto.randomUUID(),
    nonce: crypto.randomUUID(),
    resource,
    scope: requested.join(" "),
    redirect_uri: redirect,
    prompt: "consent",
    code_challenge_method: "S256",
    code_challenge: Buffer.from(hash(verifier), "hex").toString("base64url"),
  }).toString();
  return { url, redirect, verifier };
};
const request = (ctx: BrowserContext, url: URL) => ctx.request.get(url.href, { maxRedirects: 0 });
async function codeFor(p: Page, client: string, env: string, requested = scopes) {
  const { url, redirect, verifier } = authUrl(client, env, requested);
  const response = await request(p.context(), url);
  assert(
    [302, 303, 307].includes(response.status()),
    `expected consent redirect, got ${response.status()}`,
  );
  const next = new URL(response.headers().location ?? "", origin);
  assert.equal(next.pathname, "/consent");
  const r = await post(p, "auth/oauth2/consent", {
    accept: true,
    oauth_query: next.search.slice(1),
  });
  assert.equal(r.status(), 200);
  const result = await r.json();
  const target = new URL(result.redirect_uri ?? result.url ?? result.redirectURI);
  assert.equal(target.origin + target.pathname, redirect);
  const code = target.searchParams.get("code");
  assert(code);
  return {
    grant_type: "authorization_code",
    client_id: client,
    code,
    resource,
    redirect_uri: redirect,
    code_verifier: verifier,
  };
}
const exchange = (form: Record<string, string>) =>
  fetch(`${issuer}/oauth2/token`, { method: "POST", body: new URLSearchParams(form) });
const summary = (token: string) =>
  fetch(`${resource}/me`, { headers: { Authorization: `Bearer ${token}` } });
async function tokens(p: Page, client: string, env: string, requested = scopes) {
  const form = await codeFor(p, client, env, requested);
  const r = await exchange(form);
  assert.equal(r.status, 200);
  const data = await r.json();
  assert(data.access_token);
  if (!requested.includes("offline_access")) assert.equal((await exchange(form)).status, 400);
  else assert(data.refresh_token);
  return {
    access: data.access_token as string,
    refresh: async () => {
      const res = await exchange({
        client_id: client,
        grant_type: "refresh_token",
        resource,
        refresh_token: data.refresh_token,
      });
      if (res.ok) {
        const rotated = await res.json();
        assert(rotated.refresh_token && rotated.refresh_token !== data.refresh_token);
        data.refresh_token = rotated.refresh_token;
      }
      return res;
    },
  };
}
let child: ReturnType<typeof Bun.spawn> | undefined;
const dev = await create();
const admin = await create();
const member = await create();
try {
  assert.equal(
    (await post(dev, "v1/register/send", { email: "outside@example.com" })).status(),
    403,
  );
  await dev.goto(`${origin}/register`);
  await fill(dev, "邮箱", email);
  await button(dev, "获取验证码");
  await dev.locator("#code").waitFor();
  const code = (await inbox(email, "verify")).match(/\d{8}/)?.[0] ?? "";
  assert(/^\d{8}$/.test(code));
  await fill(dev, "验证码", code);
  await fill(dev, "昵称", "小星");
  await fill(dev, "密码", password);
  await button(dev, "验证并注册");
  await heading(dev, "账号已创建");
  assert.equal(
    (await post(dev, "v1/register/confirm", { email, name: "小星", code, password })).status(),
    400,
  );
  await dev.getByRole("link", { name: "返回登录" }).click();
  await fill(dev, "邮箱", email);
  await dev.locator("#password").fill(password);
  await button(dev, "登录并继续");
  await heading(dev, "已登录");
  await dev.getByRole("link", { name: "进入账号中心" }).click();
  await heading(dev, "账号中心");
  await fill(dev, "昵称", "星图作者");
  await button(dev, "保存昵称");
  await dev.getByText("已完成", { exact: true }).waitFor();
  assert.equal((await snapshot(dev)).me.name, "星图作者");
  const second = await create();
  await login(second, email, password);
  const other = (await snapshot(dev)).devices.find((d) => !d.current);
  assert(other);
  await dev.reload();
  await button(dev, "退出此设备");
  await dev.getByRole("button", { name: "退出此设备" }).waitFor({ state: "detached" });
  assert.equal((await second.request.get(`${origin}/api/v1/me`)).status(), 401);
  assert.equal((await snapshot(dev)).devices.length, 1);
  await second.context().close();
  console.log("PASS second device signed out, current session retained");
  await login(admin, "operator-a@example.com", required("REVIEW_PASSWORD"));
  assert.equal((await admin.request.get(`${origin}/api/v1/admin/reviews`)).status(), 403);
  const enrollment = await enroll(admin, required("REVIEW_PASSWORD"));
  const cdp = await admin.context().newCDPSession(admin);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await view(admin, "/security");
  const key = admin.locator("form").filter({ hasText: "添加通行密钥" });
  await fill(key, "设备名称", "管理设备");
  await fill(key, "当前密码", required("REVIEW_PASSWORD"));
  await button(admin, "添加通行密钥");
  await admin.getByText("管理设备", { exact: true }).waitFor();
  assert((await post(admin, "auth/sign-out", {})).ok());
  await admin.goto(`${origin}/admin`);
  await admin.waitForURL(`${origin}/login#admin`);
  const factorRequests: string[] = [];
  let documents = 0;
  const monitor = (request: import("playwright").Request) => {
    const path = new URL(request.url()).pathname;
    if (request.resourceType() === "document") documents++;
    if (path === "/mfa" || path.startsWith("/api/auth/two-factor/")) factorRequests.push(path);
  };
  admin.on("request", monitor);
  await button(admin, "使用通行密钥登录");
  await admin.waitForURL(`${origin}/admin`);
  await admin.getByText("当前没有待审核的开发者。").waitFor();
  assert.equal(documents, 0, "passkey sign-in should not reload the document");
  assert.equal((await admin.request.get(`${origin}/api/v1/admin/reviews`)).status(), 200);
  assert.deepEqual(factorRequests, []);
  console.log("PASS admin passkey enters dashboard without a second prompt");
  await login(member, "traveler@example.com", required("DEMO_PASSWORD"));
  assert.equal((await post(dev, "v1/admin/developers", { reason: "test" })).status(), 403);
  assert.equal((await post(dev, "v1/developer/apps", { name })).status(), 403);
  assert.equal(
    (await dev.request.post(`${origin}/api/v1/developer/apply`, { data: {} })).status(),
    403,
  );
  for (const path of [
    "oauth2/register",
    "oauth2/create-client",
    "oauth2/update-client",
    "oauth2/delete-client",
    "oauth2/rotate-client-secret",
    "admin/oauth2/create-client",
    "sign-up/email",
  ])
    assert.equal((await post(admin, `auth/${path}`, {})).status(), 404);
  console.log(
    "PASS invite-only signup, private mailbox, OTP replay denied, profile edit, Origin and role checks, provider allowlist",
  );
  await view(dev, "/developer");
  await fill(dev, "开发者名称", "星图工作室");
  await button(dev, "提交申请");
  await dev.getByText("审核中", { exact: false }).waitFor();
  const { session: loginSession } = await (await admin.request.get(`${issuer}/get-session`)).json();
  assert(loginSession.id);
  const sid = hash(loginSession.id);
  const sql = (text: string) =>
    compose("exec", "-T", "postgres", "psql", "-U", "ioa", "-v", "ON_ERROR_STOP=1", "-Atc", text);
  // 隔离库模拟两天前的登录。既不需要 Valkey 短时标记，也不应因会话年龄阻止操作。
  const match = (field: string) => `encode(sha256(convert_to(${field},'UTF8')),'hex')='${sid}'`;
  const age = "now()-interval '2 days'";
  await sql(`update session set created_at=${age} where ${match("id")};
    update ioa_staff_session set created_at=${age} where ${match("session_id")}`);
  assert.equal(
    Number(await compose("exec", "-T", "valkey", "valkey-cli", "EXISTS", `ioa:mfa:${sid}`)),
    0,
  );
  const state = await (await admin.request.get(`${origin}/api/v1/security`)).json();
  assert.equal(state.confirmed, true);
  assert.equal(state.staffVerified, true);
  assert.equal((await post(admin, "v1/security/export", { password: "incorrect" })).status(), 403);
  assert.equal(
    (await post(admin, "v1/security/export", { password: required("REVIEW_PASSWORD") })).status(),
    200,
  );
  assert.equal(
    (
      await admin.request.get(`${issuer}/passkey/generate-register-options`, {
        headers: { Origin: origin, "X-IOA-Intent": "webauthn" },
      })
    ).status(),
    200,
  );
  assert.deepEqual(factorRequests, []);
  admin.off("request", monitor);
  await view(admin, "/admin");
  await fill(admin.locator(".sheet").first(), "审核意见", "身份已核对");
  await button(admin, "通过");
  await admin.getByText("当前没有待审核的开发者。").waitFor();
  assert.equal((await post(admin, "auth/sign-out", {})).status(), 200);
  const remaining = await sql(
    `select count(*) from ioa_staff_session where ${match("session_id")}`,
  );
  assert.equal(remaining.trim(), "0");
  assert.equal((await admin.request.get(`${origin}/api/v1/admin/reviews`)).status(), 401);
  await login(admin, "operator-a@example.com", required("REVIEW_PASSWORD"));
  assert.equal((await admin.request.get(`${origin}/api/v1/admin/reviews`)).status(), 401);
  assert.equal(await (await admin.request.get(`${issuer}/get-session`)).json(), null);
  const verified = await post(admin, "auth/two-factor/verify-totp", {
    code: await totp(enrollment.totpURI),
  });
  assert.equal(verified.status(), 200);
  await view(admin, "/admin");
  console.log(
    "PASS aged admin read, review and password-protected export, logout clears proof, password still requires TOTP",
  );
  await dev.reload();
  await fill(dev, "应用名称", name);
  await button(dev, "创建应用");
  const card = (p: Page) => p.locator(`[data-app="${name}"]`);
  await card(dev).waitFor();
  const app = (await snapshot(dev)).applications[0];
  assert(app);
  const appId = app.id;
  assert.equal((await snapshot(member)).applications.length, 0);
  assert.equal((await post(member, "v1/developer/testers", { appId, email })).status(), 403);
  await card(dev).getByText("申请新版本").click();
  const editor = card(dev).locator("form").filter({ hasText: "保存版本" });
  for (const s of scopes.slice(1)) await editor.getByLabel(s, { exact: true }).check();
  const version = (p: Page, env: string, state: string) =>
    card(p).locator(`[data-version="${env}"][data-status="${state}"]`);
  async function approve(env: string, reject = false) {
    await editor.locator("select[name=environment]").selectOption(env);
    await fill(editor, "权限用途", reject ? "用途待补充" : "展示昵称并在后台同步账号摘要");
    await button(editor, "保存版本");
    await button(version(dev, env, "draft"), "提交审核");
    await version(dev, env, "pending").waitFor();
    const v = (await snapshot(dev)).versions.find((v) => v.status === "pending");
    assert(v && !v.clientId);
    const retry = { appId, id: v.id, decision: "approve", reason: "核实用途", digest: v.digest };
    assert.equal(
      (await post(admin, "v1/admin/reviews", { ...retry, digest: "stale" })).status(),
      409,
    );
    await view(admin, "/admin");
    const pending = version(admin, env, "pending");
    await fill(pending, "审核意见", reject ? "请补充数据用途" : "核实回调与用途");
    if (env === "production") await shot(admin, "review");
    await button(pending, reject ? "驳回" : "通过");
    await version(admin, env, reject ? "rejected" : "active").waitFor();
    assert.equal((await post(admin, "v1/admin/reviews", retry)).status(), 409);
    await dev.reload();
    await version(dev, env, reject ? "rejected" : "active").waitFor();
    await card(dev).getByText("申请新版本").click();
    for (const s of scopes.slice(1)) await editor.getByLabel(s, { exact: true }).check();
  }
  await approve("test", true);
  await approve("test");
  await approve("production");
  const versions = (await snapshot(dev)).versions;
  const id = (env: string) =>
    versions.find((v) => v.environment === env && v.status === "active")?.clientId;
  const test = id("test"),
    live = id("production");
  assert(test && live && live !== test);
  await card(dev).getByText("申请新版本").click();
  await shot(dev, "developer");
  console.log(
    "PASS developer approval, immutable digest, rejection and resubmission, stale/repeated decisions denied, separate clients",
  );
  const testUrl = authUrl(test, "test").url;
  assert.equal((await request(member.context(), testUrl)).status(), 403);
  const wrong = authUrl(live, "test").url;
  const refused = await request(member.context(), wrong);
  assert.equal(refused.status(), 400);
  assert(!refused.headers().location);
  assert.equal(
    (
      await request(member.context(), authUrl(live, "production", ["openid", "email"]).url)
    ).status(),
    400,
  );
  const tester = (remove = false) =>
    post(dev, "v1/developer/testers", { appId, email: "traveler@example.com", remove });
  assert.equal((await tester()).status(), 200);
  const pendingCode = await codeFor(member, test, "test");
  assert.equal((await tester(true)).status(), 200);
  assert.equal((await exchange(pendingCode)).status, 400);
  const sandbox = await tokens(dev, test, "test");
  assert.equal((await summary(sandbox.access)).status, 200);
  console.log(
    "PASS test membership checked at authorization and exchange, invalid callback and excess scopes denied",
  );
  const limited = await tokens(member, live, "production", ["openid", "profile"]);
  assert.equal((await summary(limited.access)).status, 403);
  assert.equal((await member.request.get(`${resource}/me`)).status(), 401);
  const badProof = await codeFor(member, live, "production");
  assert.equal((await exchange({ ...badProof, code_verifier: "z".repeat(43) })).status, 400);
  const full = await tokens(member, live, "production");
  const me = await summary(full.access);
  assert.equal(me.status, 200);
  assert.deepEqual(Object.keys(await me.json()).sort(), ["image", "name", "sub"]);
  console.log(
    "PASS missing scope 403, cookie-only 401, PKCE mismatch and replay refused, account:read minimal response",
  );
  child = Bun.spawn(["bun", "dist/client.js"], {
    env: {
      PATH: process.env.PATH,
      IOA_ORIGIN: origin,
      DEMO_ORIGIN: demo,
      DEMO_ENV: "production",
      CLIENT_ID: live,
      NO_PROXY: "*",
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  for (let i = 0; i < 35; i++) {
    if (
      await fetch(demo)
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await Bun.sleep(180);
  }
  await member.goto(`${demo}/start`);
  await heading(member, `${name} 请求访问`);
  await button(member, "拒绝");
  await heading(member, "已拒绝授权");
  await member.goto(`${demo}/start`);
  await member.getByRole("checkbox", { name: "在你离开后保持连接" }).uncheck();
  await member.getByRole("checkbox", { name: "读取账号摘要" }).uncheck();
  await button(member, "允许访问");
  await heading(member, "已连接 iOA");
  await member.getByText("未授权读取账号摘要。").waitFor();
  await member.getByText("未授权离线刷新。").waitFor();
  const narrowed = (await snapshot(member)).grants.find((g) => g.name === name);
  assert.deepEqual(narrowed?.scopes, ["openid", "profile"]);
  assert.equal((await summary(full.access)).status, 401);
  console.log("PASS optional scopes unchecked, reduced grant enforced by Orbit and resource");
  await member.goto(`${demo}/start`);
  await button(member, "切换账号");
  await heading(member, "登录 iOA");
  await fill(member, "邮箱", "traveler@example.com");
  await member.locator("#password").fill(required("DEMO_PASSWORD"));
  await button(member, "登录并继续");
  await heading(member, `${name} 请求访问`);
  await member.getByText("读取账号摘要").waitFor();
  await shot(member, "consent");
  await button(member, "允许访问");
  await heading(member, "已连接 iOA");
  await button(member, "读取账号摘要");
  await heading(member, "账号摘要已读取");
  await member.getByText("昵称 · traveler").waitFor();
  await shot(member, "orbit");
  console.log(
    "PASS Orbit using independently approved client, deny, switch session, authorize and call API",
  );
  assert.equal((await summary(full.access)).status, 401);
  assert.equal((await full.refresh()).status, 400);
  const active = await tokens(member, live, "production");
  const inFlight = await codeFor(member, live, "production");
  async function toggle(pause: boolean) {
    const panel = card(admin);
    await panel.getByText(pause ? "暂停应用" : "恢复应用", { exact: true }).click();
    await fill(panel, "操作原因", pause ? "暂停联调" : "复核通过");
    await button(panel, pause ? "确认暂停" : "确认恢复");
    await panel.getByText(pause ? "恢复应用" : "暂停应用", { exact: true }).waitFor();
  }
  await toggle(true);
  assert.equal((await summary(active.access)).status, 401);
  assert.equal((await active.refresh()).status, 400);
  assert.equal((await request(member.context(), authUrl(live, "production").url)).status(), 400);
  assert.equal((await exchange(inFlight)).status, 400);
  await toggle(false);
  assert.equal((await summary(active.access)).status, 200);
  assert.equal((await active.refresh()).status, 200);
  const own = await tokens(dev, live, "production");
  const grant = (await snapshot(member)).grants.find((g) => g.name === name);
  assert(grant);
  assert.equal((await post(dev, "v1/me/grants", { id: grant.id })).status(), 404);
  await member.setViewportSize({ width: 390, height: 844 });
  await view(member, "/account");
  await shot(member, "account-mobile");
  member.once("dialog", (d) => d.accept());
  await button(member.locator(".entry").filter({ hasText: name }), "撤销授权");
  await member.locator(".entry").filter({ hasText: name }).waitFor({ state: "detached" });
  assert.equal((await summary(active.access)).status, 401);
  assert.equal((await active.refresh()).status, 400);
  assert.equal((await summary(own.access)).status, 200);
  assert.equal((await summary(sandbox.access)).status, 200);
  assert.equal((await snapshot(member)).me.email, "traveler@example.com");
  const again = await tokens(member, live, "production");
  assert.equal((await summary(again.access)).status, 200);
  assert.equal((await summary(active.access)).status, 401);
  assert.equal((await exchange(inFlight)).status, 400);
  assert.equal((await active.refresh()).status, 400);
  const owner = await create();
  await login(owner, "operator-b@example.com", required("WEB_OWNER_PASSWORD"));
  const web = (await snapshot(owner)).versions.find(
    (v) => v.kind === "web" && v.status === "active",
  );
  assert(web?.clientId);
  const claim = { id: web.id, appId: web.appId };
  assert.equal((await post(owner, "v1/developer/claim", claim)).status(), 403);
  await enroll(owner, required("WEB_OWNER_PASSWORD"));
  const claimed = await post(owner, "v1/developer/claim", claim);
  assert.equal(claimed.status(), 200);
  const secret = (await claimed.json()).secret;
  assert(typeof secret === "string" && secret);
  assert.equal((await post(owner, "v1/developer/claim", claim)).status(), 409);
  const webCode = () => codeFor(member, web.clientId ?? "", "web", ["openid", "account:read"]);
  const without = await exchange(await webCode());
  assert([400, 401].includes(without.status));
  const signed = await exchange({ ...(await webCode()), client_secret: secret });
  assert.equal(signed.status, 200);
  const credentials = await signed.json();
  assert(!credentials.refresh_token);
  assert.equal((await summary(credentials.access_token)).status, 200);
  console.log(
    "PASS confidential client: owner claim once, secret required, PKCE code exchange and API",
  );
  for (const env of ["test", "production"]) {
    const counters = (
      await compose(
        "exec",
        "-T",
        "valkey",
        "valkey-cli",
        "--scan",
        "--pattern",
        `ioa:rate:account-${env}:*`,
      )
    ).trim();
    assert(counters);
    console.log("PASS Valkey API quota", env, counters.split("\n").length);
  }
  if (process.env.IOA_P2 === "1")
    await (await import("./p2")).acceptance(browser, admin, dev, {
      authorize: () => authUrl(live, "production").url.href,
      consentHeading: `${name} 请求访问`,
      grant: (page) => tokens(page, live, "production"),
      summary,
    });
  await view(member, "/docs");
  await shot(member, "docs-mobile");
  assert.deepEqual(issues, []);
  console.log(
    "PASS pause stops authorization, code, refresh and API; resume, user revocation, unrelated grants and session retained, old JWT still invalid after regrant",
  );
} finally {
  if (child) {
    child.kill();
    await child.exited;
  }
  await Promise.all(browser.contexts().map((c) => c.close()));
  assert.equal(browser.contexts().length, 0);
  await browser.close();
}
