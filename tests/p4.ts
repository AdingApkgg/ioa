import { strict as assert } from "node:assert";
import type { Page } from "playwright";
import type { Trace } from "../packages/auth/diagnostics";
import { origin } from "../packages/config";

export async function diagnostics(owner: Page, user: Page, client: string, machine: string) {
  const query = new URLSearchParams({
    client_id: client,
    state: "canary_private_state",
    scope: "unapproved",
  });
  const res = await fetch(`${origin}/api/auth/oauth2/authorize?${query}`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_scope");
  const id = res.headers.get("X-Request-Id");
  assert(id);
  const path = `${origin}/api/v1/developer/traces?client_id=`;
  assert.equal((await fetch(path + client)).status, 401);
  assert.equal((await user.request.get(path + client)).status(), 404);
  const trace = async (key: string): Promise<Trace[]> => {
    const r = await owner.request.get(path + key);
    assert.equal(r.status(), 200);
    const { rows } = await r.json();
    for (const entry of rows)
      assert.deepEqual(Object.keys(entry).sort(), ["action", "at", "id", "issue", "ms", "status"]);
    assert(!JSON.stringify(rows).includes("canary_private_state"));
    return rows;
  };
  const rows = await trace(client);
  assert(rows.some((r) => r.id === id && r.issue === "invalid_scope" && r.status === 400));
  assert(rows.some((r) => r.action === "me" && r.status === 200));
  assert(rows.some((r) => r.action === "token" && r.status === 200));
  assert(!(await trace(machine)).some((r) => r.id === id));
  await owner.goto(`${origin}/developer/debug?client_id=${client}`);
  const click = (name: string) => owner.getByRole("button", { name }).click();
  await owner.locator("#callback").fill("https://example.org/wrong");
  await click("检查配置");
  await owner.getByText(/回调地址与已审核版本/).waitFor();
  await click("恢复审核值");
  await click("检查配置");
  await owner.getByText("参数与审核配置一致").waitFor();
  await owner.locator("#request-id").fill(id);
  await owner.getByText("仅看异常").click();
  await click("刷新");
  await owner.getByText("检查权限拼写", { exact: false }).waitFor();
  assert.equal(await owner.locator(".request-list article").count(), 1);
  for (const width of [1280, 375]) {
    await owner.setViewportSize({ width, height: 860 });
    assert(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await owner.screenshot({ path: `.p4/debug-${width}.png`, fullPage: true });
  }
  await owner.setViewportSize({ width: 1280, height: 860 });
  console.log(
    "PASS P4 diagnostics, trace correlation, isolation, redaction and browser filters at 375/1280",
  );
}
