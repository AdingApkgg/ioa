import { strict as assert } from "node:assert";
import type { Page } from "playwright";
import { catalog } from "../packages/auth/catalog";
import { demo, origin, required, resource } from "../packages/config";
import { compose } from "./helpers";

type Client = { id: string; appId: string; client: string };
type Context = {
  admin: Page;
  auditor: Page;
  reviewer: Page;
  ops: Page;
  owner: Page;
  user: Page;
  machine: Client;
  native: Client;
  secret: string;
  accessToken: string;
};
const call = (p: Page, path: string, data?: object) =>
  data
    ? p.request.post(`${origin}/api/v1/${path}`, { headers: { Origin: origin }, data })
    : p.request.get(`${origin}/api/v1/${path}`);
async function ok(p: Page, path: string, data?: object) {
  const response = await call(p, path, data);
  if (!response.ok())
    throw Error(`${path} HTTP ${response.status()} ${(await response.json()).error}`);
  return response.json();
}
async function fits(page: Page) {
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `horizontal overflow ${new URL(page.url()).pathname}`,
  );
}
const api = (path: string, token: string) =>
  fetch(`${resource}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
async function documentation(user: Page) {
  const browser = user.context().browser();
  assert(browser);
  const page = await browser.newPage({ viewport: { width: 375, height: 830 } });
  page.setDefaultTimeout(9000);
  try {
    assert.deepEqual(await ok(page, "catalog"), catalog);
    for (const path of ["me/reports", "admin/reports"])
      assert.equal((await call(page, path)).status(), 401);
    await page.goto(origin);
    await page.getByRole("link", { name: "隐私说明" }).click();
    await page.getByRole("heading", { name: "隐私说明" }).waitFor();
    await fits(page);
    await page.getByRole("link", { name: "接入文档" }).click();
    await page.getByRole("link", { name: "权限目录", exact: true }).click();
    await page.locator("#catalog").waitFor();
    assert.equal(await page.locator("#catalog .scope-row").count(), 7);
    await fits(page);
    await page.locator("#catalog").screenshot({ path: ".p6/catalog.png" });
    await page
      .locator("#errors")
      .getByText(/rate_limited/)
      .waitFor();
    await page.getByRole("link", { name: "管理授权和举报", exact: false }).click();
    await page.waitForURL(`${origin}/login*`);
    for (const [slug, title] of [
      ["terms", "服务说明"],
      ["changelog", "版本记录"],
    ] as const) {
      await page.goto(`${origin}/info/${slug}`);
      await page.getByRole("heading", { name: title }).waitFor();
      await fits(page);
    }
    console.log(
      "PASS public catalog, privacy, terms, changelog, errors and unauthenticated report boundaries at 375px",
    );
  } finally {
    await page.close();
  }
}
async function quota({
  admin,
  owner,
  ops,
  auditor,
  reviewer,
  machine,
  secret,
  native,
  accessToken,
}: Context) {
  const { createClient }: typeof import("../packages/sdk/index") = await import(
    required("IOA_SDK_ENTRY")
  );
  const issuer = `${origin}/api/auth`;
  const appId = machine.appId;
  const draft = await ok(owner, "developer/revisions", {
    appId,
    environment: "test",
    kind: "machine",
    homepage: demo,
    privacy: `${demo}/privacy`,
    purpose: "配额隔离演练",
    scopes: ["app:read", "usage:read"],
  });
  await ok(owner, "developer/submit", { appId, ...draft });
  await ok(admin, "admin/reviews", {
    appId,
    ...draft,
    decision: "approve",
    reason: "批准测试环境",
  });
  const test = (await ok(owner, "me")).versions.find((v: Client) => v.id === draft.id);
  const credentials = await ok(owner, "developer/claim", { appId, id: draft.id });
  const sandbox = await createClient({
    issuer,
    clientId: test.clientId,
    clientSecret: credentials.secret,
  });
  const live = await createClient({ issuer, clientId: machine.client, clientSecret: secret });
  const scopes = ["app:read", "usage:read"];
  const t = (await sandbox.machine(scopes)).tokens.access_token;
  const p = (await live.machine(scopes)).tokens.access_token;
  const request = {
    id: draft.id,
    appId,
    environment: "test",
    version: 0,
    perMinute: 2,
    reason: "隔离测试",
  };
  for (const role of [reviewer, ops, auditor])
    assert.equal((await call(role, "admin/quotas", request)).status(), 403);
  assert.equal((await call(owner, "admin/quotas", request)).status(), 404);
  assert.equal((await call(admin, "admin/quotas", { ...request, perMinute: 601 })).status(), 400);
  assert.equal(
    (await call(admin, "admin/quotas", { ...request, environment: "production" })).status(),
    409,
  );
  await admin.goto(`${origin}/admin`);
  const panel = admin.locator(
    '[data-app="iOA machine"] [data-status="active"][data-version="test"]',
  );
  await panel.locator(".quota summary").click();
  await panel.getByLabel("每分钟请求上限").fill("2");
  await panel.getByLabel("变更原因").fill("核实跨环境限流");
  await panel.getByRole("button", { name: "保存配额" }).click();
  await panel.getByText("资源读取配额 · 每分钟 2 次", { exact: true }).waitFor();
  await panel.screenshot({ path: ".p6/quota.png" });
  assert.equal((await call(admin, "admin/quotas", request)).status(), 409);
  const results = await Promise.all(
    ["app", "usage", "app", "usage"].map((endpoint) => api(endpoint, t)),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 429, 429]);
  const limited = results.find((r) => r.status === 429);
  assert(
    limited && limited.headers.get("retry-after") === "60" && limited.headers.get("x-request-id"),
  );
  assert.equal((await limited.json()).error, "rate_limited");
  assert.equal((await live.read("app", p)).environment, "production");
  await sandbox.revokeMachine(t);
  assert.equal((await api("app", t)).status, 401);
  const update = { ...request, version: 1, perMinute: null };
  const race = await Promise.all([
    call(admin, "admin/quotas", update),
    call(admin, "admin/quotas", update),
  ]);
  assert.deepEqual(race.map((r) => r.status()).sort(), [200, 409]);
  const t2 = (await sandbox.machine(scopes)).tokens.access_token;
  assert.equal((await sandbox.read("app", t2)).environment, "test");
  await sandbox.revokeMachine(t2);
  await live.revokeMachine(p);
  const personal = {
    ...request,
    id: native.id,
    appId: native.appId,
    environment: "production",
    perMinute: 1,
  };
  await ok(admin, "admin/quotas", personal);
  await api("me", accessToken);
  assert.equal((await api("grant", accessToken)).status, 429);
  await ok(admin, "admin/quotas", { ...personal, version: 1, perMinute: null });
  assert.equal((await api("me", accessToken)).status, 200);
  console.log(
    "PASS quotas, real 200/429 across shared scopes, independent environments, machine revoke, concurrent reset and user access",
  );
}
async function reports({
  admin,
  owner,
  ops,
  auditor,
  reviewer,
  user,
  native,
  accessToken,
}: Context) {
  const mine = await ok(user, "me");
  const grant = mine.grants.find((g: { revisionId: string }) => g.revisionId === native.id);
  assert(grant);
  const data = { grantId: grant.id, category: "deception" };
  assert.equal((await call(owner, "me/reports", data)).status(), 404);
  assert.equal((await call(user, "me/reports", { ...data, category: "unknown" })).status(), 400);
  await user.setViewportSize({ width: 375, height: 830 });
  await user.goto(`${origin}/account`);
  const card = user.locator('[data-grant="iOA native"]');
  await card.getByText("举报此应用").click();
  await card.getByLabel("举报类型").selectOption(data.category);
  await card.getByRole("button", { name: "提交举报" }).click();
  await card.getByText("举报进度 · 已提交").waitFor();
  await fits(user);
  const [r] = await ok(user, "me/reports");
  assert(r.category === data.category && r.status === "pending");
  assert.equal((await call(user, "me/reports", data)).status(), 409);
  assert.deepEqual(await ok(owner, "me/reports"), []);
  assert.deepEqual(await ok(owner, "admin/reports"), []);
  for (const page of [user, ops, auditor])
    assert.equal((await call(page, "admin/reports")).status(), 403);
  const reports = await ok(reviewer, "admin/reports");
  assert(
    reports.length === 1 &&
      reports[0].id === r.id &&
      !Object.hasOwn(reports[0], "userId") &&
      !JSON.stringify(reports).includes(mine.me.email),
  );
  const decision = {
    id: r.id,
    expected: "pending",
    action: "pause",
    reason: "隔离验证内部复核记录",
  };
  for (const page of [reviewer, ops, auditor])
    assert.equal((await call(page, "admin/reports", decision)).status(), 403);
  assert.equal((await call(owner, "admin/reports", decision)).status(), 409);
  await ok(reviewer, "admin/reports", { ...decision, action: "investigate" });
  assert.equal((await call(admin, "admin/reports", decision)).status(), 409);
  await admin.goto(`${origin}/admin`);
  const panel = admin.locator(".reports");
  await panel.getByText("核查中").waitFor();
  await panel.getByLabel("处理方式").selectOption("pause");
  await panel.getByLabel("内部处理依据").fill(decision.reason);
  await panel.screenshot({ path: ".p6/review.png" });
  admin.once("dialog", (d) => d.accept());
  const receipt = admin.waitForResponse(
    (res) => res.request().method() === "POST" && res.url().endsWith("/admin/reports"),
  );
  await panel.getByRole("button", { name: "提交处理" }).click();
  const response = await receipt;
  assert.equal(response.status(), 200);
  await panel.waitFor({ state: "detached" });
  assert.equal((await api("me", accessToken)).status, 401);
  assert.equal(
    (await call(admin, "admin/reports", { ...decision, expected: "investigating" })).status(),
    409,
  );
  const records = await ok(auditor, "admin/operations");
  assert(
    records.recent.some(
      (row: { requestId: string; action: string }) =>
        row.requestId === response.headers()["x-request-id"] && row.action === "report.pause",
    ),
  );
  assert(records.recent.some((row: { action: string }) => row.action === "quota.reset"));
  const feedback = await ok(user, "me/reports");
  assert(!JSON.stringify(feedback).includes(decision.reason) && feedback[0].status === "paused");
  await user.reload();
  const history = user.locator(".my-reports");
  await history.getByText("已结案，已采取暂停措施").waitFor();
  await fits(user);
  await history.screenshot({ path: ".p6/feedback.png" });
  await ok(admin, "admin/status", { appId: native.appId, paused: false, reason: "演练复核恢复" });
  assert.equal((await api("me", accessToken)).status, 200);
  await user.setViewportSize({ width: 1280, height: 860 });
  console.log(
    "PASS grant-bound reporting, role checks, stale and duplicate denial, pause blocks real API, private feedback, audit ID and restore",
  );
}
export async function governanceTests(ctx: Context) {
  await documentation(ctx.user);
  await quota(ctx);
  await reports(ctx);
  await waitForManagementWindow();
}

// 多个角色共用同一回环地址。批次之间等到窗口自然结束，保留真实限流和计数。
export async function waitForManagementWindow() {
  const keys = (
    await compose(
      "exec",
      "-T",
      "valkey",
      "valkey-cli",
      "--scan",
      "--pattern",
      "ioa:rate:management:*",
    )
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  for (const key of keys) {
    const read = async (command: string) =>
      Number((await compose("exec", "-T", "valkey", "valkey-cli", "--raw", command, key)).trim());
    const used = await read("GET");
    const ttl = await read("PTTL");
    assert(ttl >= -2 && ttl <= 60000 && ttl !== -1);
    if (used > 30 && ttl > 0) {
      console.log("Management requests before remaining regression", used, "waiting ms", ttl);
      await Bun.sleep(ttl + 200);
    }
  }
}
