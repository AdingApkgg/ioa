import { strict as assert } from "node:assert";
import type { Locator, Page } from "playwright";
import type { Snapshot } from "../apps/api/management";
import { demo, origin, required, resource } from "../packages/config";
import { compose } from "./helpers";

const { createClient }: typeof import("../packages/sdk/index") = await import(
  required("IOA_SDK_ENTRY")
);
const issuer = `${origin}/api/auth`;
const post = (page: Page, path: string, data: object) =>
  page.request.post(`${origin}/api/v1/${path}`, { headers: { Origin: origin }, data });
async function change(page: Page, path: string, data: object) {
  const result = await post(page, path, data);
  assert.equal(result.status(), 200, `${path}: ${result.status()}`);
  return result.json();
}
const snapshot = async (page: Page): Promise<Snapshot> => {
  const r = await page.request.get(`${origin}/api/v1/me`);
  assert.equal(r.status(), 200);
  return r.json();
};
const screenshot = async (page: Page, loc: Locator, name: string) => {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await loc.screenshot({ path: `.p8/${name}.png` });
};
const button = (loc: Locator, name: string) =>
  loc.getByRole("button", { name, exact: true }).click();
const status = (path: string, access: string) =>
  fetch(resource + path, { headers: { Authorization: `Bearer ${access}` } }).then((r) => r.status);

export async function publishing(owner: Page, admin: Page, user: Page) {
  const name = "远行手记";
  const errors: string[] = [];
  for (const page of [owner, admin, user]) page.on("pageerror", (e) => errors.push(e.name));
  const { id: appId } = await change(owner, "developer/apps", { name });
  const scopes = ["openid", "account:read", "offline_access"];
  const callback = `${demo}/production/callback`;
  const config = {
    appId,
    environment: "production",
    kind: "native",
    homepage: demo,
    privacy: `${demo}/privacy`,
    purpose: "同步旅行计划",
    callback,
    scopes,
    icon: "book",
  };
  const revisions = async () => (await snapshot(owner)).versions.filter((v) => v.appId === appId);
  const active = async (environment: string) => {
    const v = (await revisions()).find(
      (v) => v.environment === environment && v.status === "active",
    );
    assert(v?.clientId);
    return { ...v, clientId: v.clientId };
  };
  const submit = (row: { id: string; digest: string }) =>
    change(owner, "developer/submit", { appId, id: row.id, digest: row.digest });
  const decide = (row: { id: string; digest: string }, decision = "approve") =>
    change(admin, "admin/reviews", {
      appId,
      id: row.id,
      digest: row.digest,
      decision,
      reason: decision === "approve" ? "已复核" : "请说明同步哪些资料",
    });
  const panel = (p: Page) => p.locator(`[data-app="${name}"]`);
  const version = (p: Page, state: string) =>
    panel(p).locator(`[data-version="production"][data-status="${state}"]`);
  const grant = async (clientId: string, icon: string, shot = false) => {
    const app = await createClient({ issuer, clientId });
    const request = app.authorize(callback, scopes);
    await user.goto(request.url);
    await user.locator(`h1 [data-icon="${icon}"]`).waitFor();
    if (shot) await screenshot(user, user.locator(".inner"), "consent");
    await user.getByRole("button", { name: "允许访问" }).click();
    await user.waitForURL((u) => u.origin + u.pathname === callback);
    const { tokens } = await request.finish(user.url());
    assert(tokens.refresh_token);
    const refresh = tokens.refresh_token;
    assert.equal(await status("/me", tokens.access_token), 200);
    return { access: tokens.access_token, refresh: () => app.refresh(refresh) };
  };
  await user.route(`${callback}**`, (route) => route.fulfill({ status: 200, body: "ok" }));
  assert.equal(
    (
      await post(owner, "developer/revisions", { ...config, icon: "https://external.example/test" })
    ).status(),
    400,
  );
  const initial = await change(owner, "developer/revisions", config);
  await submit(initial);
  await decide(initial);
  const old = await active("production");
  assert.equal(old.icon, "book");
  const previous = await grant(old.clientId, "book");

  const machine = await change(owner, "developer/revisions", {
    ...config,
    kind: "machine",
    environment: "test",
    icon: "cloud",
    scopes: ["app:read"],
  });
  await submit(machine);
  await decide(machine);
  const sandbox = await active("test");
  const { secret } = await change(owner, "developer/claim", { appId, id: machine.id });
  const service = await createClient({ issuer, clientId: sandbox.clientId, clientSecret: secret });
  const testAccess = (await service.machine(["app:read"])).tokens.access_token;
  assert.equal(await status("/app", testAccess), 200);

  await owner.setViewportSize({ width: 1280, height: 960 });
  await owner.goto(`${origin}/developer`);
  const live = version(owner, "active");
  await live.getByText("复制为新版本").click();
  const copy = live.locator(".revision-editor");
  assert(await copy.getByRole("radio", { name: "书页" }).isChecked());
  assert.equal(await copy.getByLabel("回调地址").inputValue(), callback);
  assert(await copy.getByLabel("offline_access").isChecked());
  await copy.getByRole("radio", { name: "罗盘" }).check();
  await screenshot(owner, copy, "copy");
  await button(copy, "另存新草稿");
  const draft = version(owner, "draft");
  await draft.waitFor();
  const candidate = (await revisions()).find((v) => v.status === "draft");
  assert(
    candidate &&
      candidate.icon === "compass" &&
      candidate.digest !== old.digest &&
      !candidate.clientId,
  );
  assert.equal(
    (
      await post(owner, "developer/submit", { appId, id: candidate.id, digest: old.digest })
    ).status(),
    409,
  );
  await button(draft, "提交审核");
  await version(owner, "pending").waitFor();
  await admin.goto(`${origin}/admin`);
  const pending = version(admin, "pending");
  await pending.locator(".revision-changes").getByText("应用图标").waitFor();
  assert.equal(await pending.locator("del").textContent(), "书页");
  assert.equal(await pending.locator("ins").textContent(), "罗盘");
  await screenshot(admin, pending, "review");
  assert.equal(await status("/me", previous.access), 200);
  assert.equal((await active("production")).clientId, old.clientId);
  await decide(candidate, "reject");
  assert.equal(await status("/me", previous.access), 200);
  console.log(
    "PASS P8 approved icon, rejected arbitrary URL, icon-only diff and digest binding, unchanged live access while pending and rejected",
  );

  await owner.setViewportSize({ width: 375, height: 830 });
  await owner.emulateMedia({ colorScheme: "dark" });
  await owner.reload();
  const rejected = version(owner, "rejected");
  await rejected.getByText("修订驳回版本").click();
  const form = rejected.locator(".revision-editor");
  assert(await form.getByRole("radio", { name: "罗盘" }).isChecked());
  assert.equal(await form.getByLabel("权限用途").inputValue(), config.purpose);
  await form.getByLabel("权限用途").fill("读取账号标识，关联本人旅行计划");
  await screenshot(owner, form, "revise-mobile");
  await button(form, "另存新草稿");
  await draft.waitFor();
  const rows = await revisions();
  const retry = rows.find((v) => v.status === "draft");
  assert(retry && retry.id !== candidate.id && retry.digest !== candidate.digest);
  assert(
    rows.some(
      (v) => v.id === candidate.id && v.status === "rejected" && v.purpose === config.purpose,
    ),
  );
  await submit(retry);
  await decide(retry);
  const current = await active("production");
  assert.equal(current.icon, "compass");
  assert.notEqual(current.clientId, old.clientId);
  assert.equal(await status("/me", previous.access), 401);
  await assert.rejects(previous.refresh(), /unauthorized_client/);
  assert.equal((await active("test")).clientId, sandbox.clientId);
  assert.equal(await status("/app", testAccess), 200);
  await user.setViewportSize({ width: 390, height: 850 });
  const recent = await grant(current.clientId, "compass", true);
  await user.goto(`${origin}/account`);
  await user.locator(`[data-grant="${name}"] [data-icon="compass"]`).waitFor();
  console.log(
    "PASS P8 mobile resubmission preserves original rejection, approved revision replaces production only, new icon at consent and grants",
  );

  const member = { appId, email: "traveler@example.com" };
  await change(owner, "developer/testers", member);
  await change(owner, "team/invite", { ...member, role: "editor" });
  await change(owner, "team/offer", member);
  await change(owner, "team/subscribe", { appId, endpoint: "http://peer:3100/events" });
  const waiting = await change(user, "developer/revisions", config);
  await submit(waiting);
  const body = { appId, confirm: name, reason: "本次联调结束" };
  assert.equal((await post(user, "developer/archive", body)).status(), 404);
  assert.equal(
    (await post(owner, "developer/archive", { ...body, confirm: "别的应用" })).status(),
    403,
  );
  assert.equal(await status("/me", recent.access), 200);
  await owner.reload();
  const archive = panel(owner).locator(".archive-action");
  await archive.locator("summary").click();
  await archive.getByLabel("输入完整应用名称").fill(name);
  await archive.getByLabel("归档原因").fill(body.reason);
  await screenshot(owner, archive, "archive-mobile");
  owner.once("dialog", (d) => d.accept());
  await button(archive, "确认归档");
  await panel(owner).getByText("已归档", { exact: true }).waitFor();
  assert.equal(await panel(owner).locator(".revision-editor,.archive-action").count(), 0);
  assert.equal((await post(owner, "developer/archive", body)).status(), 409);
  assert.equal(
    (await post(admin, "admin/status", { appId, paused: false, reason: "拒绝恢复" })).status(),
    409,
  );
  assert.equal(
    (
      await post(admin, "admin/reviews", {
        ...waiting,
        appId,
        decision: "approve",
        reason: "拒绝迟到审批",
      })
    ).status(),
    409,
  );
  assert.equal((await post(owner, "developer/revisions", config)).status(), 409);
  assert.equal(
    (
      await post(owner, "developer/rotate", {
        appId,
        id: sandbox.id,
        clientId: sandbox.clientId,
        digest: sandbox.digest,
        credentialVersion: 0,
      })
    ).status(),
    409,
  );
  assert.equal(await status("/me", recent.access), 401);
  assert.equal(await status("/app", testAccess), 401);
  await assert.rejects(recent.refresh(), /unauthorized_client/);
  await assert.rejects(service.machine(["app:read"]), /unauthorized_client/);
  assert(!(await snapshot(user)).grants.some((g) => g.name === name));
  assert((await revisions()).every((v) => v.status === "replaced" || v.status === "rejected"));
  const counts = await compose(
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "ioa",
    "-Atc",
    `select
    (select count(*) from ioa_collaborator where app_id=a.id),
    (select count(*) from ioa_tester where app_id=a.id),
    (select count(*) from ioa_transfer where app_id=a.id),
    (select count(*) from ioa_subscription where app_id=a.id),
    (select count(*) from ioa_audit where target=a.id and action='app.archive' and result='ok')
    from ioa_app a where name='远行手记' and paused and archived_at is not null`,
  );
  assert.equal(counts.trim(), "0|0|0|0|1");
  const paused = await change(owner, "developer/apps", { name: "暂停归档演练" });
  await change(admin, "admin/status", { appId: paused.id, paused: true, reason: "隔离暂停" });
  const pausedBody = { appId: paused.id, confirm: "暂停归档演练", reason: "不再接入" };
  const attempts = await Promise.all([
    post(owner, "developer/archive", pausedBody),
    post(owner, "developer/archive", pausedBody),
  ]);
  assert.deepEqual(attempts.map((res) => res.status()).sort(), [200, 409]);
  console.log("PASS P8 concurrent archive on paused app committed once");
  assert.deepEqual(errors, []);
  console.log(
    "PASS P8 MFA owner archive, stale decisions refused, access, refresh and machine credentials invalid, team, testers, offers and webhooks retired, one audit",
  );
}
