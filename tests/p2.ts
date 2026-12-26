import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import type { Browser, Page } from "playwright";
import { origin, required } from "../packages/config";
import { compose, inbox, totp } from "./helpers";

export type OAuthTest = {
  authorize: () => string;
  consentHeading: string;
  grant: (page: Page) => Promise<{ access: string; refresh: () => Promise<Response> }>;
  summary: (token: string) => Promise<Response>;
};

async function checkMailQuality(admin: Page, sql: (text: string) => Promise<string>) {
  // 只在 P2 一次性数据库写入历史聚合样本，不建待发任务。保留样本参与后续备份恢复比对。
  assert.equal(process.env.IOA_P2, "1");
  assert.match(required("COMPOSE_PROJECT_NAME"), /^ioap0[a-f0-9]{10}$/);
  assert.equal(required("COMPOSE_FILE"), `${process.cwd()}/deploy/compose.p0.yaml`);
  await sql(`with samples as (
    insert into ioa_mail_attempt
      (id,route,outcome,job_id,recipient,receipt,domain_group,transport,created_at)
    select 'p2-quality-attempt-'||n,'brevo','sent','p2-quality-job-'||n,
      repeat('a',63)||n,repeat('b',63)||n,
      case when n<=5 then 'outlook' else 'gmail' end,'http',now()-interval '10 minutes'
    from generate_series(1,6) n
    returning id,route,recipient,receipt,created_at
  )
  insert into ioa_mail_feedback(route,recipient,receipt,kind,event_at)
  select route,recipient,receipt,case when id='p2-quality-attempt-5' then 'bounce' else 'delivered' end,
    created_at+interval '6 seconds' from samples`);

  // 复用已通过两步验证的管理员上下文，不改变原窗口的路由和视口。
  const mobile = await admin.context().newPage();
  try {
    mobile.setDefaultTimeout(8000);
    await mobile.setViewportSize({ width: 320, height: 740 });
    const [response] = await Promise.all([
      mobile.waitForResponse(`${origin}/api/v1/workspace/admin`),
      mobile.goto(`${origin}/admin`),
    ]);
    assert.equal(response.status(), 200);
    const { mailQuality } = (await response.json()).extra;
    const privateData = /@|p2-quality-|[a-f0-9]{64}|recipient|receipt|jobId|messageId|envelope/i;
    assert(Array.isArray(mailQuality) && !privateData.test(JSON.stringify(mailQuality)));
    const outlook = mailQuality.find((r) => r.group === "outlook" && r.provider === "brevo");
    assert(outlook && outlook.transport === "http");
    assert.deepEqual(
      [outlook.mature, outlook.delivered, outlook.fast, outlook.bounced, outlook.p95Seconds],
      [5, 4, 4, 1, 6],
    );
    assert.equal(outlook.score, 86);
    const panel = mobile.locator(".mail-quality");
    await panel.getByRole("heading", { name: "邮件投递质量" }).waitFor();
    await panel.getByText(/无法确认是否进入收件箱/).waitFor();
    const route = (name: string) =>
      panel
        .locator(".mail-group")
        .filter({ has: mobile.getByRole("heading", { name }) })
        .locator(".mail-route")
        .filter({ hasText: "Brevo" });
    await route("Gmail").locator("summary").filter({ hasText: "样本不足" }).waitFor();
    const row = route("Outlook");
    const summary = row.locator("summary");
    assert((await summary.innerText()).includes("86 分"));
    await summary.click();
    await row.locator("dl").waitFor();
    const value = (name: string) =>
      row
        .locator("dl > div")
        .filter({ has: mobile.getByText(name, { exact: true }) })
        .locator("dd")
        .innerText();
    assert.equal(await value("60 秒内接收"), "4");
    assert.equal(await value("硬退信"), "1");
    assert(!privateData.test(await panel.evaluate((el) => el.outerHTML)));
    assert(
      await panel.evaluate(
        (el) =>
          document.documentElement.scrollWidth <= innerWidth && el.scrollWidth <= el.clientWidth,
      ),
    );
    assert(
      await summary.evaluate((el) => {
        const provider = el.querySelector(".mail-provider");
        const metric = provider?.nextElementSibling;
        return (
          provider &&
          metric &&
          provider.getBoundingClientRect().bottom <= metric.getBoundingClientRect().top
        );
      }),
    );
    await panel.screenshot({ path: ".p2/mail-quality-mobile.png" });
    await summary.click();
    await row.locator("dl").waitFor({ state: "hidden" });
    console.log(
      "PASS mobile mail quality, per-domain score, details and redacted operations payload",
    );
  } finally {
    await mobile.close();
  }
}

// 在独立标签页重放本次配置，避免第二次启用导致密钥轮换。
// 无头 Chromium 请求打开外部程序后可能不再向该标签页分发输入事件。
async function checkHandoff(page: Page, uri: string) {
  const tab = await page.context().newPage();
  try {
    tab.setDefaultTimeout(8000);
    await tab.setViewportSize({ width: 390, height: 844 });
    await tab.route(`${origin}/api/auth/two-factor/enable`, (route) =>
      route.fulfill({ json: { totpURI: uri, backupCodes: [] } }),
    );
    await tab.goto(`${origin}/security`);
    const mfa = tab.locator("#mfa");
    await mfa.getByLabel("当前密码").fill("fixture");
    await mfa.getByRole("button", { name: "设置两步验证" }).click();
    const nav = await page.context().newCDPSession(tab);
    await nav.send("Page.enable");
    let opened = false;
    nav.on("Page.frameRequestedNavigation", (event) => {
      if (event.url === uri) opened = true;
    });
    await mfa.getByRole("button", { name: "打开验证器" }).click();
    await mfa.getByText(/如果没有跳转/).waitFor();
    assert(opened);
  } finally {
    await tab.close();
    await page.bringToFront();
  }
}

export async function acceptance(browser: Browser, admin: Page, dev: Page, oidc: OAuthTest) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  const js: string[] = [];
  p.on("pageerror", (e) => js.push(e.name));
  p.on("response", (r) => {
    if (r.status() >= 400) console.log("P2 HTTP", r.status(), new URL(r.url()).pathname);
  });
  const call = (page: Page, path: string, data: object) =>
    page.request.post(`${origin}/api/${path}`, { headers: { Origin: origin }, data });
  const post = (path: string, data: object) => call(p, path, data);
  const get = (path: string) => p.request.get(`${origin}/api/v1/${path}`);
  const button = (name: string) => p.getByRole("button", { name, exact: true });
  const check = async (name: string) => p.getByRole("heading", { name, exact: true }).waitFor();
  const shot = async (name: string) => {
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.screenshot({ path: `.p2/${name}.png`, fullPage: true });
  };
  const email = "reader@example.com";
  const password = randomBytes(20).toString("hex");
  const second = randomBytes(20).toString("hex");
  const login = async (password: string) => {
    const first = await post("auth/sign-in/email", { email, password });
    if (first.status() !== 429) return first;
    console.log("Observed login rate limit, waiting one full window");
    await Bun.sleep(61000);
    return post("auth/sign-in/email", { email, password });
  };
  const logout = () => post("auth/sign-out", {});
  const moderation = (action: string) =>
    call(admin, "v1/admin/moderate", { email, action, reason: "隔离演练" });
  const session = async () => (await get("me")).ok();
  const stats = await dev.request.get(`${origin}/api/v1/developer/stats`);
  assert(stats.ok());
  const rows = await stats.json();
  assert(rows.some((r: { calls: number }) => r.calls > 0));
  assert(!JSON.stringify(rows).includes("@"));
  await dev.goto(`${origin}/developer`);
  await dev.getByText("近 7 天调用").waitFor();
  const op = await admin.request.get(`${origin}/api/v1/admin/operations`);
  assert(op.ok());
  assert((await op.json()).recent.length);
  assert.equal((await dev.request.get(`${origin}/api/v1/admin/operations`)).status(), 403);
  assert.equal((await get("security")).status(), 401);
  const sql = (text: string) =>
    compose("exec", "-T", "postgres", "psql", "-U", "ioa", "-Atc", text);
  await checkMailQuality(admin, sql);
  process.env.IOA_REGISTRATION = "public";
  await compose("up", "-d", "--no-deps", "--wait", "api");
  assert.equal((await (await get("registration")).json()).open, true);
  console.log(
    "PASS scoped aggregated usage and private admin audit, switch to public registration",
  );
  await compose("stop", "-t", "4", "worker");
  assert.equal((await post("v1/register/send", { email })).status(), 200);
  assert.equal(
    (
      await sql(
        "select count(*) from ioa_outbox where kind='verify' and state='pending' and envelope is not null and envelope not like '%@%'",
      )
    ).trim(),
    "1",
  );
  await compose(
    "-f",
    required("COMPOSE_FILE"),
    "-f",
    "deploy/compose.fault.yaml",
    "up",
    "-d",
    "--no-deps",
    "--wait",
    "worker",
  );
  const retry =
    "select count(*) from ioa_outbox where kind='verify' and state='pending' and attempts>0 and envelope is not null";
  assert.equal((await sql(retry)).trim(), "1");
  const unavailable =
    "select count(*) from ioa_mail_attempt where route='smtp' and outcome='unavailable' and blocked_until is null";
  assert(Number((await sql(unavailable)).trim()) >= 1);
  console.log("PASS local SMTP connection refused; encrypted message scheduled for retry");
  await compose("up", "-d", "--no-deps", "--wait", "worker");
  const code = (await inbox(email, "verify")).match(/\d{8}/)?.[0];
  assert(code);
  assert.equal(
    (await post("v1/register/confirm", { email, password, code, name: "星河" })).status(),
    200,
  );
  const verified = await sql(`select count(*) from ioa_outbox o where o.kind='verify'
    and o.verified_at is not null and exists (select 1 from ioa_mail_attempt a
      where a.job_id=o.id and a.route='smtp' and a.outcome='unavailable')`);
  assert.equal(verified.trim(), "1");
  assert.equal((await login(password)).status(), 200);
  assert(await session());
  assert((await inbox(email, "security")).includes("新设备登录"));
  console.log("PASS worker offline, encrypted queued OTP delivered after restart, public signup");
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("WebAuthn.enable");
  const authenticator = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await p.goto(`${origin}/security`);
  await check("安全设置");
  const keyForm = p.locator("form").filter({ has: button("添加通行密钥") });
  await keyForm.getByLabel("设备名称").fill("验收设备");
  await keyForm.getByLabel("当前密码").fill(password);
  await button("添加通行密钥").click();
  await p.getByText("验收设备", { exact: true }).waitFor();
  await logout();
  await p.goto(oidc.authorize());
  await button("使用通行密钥登录").click();
  await check(oidc.consentHeading);
  assert(await session());
  const info = await (await get("security")).json();
  assert(info.keys[0].lastUsed);
  await p.goto(`${origin}/security`);
  await p.getByText("验收设备", { exact: true }).waitFor();
  await shot("security");
  await p.getByText("移除密钥", { exact: true }).click();
  const remove = p.locator("form").filter({ has: button("确认移除") });
  await remove.getByLabel("当前密码").fill(password);
  await button("确认移除").click();
  await p.getByText("验收设备", { exact: true }).waitFor({ state: "detached" });
  await cdp.send("WebAuthn.removeVirtualAuthenticator", {
    authenticatorId: authenticator.authenticatorId,
  });
  await cdp.detach();
  console.log("PASS Chromium virtual CTAP2 UV passkey enrollment, sign-in, last use and removal");
  const mfa = p.locator("#mfa");
  await p.setViewportSize({ width: 320, height: 740 });
  await mfa.getByLabel("当前密码").fill(password);
  const enabling = p.waitForResponse(`${origin}/api/auth/two-factor/enable`);
  await button("设置两步验证").click();
  const { totpURI: uri } = await (await enabling).json();
  const secret = new URL(uri).searchParams.get("secret");
  assert(secret);
  await button("打开验证器").waitFor();
  assert(!(await mfa.innerHTML()).includes(secret));
  assert.equal(await mfa.locator("[data-secret]").count(), 0);
  // 不向构建机的系统剪贴板写入测试凭据。
  await p.evaluate((expected) => {
    let first = true;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(text: string) {
          if (!first || text !== expected) throw new DOMException("NotAllowedError");
          first = false;
        },
      },
    });
  }, secret);
  await button("复制密钥").click();
  await mfa.getByText(/密钥已复制/).waitFor();
  await button("复制密钥").click();
  await mfa.getByText(/无法自动复制/).waitFor();
  assert((await mfa.locator('[data-secret="totp"]').innerText()) === secret);
  await p.evaluate(() => Reflect.deleteProperty(navigator, "clipboard"));
  await button("显示二维码").click();
  const qr = mfa.locator(".totp-qr svg");
  await qr.waitFor();
  assert((await qr.locator("path").count()) >= 2);
  assert(await qr.evaluate((el) => el.getBoundingClientRect().width >= 180));
  assert.equal(await mfa.locator("[data-secret]").count(), 0);
  assert(await mfa.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button("隐藏二维码").click();
  await qr.waitFor({ state: "detached", timeout: 1500 });
  await checkHandoff(p, uri);
  await mfa.getByLabel("动态码").fill(await totp(uri));
  await button("验证动态码").click();
  await mfa.getByText("已验证", { exact: true }).waitFor();
  assert.equal(await mfa.locator(".totp-setup").count(), 0);
  const key = await mfa.locator('[data-secret="backup"]').innerText();
  await button("已保存，隐藏恢复码").click();
  await mfa.locator('[data-secret="backup"]').waitFor({ state: "detached" });
  await p.setViewportSize({ width: 1280, height: 900 });
  console.log("PASS mobile TOTP handoff, copy, manual fallback, local QR and hidden secrets");
  await logout();
  await p.goto(oidc.authorize());
  await p.getByLabel("邮箱", { exact: true }).fill(email);
  await p.getByLabel("密码", { exact: true }).fill(password);
  await button("登录并继续").click();
  await check("两步验证");
  assert(!(await session()));
  await p.getByLabel("动态验证码").fill(await totp(uri));
  await button("验证登录").click();
  await check(oidc.consentHeading);
  const grant = await oidc.grant(p);
  assert.equal((await oidc.summary(grant.access)).status, 200);
  const foreign = await generateKeyPair("EdDSA");
  const unrelated = await new SignJWT({ scope: "account:read" })
    .setProtectedHeader({ alg: "EdDSA", kid: "unknown-test-key", typ: "at+jwt" })
    .setExpirationTime("1m")
    .sign(foreign.privateKey);
  assert.equal((await oidc.summary(unrelated)).status, 401);
  assert.equal((await oidc.summary(grant.access)).status, 200);
  console.log("PASS signed OAuth continuation after passkey and MFA, unknown signing key rejected");
  await logout();
  assert((await (await login(password)).json()).twoFactorRedirect);
  const backup = { code: key.split(" ")[0] };
  assert.equal((await post("auth/two-factor/verify-backup-code", backup)).status(), 200);
  await logout();
  assert((await (await login(password)).json()).twoFactorRedirect);
  assert(!(await post("auth/two-factor/verify-backup-code", backup)).ok());
  assert(!(await session()));
  assert((await post("auth/two-factor/verify-totp", { code: await totp(uri) })).ok());
  assert((await post("auth/two-factor/generate-backup-codes", { password })).ok());
  console.log("PASS TOTP login, one-time backup code, replay refusal, regeneration");
  const extracted = await post("v1/security/export", { password });
  assert.equal(extracted.status(), 200);
  const exported = await extracted.text();
  assert(
    exported.includes(email) &&
      !exported.includes(secret) &&
      !exported.includes(password) &&
      !exported.includes("backupCodes") &&
      !exported.includes("session_token"),
  );
  assert.equal((await post("v1/security/export", { password: second })).status(), 403);
  assert((await moderation("ban")).ok());
  assert(!(await session()));
  await login(password);
  assert(!(await session()));
  assert((await moderation("unban")).ok());
  assert.equal((await oidc.summary(grant.access)).status, 401);
  assert(!(await grant.refresh()).ok);
  console.log("PASS disabled grants and refresh remain invalid after unban");
  await p.goto(`${origin}/recover`);
  await p.getByLabel("邮箱").fill(email);
  await button("发送重设链接").click();
  await p.getByText(/如果邮箱已注册/).waitFor();
  const link = (await inbox(email, "recover")).split("\n").at(-1)?.trim();
  assert(link?.startsWith(`${origin}/recover#`));
  await p.goto(link ?? "");
  await p.reload();
  await p.getByLabel("新密码").fill(second);
  await button("更新密码").click();
  await p.getByText(/密码已更新/).waitFor();
  assert(!(await post("v1/recover/reset", { token: link?.split("#")[1], password })).ok());
  assert(!(await login(password)).ok());
  assert((await (await login(second)).json()).twoFactorRedirect);
  assert((await post("auth/two-factor/verify-totp", { code: await totp(uri) })).ok());
  console.log(
    "PASS authenticated export, ban and unban, single-use password recovery preserving MFA",
  );
  const closingGrant = await oidc.grant(p);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.emulateMedia({ colorScheme: "dark" });
  await p.goto(`${origin}/security`);
  await check("安全设置");
  await shot("security-mobile");
  const close = () => post("v1/security/close", { password: second, confirm: email });
  assert((await close()).ok());
  assert(!(await session()));
  assert((await moderation("restore")).ok());
  assert.equal((await oidc.summary(closingGrant.access)).status, 401);
  assert(!(await closingGrant.refresh()).ok);
  assert((await (await login(second)).json()).twoFactorRedirect);
  assert((await post("auth/two-factor/verify-totp", { code: await totp(uri) })).ok());
  assert((await close()).ok());
  assert(!(await session()));
  await sql("update ioa_hold set erase_at=now()-interval '1 minute' where kind='closing'");
  await compose("restart", "worker");
  for (let i = 0; i < 18; i++) {
    if ((await sql("select count(*) from ioa_hold where kind='erased'")).trim() === "1") break;
    await Bun.sleep(600);
  }
  assert.equal((await sql("select count(*) from ioa_hold where kind='erased'")).trim(), "1");
  assert.equal(
    (await sql("select count(*) from \"user\" where email='reader@example.com'")).trim(),
    "0",
  );
  assert.deepEqual(js, []);
  const burst = await Promise.all(
    Array.from({ length: 24 }, () =>
      post("auth/sign-in/email", {
        email: "traveler@example.com",
        password: required("DEMO_PASSWORD"),
      }),
    ),
  );
  assert(burst.every((r) => [200, 429].includes(r.status())));
  assert(burst.some((r) => r.status() === 429 && r.headers()["retry-after"] === "2"));
  console.log(
    "PASS 24 concurrent password requests, limited",
    burst.filter((r) => r.status() === 429).length,
  );
  await ctx.close();
  if (process.env.IOA_P7 === "1") await (await import("./p7")).accountTests(browser, oidc);
  console.log(
    "PASS closure, lockout, restoration during grace period, accelerated expiry and identity erasure",
  );
}
