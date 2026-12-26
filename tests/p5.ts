import { strict as assert } from "node:assert";
import { dirname } from "node:path";
import type { Page } from "playwright";
import { demo, origin, production, required, resource } from "../packages/config";
import { openApi } from "../packages/sdk/contract";
import { compose, enroll } from "./helpers";
import { governanceTests } from "./p6";

type Client = { id: string; appId: string; client: string };
const call = (p: Page, path: string, data?: object) =>
  data
    ? p.request.post(`${origin}/api/v1/${path}`, { data, headers: { Origin: origin } })
    : p.request.get(`${origin}/api/v1/${path}`);
async function ok(p: Page, path: string, data?: object) {
  const r = await call(p, path, data);
  if (!r.ok()) throw Error(`${path} HTTP ${r.status()} ${(await r.json()).error}`);
  return r.json();
}
async function access(p: Page, path: string, data: object) {
  return p.request.post(`${origin}/api/auth/${path}`, { data, headers: { Origin: origin } });
}
function isolated() {
  assert(
    !production &&
      process.env.IOA_P5 === "1" &&
      /^ioap0[a-f0-9]{10}$/.test(required("COMPOSE_PROJECT_NAME")),
  );
  assert.equal(
    process.env.COMPOSE_FILE,
    `${process.cwd()}/deploy/compose.p0.yaml:${process.cwd()}/deploy/compose.p3.yaml`,
  );
}
async function assign(role: string, remove = false) {
  isolated();
  const child = Bun.spawn(
    [
      "timeout",
      "20",
      "docker",
      "compose",
      "exec",
      "-T",
      "postgres",
      "psql",
      "-Xq",
      "-U",
      "ioa",
      "-d",
      "ioa",
      "-v",
      `email=staff-${role}@example.com`,
      "-v",
      `expected=${remove ? role : "none"}`,
      "-v",
      `role=${remove ? "none" : role}`,
      "-v",
      "reason=隔离演练",
    ],
    { stdin: Bun.file("deploy/staff-role.sql"), stdout: "ignore", stderr: "inherit" },
  );
  assert.equal(await child.exited, 0, `assign ${role}`);
}
async function staff(
  login: (name: string, password: string, mfa: boolean) => Promise<Page>,
  role: string,
) {
  const password = required("DEMO_PASSWORD");
  const page = await login(`staff-${role}`, password, false);
  assert.equal((await call(page, "admin/operations")).status(), 403);
  assert.equal((await call(page, "workspace/admin")).status(), 403);
  const keys = await enroll(page, password);
  await assign(role);
  assert.equal((await call(page, "me")).status(), 401);
  const step = await access(page, "sign-in/email", {
    email: `staff-${role}@example.com`,
    password,
  });
  assert((await step.json()).twoFactorRedirect);
  assert.equal(
    (await access(page, "two-factor/verify-backup-code", { code: keys.backupCodes[0] })).status(),
    200,
  );
  assert.equal((await ok(page, "me")).role, role);
  assert.equal((await access(page, "two-factor/disable", { password })).status(), 403);
  return page;
}
export async function webRotation(owner: Page, site: Client) {
  await owner.goto(`${origin}/developer`);
  const panel = owner.locator('[data-app="INOTE Community"]');
  await panel.getByText(/轮换密钥 ·/).click();
  await panel.getByLabel("输入 Client ID 确认").fill(site.client);
  await panel.screenshot({ path: ".p5/rotate.png" });
  owner.once("dialog", (dialog) => dialog.accept());
  await panel.getByRole("button", { name: "确认轮换" }).click();
  const box = panel.locator(".notice code");
  await box.waitFor();
  const secret = await box.innerText();
  assert(secret.length > 32);
  await panel.getByRole("button", { name: "隐藏密钥" }).click();
  assert.equal((await call(owner, "developer/claim", site)).status(), 409);
  assert(!JSON.stringify(await ok(owner, "me")).includes(secret));
  console.log("PASS Web secret rotation via UI invalidates unclaimed envelope");
  return secret;
}

export async function platformTests(
  owner: Page,
  user: Page,
  machine: Client,
  native: Client,
  oldSecret: string,
  accessToken: string,
  login: (name: string, password: string, mfa: boolean) => Promise<Page>,
  admin: Page,
) {
  isolated();
  const spec = await fetch(`${resource}/openapi.json`);
  assert(spec.ok && spec.headers.has("x-request-id"));
  assert.deepEqual(await spec.json(), openApi(origin));
  const dir = dirname(required("IOA_SDK_ENTRY"));
  assert.deepEqual(
    await Bun.file(`${dir}/node_modules/@ioa/sdk/openapi.json`).json(),
    openApi("https://ioa.saop.cc"),
  );
  const { createClient }: typeof import("../packages/sdk/index") = await import(
    required("IOA_SDK_ENTRY")
  );
  const { readUsage } = await import(`${dir}/usage.ts`);
  const issuer = `${origin}/api/auth`;
  const agent = await createClient({ issuer, clientId: machine.client, clientSecret: oldSecret });
  const existing = await agent.machine(["app:read", "usage:read"]);
  const token = existing.tokens.access_token;
  const schemas = openApi(origin).components.schemas;
  for (const [endpoint, name, bearer] of [
    ["me", "Account", accessToken],
    ["grant", "Grant", accessToken],
    ["app", "Application", token],
    ["usage", "Usage", token],
  ] as const) {
    const value = await agent.read(endpoint, bearer);
    assert.deepEqual(
      Object.keys(value).sort(),
      Object.keys(schemas[name].properties).sort(),
      endpoint,
    );
  }
  const { versions } = await ok(owner, "me");
  const v = versions.find((r: Client) => r.id === machine.id);
  const request = {
    appId: machine.appId,
    id: v.id,
    digest: v.digest,
    clientId: v.clientId,
    credentialVersion: v.credentialVersion,
  };
  const rotate = (p: Page, payload: object) => call(p, "developer/rotate", payload);
  assert.equal((await rotate(user, request)).status(), 403);
  assert.equal((await rotate(owner, { ...request, clientId: "not-the-client" })).status(), 409);
  assert.equal((await rotate(owner, { ...native, clientId: native.client })).status(), 400);
  const results = await Promise.all([rotate(owner, request), rotate(owner, request)]);
  assert.deepEqual(results.map((r) => r.status()).sort(), [200, 409]);
  const success = results.find((r) => r.ok());
  assert(success);
  assert(success.headers()["cache-control"]?.includes("no-store"));
  const { secret, credentialVersion } = await success.json();
  assert(secret && oldSecret !== secret && credentialVersion === 1);
  assert.equal((await rotate(owner, request)).status(), 409);
  assert.equal((await call(owner, "developer/claim", machine)).status(), 409);
  assert(!JSON.stringify(await ok(owner, "me")).includes(secret));
  await assert.rejects(
    () => agent.machine(["app:read"]),
    (e) =>
      e instanceof Error && e.message === "invalid_client" && "requestId" in e && !!e.requestId,
  );
  assert.equal((await agent.read("app", token)).client_id, machine.client);
  await agent.revokeMachine(token);
  await assert.rejects(() => agent.read("app", token), /invalid_token/);
  const example = await readUsage(issuer, machine.client, secret);
  assert(example.clientId === machine.client && example.calls > 0);
  console.log(
    "PASS OpenAPI, installed typed SDK example, concurrent rotation, old secret denied, existing token and revocation",
  );

  const reviewer = await staff(login, "reviewer");
  const ops = await staff(login, "ops");
  const auditor = await staff(login, "auditor");
  const reviewScreen = await ok(reviewer, "workspace/admin");
  assert.equal(reviewScreen.extra, null);
  assert(Array.isArray(reviewScreen.queue) && reviewScreen.data.role === "reviewer");
  for (const page of [ops, auditor]) {
    const view = await ok(page, "workspace/admin");
    assert.deepEqual(view.queue, []);
    for (const field of ["profiles", "applications", "versions", "members", "grants", "devices"])
      assert.deepEqual(view.data[field], []);
    if (page === ops) {
      assert.deepEqual(view.extra.recent, []);
      assert.deepEqual(view.extra.history, []);
    } else {
      assert.equal(view.extra.health, null);
      assert.deepEqual(view.extra.mailQuality, []);
      assert.deepEqual(view.extra.failures, []);
    }
    assert.equal((await call(page, "workspace/developer")).status(), 403);
    assert.equal((await call(page, "admin/reviews")).status(), 403);
    assert.equal((await call(page, "admin/reviews", { id: machine.id })).status(), 403);
  }
  for (const page of [ops, auditor, reviewer]) {
    assert.equal(
      (await call(page, "admin/status", { appId: v.appId, paused: true, reason: "拒绝" })).status(),
      403,
    );
    assert.equal(
      (
        await call(page, "admin/moderate", {
          action: "ban",
          reason: "拒绝",
          email: "traveler@example.com",
        })
      ).status(),
      403,
    );
  }
  assert.equal((await call(reviewer, "admin/operations")).status(), 403);
  assert.equal(
    (
      await call(reviewer, "developer/apply", {
        publisher: "Reviewer",
        contact: "other@example.com",
      })
    ).status(),
    403,
  );
  assert.equal((await rotate(reviewer, request)).status(), 403);
  const audit = await ok(auditor, "admin/operations");
  assert(!audit.health && !audit.queue.length && !audit.failures.length);
  assert(
    audit.recent.some(
      (r: { requestId: string; action: string }) =>
        r.requestId === success.headers()["x-request-id"] && r.action === "credential.rotate",
    ),
  );
  assert(!JSON.stringify(audit).includes(secret) && !JSON.stringify(audit).includes(oldSecret));
  await auditor.goto(`${origin}/admin`);
  await auditor.getByLabel("按请求 ID、动作或对象查找").fill("credential.rotate");

  await auditor.getByText(success.headers()["x-request-id"] ?? "", { exact: true }).waitFor();
  await auditor.screenshot({ path: ".p5/audit.png" });
  if (process.env.IOA_P6 === "1")
    await governanceTests({
      admin,
      reviewer,
      ops,
      auditor,
      user,
      owner,
      machine,
      native,
      secret,
      accessToken,
    });
  await assign("auditor", true);
  assert.equal((await call(auditor, "admin/operations")).status(), 401);
  assert.equal((await call(auditor, "workspace/admin")).status(), 401);
  const service = await ok(ops, "admin/operations");
  assert(service.health && !service.recent.length && !service.history.length);
  assert.equal(
    (
      await call(ops, "admin/moderate", { action: "retry", id: "missing", reason: "人工重试" })
    ).status(),
    409,
  );
  console.log(
    "PASS staff role grant/removal, MFA, administrative boundaries, rotation request audit",
  );
  const sql = async (query: string) =>
    (
      await compose(
        "exec",
        "-T",
        "postgres",
        "psql",
        "-XqAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "ioa",
        "-d",
        "ioa",
        "-c",
        query,
      )
    ).trim();
  let jobId = "";
  await compose("pause", "worker");
  try {
    // 用真实轮换通知模拟投递失败，只写入测试 worker 的内存收件箱。
    assert.equal((await rotate(owner, { ...request, credentialVersion: 1 })).status(), 200);
    jobId = await sql(
      "update ioa_outbox set state='failed',attempts=5 where id=(select id from ioa_outbox where kind='security' and state='pending' and envelope is not null order by created_at desc limit 1) returning id",
    );
    assert.match(jobId, /^[a-f0-9-]{36}$/);
    await compose(
      "exec",
      "-T",
      "postgres",
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "ioa",
      "-d",
      "ioa",
      "-c",
      "update ioa_service_pulse set seen_at=now()-interval '2 minutes' where name='worker'",
    );
    assert((await ok(ops, "admin/operations")).health.alerts.includes("worker"));
    await ops.setViewportSize({ width: 375, height: 850 });
    await ops.goto(`${origin}/admin`);
    await ops.getByText(/超过 60 秒未收到/).waitFor();
    assert(await ops.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await ops.getByText(/有未过期的失败邮件/).waitFor();
    await ops.screenshot({ path: ".p5/alert.png", fullPage: true });
    const retry = { action: "retry", id: jobId, reason: "演练重试" };
    assert.equal((await call(reviewer, "admin/moderate", retry)).status(), 403);
    await ok(ops, "admin/moderate", retry);
    assert.equal((await call(ops, "admin/moderate", retry)).status(), 409);
  } finally {
    await compose("unpause", "worker");
  }
  for (let i = 0; i < 32; i++) {
    if (!(await ok(ops, "admin/operations")).health.alerts.includes("worker")) break;
    await Bun.sleep(500);
  }
  await ops.getByRole("button", { name: "刷新" }).click();
  await ops.getByText("服务正常").waitFor();
  await ops.screenshot({ path: ".p5/healthy.png", fullPage: true });
  assert.equal(
    await sql(`select state from ioa_outbox where id='${jobId}' and envelope is null`),
    "sent",
  );
  console.log(
    "PASS worker alert on aged heartbeat, scoped mail retry delivered, healthy after worker resumed",
  );
  const next = await ok(owner, "developer/revisions", {
    appId: v.appId,
    kind: "machine",
    environment: "production",
    homepage: demo,
    privacy: `${demo}/privacy`,
    scopes: ["app:read"],
    purpose: "读取应用名称",
  });
  const decision = { appId: v.appId, ...next };
  await ok(owner, "developer/submit", decision);
  await reviewer.goto(`${origin}/admin`);
  const pending = reviewer.locator('[data-app="iOA machine"] [data-status="pending"]');
  await pending.getByText("与当前生效版本对比").waitFor();
  await pending.getByText("usage:read", { exact: true }).waitFor();
  await pending.screenshot({ path: ".p5/changes.png" });
  await pending.getByLabel("审核意见").fill("已核对并缩小权限");
  await pending.getByRole("button", { name: "通过", exact: true }).click();
  await pending.waitFor({ state: "detached" });
  const approved = (await ok(owner, "me")).versions.find((r: Client) => r.id === next.id);
  assert.equal(approved.status, "active");
  assert.equal((await rotate(owner, { ...request, credentialVersion: 2 })).status(), 409);
  console.log("PASS reviewer diff, scoped approval, replaced client cannot rotate");
}
