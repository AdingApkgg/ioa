import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import type { Browser, Page } from "playwright";
import { origin } from "../packages/config";
import { compose, enroll, inbox } from "./helpers";
import type { OAuthTest } from "./p2";

const post = (p: Page, path: string, data: object) =>
  p.request.post(`${origin}/api/${path}`, { headers: { Origin: origin }, data });
const login = (p: Page, email: string, password: string) =>
  post(p, "auth/sign-in/email", { email, password });
const me = (p: Page) => p.request.get(`${origin}/api/v1/me`);
const identity = async (p: Page) =>
  (await (await p.request.get(`${origin}/api/auth/get-session`)).json()).user;
const sql = (text: string) =>
  compose("exec", "-T", "postgres", "psql", "-U", "ioa", "-v", "ON_ERROR_STOP=1", "-Atc", text);
async function otp(email: string, kind: string) {
  const value = (await inbox(email, kind)).match(/\d{8}/)?.[0];
  assert(value);
  return value;
}
async function register(p: Page, email: string, password: string) {
  assert.equal((await post(p, "v1/register/send", { email })).status(), 200);
  const code = await otp(email, "verify");
  assert.equal(
    (await post(p, "v1/register/confirm", { email, password, code, name: "流星" })).status(),
    200,
  );
  assert.equal((await login(p, email, password)).status(), 200);
}
async function recovery(p: Page, email: string, prev?: string) {
  assert.equal((await post(p, "v1/recover/request", { email })).status(), 200);
  for (let i = 0; i < 40; i++) {
    const token = (await inbox(email, "recover")).split("#")[1]?.trim();
    if (token && token !== prev) return token;
    await Bun.sleep(250);
  }
  throw Error("missing new recovery link");
}
async function notice(email: string, part: string) {
  for (let i = 0; i < 40; i++) {
    if ((await inbox(email, "security")).includes(part)) return;
    await Bun.sleep(250);
  }
  throw Error("missing change notification");
}

async function rejectedChanges(browser: Browser, mode: "incorrect" | "expired" | "taken") {
  const p = await browser.newPage();
  try {
    const before = `${mode}@example.com`;
    const email = mode === "taken" ? "builder@example.com" : `target-${mode}@example.com`;
    const password = randomBytes(20).toString("hex");
    await register(p, before, password);
    const request = await post(p, "v1/security/email-start", { password, email });
    assert.equal(request.status(), 200);
    const { id } = await request.json();
    const oldCode = await otp(before, "email-old");
    const newCode = await otp(email, "email-new");
    const confirm = (a: string, b: string) =>
      post(p, "v1/security/email-confirm", { id, oldCode: a, newCode: b, email });
    if (mode === "incorrect") {
      assert.equal((await confirm(newCode, oldCode)).status(), 400);
    } else if (mode === "expired") {
      assert.match(
        await sql(
          "update ioa_challenge set expires=now()-interval '1 minute' where address like 'ioa:change:%'",
        ),
        /UPDATE 1/,
      );
    }
    if (mode === "taken") {
      const attempts = await Promise.all([confirm(oldCode, newCode), confirm(oldCode, newCode)]);
      assert.deepEqual(attempts.map((result) => result.status()).sort(), [400, 409]);
    } else assert.equal((await confirm(oldCode, newCode)).status(), 400);
    assert.equal((await identity(p)).email, before);
    if (mode === "taken") {
      assert.equal(
        (await sql(`select count(*) from "user" where email='builder@example.com'`)).trim(),
        "1",
      );
      assert.match(
        await sql(
          `update session set created_at=now()-interval '12 minutes' where user_id=(select id from "user" where email='taken@example.com')`,
        ),
        /UPDATE 1/,
      );
      const newPassword = randomBytes(20).toString("hex");
      assert.equal(
        (await post(p, "v1/security/password", { password: "incorrect", newPassword })).status(),
        403,
      );
      assert.equal(
        (await post(p, "v1/security/password", { password, newPassword })).status(),
        200,
      );
      assert.equal((await p.request.get(`${origin}/api/v1/me`)).status(), 401);
      console.log(
        "PASS old session can change password with the correct current password, then revoked",
      );
    }
    console.log("PASS P7 rejected email change", mode, "and retained original account");
  } finally {
    await p.close();
  }
}

async function aliasTests(browser: Browser) {
  // P7 的换绑回归已接近同源登录上限，等隔离环境原有窗口自然结束。
  console.log("Waiting for the previous password login window before alias tests");
  await Bun.sleep(61_000);
  const p = await browser.newPage({ viewport: { width: 360, height: 820 } });
  const visitor = await browser.newPage();
  p.setDefaultTimeout(10000);
  const email = "primary@example.com";
  const alias = "alternate@example.com";
  const password = randomBytes(20).toString("hex");
  const overview = async () => (await p.request.get(`${origin}/api/v1/security`)).json();
  const call = (action: string, data: object) => post(p, `v1/security/${action}`, data);
  try {
    await register(p, email, password);
    const original = await identity(p);
    const factors = await enroll(p, password);
    await p.goto(`${origin}/security`);
    const panel = p.locator("#aliases");
    await panel.getByText("添加备用邮箱", { exact: true }).click();
    await panel.getByLabel("备用邮箱地址").fill(alias.toUpperCase());
    await panel.getByLabel("当前密码").fill(password);
    const started = p.waitForResponse((r) => r.url().endsWith("/security/alias-start"));
    await panel.getByRole("button", { name: "向两个邮箱发送验证码" }).click();
    const res = await started;
    assert.equal(res.status(), 200);
    const { id } = await res.json();
    const oldCode = await otp(email, "email-old");
    const newCode = await otp(alias, "email-new");
    const proof = { id, email: alias, oldCode, newCode };
    assert.equal((await call("email-confirm", proof)).status(), 400);
    await panel.getByLabel(/主邮箱验证码/).fill(oldCode);
    await panel.getByLabel(/备用邮箱验证码/).fill(newCode);
    await panel.getByRole("button", { name: "确认添加", exact: true }).click();
    const remove = panel.getByRole("button", { name: "移除", exact: true });
    await remove.waitFor();
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.equal((await call("alias-confirm", proof)).status(), 400);
    const state = await overview();
    assert.deepEqual(state.aliases, [alias]);
    assert.equal((await identity(p)).email, email);
    assert.equal((await post(visitor, "v1/register/send", { email: alias })).status(), 200);
    const code = await otp(alias, "verify");
    assert.equal(
      (
        await post(visitor, "v1/register/confirm", {
          email: alias,
          code,
          password,
          name: "Duplicate",
        })
      ).status(),
      409,
    );
    const response = await login(visitor, alias.toUpperCase(), password);
    assert.equal(state.aliasLogin, true);
    assert.equal(state.recoveryEmail, email);
    assert.equal(state.notificationEmail, email);
    if (state.aliasLogin) {
      assert.equal((await response.json()).twoFactorRedirect, true);
      assert.equal(
        (
          await post(visitor, "auth/two-factor/verify-backup-code", {
            code: factors.backupCodes[0],
          })
        ).status(),
        200,
      );
      const linked = await identity(visitor);
      assert(linked.id === original.id && linked.email === email && linked.emailVerified);
    } else assert.equal(response.status(), 401);
    await panel.locator('select[name="recoveryEmail"]').selectOption(alias);
    await panel.locator('select[name="notificationEmail"]').selectOption(alias);
    await panel.locator("#alias-settings-password").fill(password);
    await panel.getByRole("button", { name: "保存收件设置", exact: true }).click();
    await panel.getByText("已保存收件设置。", { exact: true }).waitFor();
    const saved = await overview();
    assert(saved.recoveryEmail === alias && saved.notificationEmail === alias);
    await notice(alias, "已更新找回密码");
    assert.equal((await post(p, "v1/recover/request", { email })).status(), 200);
    const reset = (await inbox(alias, "recover")).split("#")[1]?.trim();
    assert(reset);
    await remove.click();
    await panel.getByLabel("当前密码").fill(password);
    await panel.getByRole("button", { name: "确认移除", exact: true }).click();
    await remove.waitFor({ state: "detached" });
    const resetState = await overview();
    assert.deepEqual(resetState.aliases, []);
    assert(resetState.recoveryEmail === email && resetState.notificationEmail === email);
    assert.equal(
      (await post(visitor, "v1/recover/reset", { token: reset, password })).status(),
      400,
    );
    assert.equal((await identity(p)).id, original.id);
    await visitor.context().clearCookies();
    assert.equal((await login(visitor, alias, password)).status(), 401);
    console.log(
      "PASS email alias verification, purpose, replay, uniqueness, MFA, mobile UI and removal",
    );
  } finally {
    await Promise.all([p.context().close(), visitor.context().close()]);
  }
}

export async function accountTests(browser: Browser, oidc: OAuthTest) {
  // 与 P2 的 24 路并发登录使用同一来源，等待完整限流窗口，保留真实计数。
  console.log("P7 waiting for the previous login burst window");
  await Bun.sleep(61_000);
  const p = await browser.newPage({ viewport: { width: 1280, height: 920 } });
  const other = await browser.newPage();
  const pending = await browser.newPage();
  const errors: string[] = [];
  p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => errors.push(e.name));
  const call = (path: string, body: object) => post(p, `v1/${path}`, body);
  const profile = async () => (await (await me(p)).json()).me;
  const shot = async (selector: string, name: string) => {
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.locator(selector).screenshot({ path: `.p7/${name}.png` });
  };
  const email = "comet@example.com";
  const target = "aurora@example.com";
  const first = randomBytes(20).toString("hex");
  const password = randomBytes(20).toString("hex");
  const invalidated = async (grant: Awaited<ReturnType<OAuthTest["grant"]>>, token: string) => {
    for (const page of [p, other]) assert.equal((await me(page)).status(), 401);
    assert.equal((await oidc.summary(grant.access)).status, 401);
    assert(!(await grant.refresh()).ok);
    assert.equal((await call("recover/reset", { password: first, token })).status(), 400);
  };
  try {
    await register(p, email, first);
    assert.equal((await login(other, email, first)).status(), 200);
    const { id: uid } = await identity(p);
    assert(uid);
    for (const path of ["update-user", "change-password", "change-email"])
      assert.equal((await post(p, `auth/${path}`, {})).status(), 404);
    assert.equal(
      (await call("me/avatar", { avatar: "https://other.example/avatar" })).status(),
      400,
    );
    const grant = await oidc.grant(p);
    await p.goto(`${origin}/account`);
    await p.getByRole("radio", { name: "星轨" }).check();
    const save = p.getByRole("button", { name: "保存头像" });
    const saved = p.waitForResponse((r) => r.url().endsWith("/me/avatar") && r.ok());
    await save.click();
    await saved;
    const image = `${origin}/avatars/orbit.svg`;
    assert.equal((await profile()).image, image);
    assert.equal((await (await oidc.summary(grant.access)).json()).image, image);
    await p.reload();
    await p.getByRole("radio", { name: "星轨", checked: true }).waitFor();
    assert.equal(
      await p
        .locator(".portraits img")
        .evaluateAll((els) => els.filter((e) => (e as HTMLImageElement).naturalWidth > 0).length),
      4,
    );
    await shot(".sheet:has(.portraits)", "profile");
    await p.setViewportSize({ width: 360, height: 800 });
    await p.emulateMedia({ colorScheme: "dark" });
    await shot(".sheet:has(.portraits)", "profile-mobile");
    assert.equal((await call("me/avatar", { avatar: "none" })).status(), 200);
    assert.equal((await (await oidc.summary(grant.access)).json()).image, null);
    assert.equal((await call("me/avatar", { avatar: "orbit" })).status(), 200);
    console.log(
      "PASS P7 preset avatars, clear, OAuth summary, blocked alternate routes, 360px and desktop",
    );
    const link = await recovery(p, email);
    assert.equal((await call("security/password", { password, newPassword: first })).status(), 403);
    assert.equal((await me(other)).status(), 200);
    await p.goto(`${origin}/security`);
    const panel = p.locator("#credentials");
    await panel.getByText("修改密码", { exact: true }).click();
    await shot("#credentials", "password-mobile");
    const form = panel.locator("details[open]");
    await form.getByLabel("当前密码", { exact: true }).fill(first);
    await form.getByLabel("新密码", { exact: true }).fill(password);
    await form.getByLabel("再次输入新密码").fill(password);
    await form.getByRole("button", { name: "保存新密码并退出" }).click();
    await p.getByText(/密码已修改/).waitFor();
    await invalidated(grant, link);
    await notice(email, "已修改密码");
    assert.equal((await login(p, email, first)).status(), 401);
    assert.equal((await login(p, email, password)).status(), 200);
    console.log(
      "PASS P7 password change, old password, two sessions, reset URL, access and refresh invalidated",
    );
    const factors = await enroll(p, password);
    const backup = (page: Page, index: number) =>
      post(page, "auth/two-factor/verify-backup-code", { code: factors.backupCodes[index] });
    for (const page of [other, pending])
      assert((await (await login(page, email, password)).json()).twoFactorRedirect);
    assert.equal((await backup(other, 0)).status(), 200);
    const next = await oidc.grant(p);
    assert.equal((await oidc.summary(next.access)).status, 200);
    const nextLink = await recovery(p, email, link);
    await p.setViewportSize({ width: 1280, height: 920 });
    await p.emulateMedia({ colorScheme: "light" });
    await p.goto(`${origin}/security`);
    await panel.getByText("换绑登录邮箱", { exact: true }).click();
    await form.getByLabel("新邮箱", { exact: true }).fill(target);
    await form.getByLabel("当前密码", { exact: true }).fill(password);
    const started = p.waitForResponse((r) => r.url().endsWith("/security/email-start"));
    await form.getByRole("button", { name: "向两个邮箱发送验证码" }).click();
    const response = await started;
    assert.equal(response.status(), 200);
    const { id } = await response.json();
    assert(id);
    await form.getByLabel(/原邮箱验证码/).waitFor();
    await shot("#credentials", "email");
    const oldCode = await otp(email, "email-old");
    const newCode = await otp(target, "email-new");
    assert(oldCode !== newCode);
    assert.equal(
      (
        await sql(
          "select count(*) from ioa_challenge where address like 'ioa:change:%' and digest ~ '^[0-9a-f]{64}[.][0-9a-f]{64}$'",
        )
      ).trim(),
      "1",
    );
    assert.equal((await call("security/email-start", { password, email: target })).status(), 429);
    const challenge = { id, email: target, oldCode, newCode };
    assert.equal((await post(other, "v1/security/email-confirm", challenge)).status(), 400);
    assert.equal((await profile()).email, email);
    await form.getByLabel(/原邮箱验证码/).fill(oldCode);
    await form.getByLabel(/新邮箱验证码/).fill(newCode);
    await form.getByRole("button", { name: "确认换绑并退出" }).click();
    await p.getByText(/登录邮箱已更改/).waitFor();
    await invalidated(next, nextLink);
    assert.equal((await call("security/email-confirm", challenge)).status(), 401);
    assert(!(await backup(pending, 1)).ok());
    await notice(email, "原邮箱已解绑");
    await notice(target, "新的登录邮箱");
    assert.equal((await login(p, email, password)).status(), 401);
    assert((await (await login(p, target, password)).json()).twoFactorRedirect);
    assert.equal((await backup(p, 1)).status(), 200);
    const current = await identity(p);
    assert(
      current.id === uid &&
        current.email === target &&
        current.emailVerified &&
        current.twoFactorEnabled,
    );
    assert.equal((await profile()).image, image);
    const history = await (await p.request.get(`${origin}/api/v1/security`)).json();
    assert(history.activity.some((item: { action: string }) => item.action === "email.change"));
    assert.equal(
      (await sql("select count(*) from ioa_challenge where address like 'ioa:change:%'")).trim(),
      "0",
    );
    const renewed = await oidc.grant(p);
    const summary = await (await oidc.summary(renewed.access)).json();
    assert(summary.sub === uid && summary.image === image && !("email" in summary));
    assert.equal((await oidc.summary(next.access)).status, 401);
    assert.deepEqual(errors, []);
    console.log(
      "PASS P7 two mailbox codes, cooldown, session binding, security notifications, pending MFA and recovery invalidation, stable sub and MFA on regrant",
    );
    for (const mode of ["incorrect", "expired", "taken"] as const)
      await rejectedChanges(browser, mode);
    await aliasTests(browser);
  } finally {
    await Promise.all([p.close(), other.close(), pending.close()]);
  }
}
