import { strict as assert } from "node:assert";
import type { Page } from "playwright";
import type { usageSummary, usageTrend } from "../apps/api/usage";
import { origin } from "../packages/config";
import { compose } from "./helpers";

const base = `${origin}/api/v1/developer/usage`;
type Clients = Awaited<ReturnType<typeof usageSummary>>;
type Report = Awaited<ReturnType<typeof usageTrend>>;
const summary = async (p: Page): Promise<Clients> => {
  const res = await p.request.get(base);
  assert.equal(res.status(), 200);
  const rows = await res.json();
  assert(!JSON.stringify(rows).includes("@"));
  return rows;
};
export async function checkAccess(p: Page, id: string, status: number) {
  const res = await p.request.get(`${base}?${new URLSearchParams({ client_id: id })}`);
  assert.equal(res.status(), status);
  assert.match(res.headers()["cache-control"] ?? "", /no-store/);
  const list = await summary(p);
  assert.equal(
    list.some((c) => c.clientId === id),
    status === 200,
  );
}
async function report(p: Page, id: string, window: string): Promise<Report> {
  const res = await p.request.get(`${base}?${new URLSearchParams({ client_id: id, window })}`);
  assert.equal(res.status(), 200);
  const r: Report = await res.json();
  assert.equal(r.points.length, window === "7d" ? 7 : 24);
  for (const point of r.points) {
    for (const row of point.rows)
      assert.deepEqual(Object.keys(row).sort(), ["action", "calls", "status"]);
  }
  return r;
}

export async function analytics(owner: Page, user: Page, old: string, duplicate: string) {
  const errors: string[] = [];
  owner.on("pageerror", (e) => errors.push(e.name));
  assert.equal((await fetch(base)).status, 401);
  const before = await summary(owner);
  assert(!before.some((c) => c.name === "远行手记"));
  await checkAccess(owner, old, 404);
  const machines = before.filter((c) => c.name === "iOA machine");
  assert.equal(machines.length, 3);
  const sandbox = machines.find((c) => c.environment === "test");
  assert(sandbox);
  assert.equal(sandbox.limited, 2);
  assert.equal(machines.filter((c) => c.environment === "production").length, 2);
  assert.equal(machines.find((c) => c.clientId === duplicate)?.calls, 0);
  const id = sandbox.clientId;
  await checkAccess(user, id, 404);
  assert.match(id, /^[A-Za-z0-9_-]+$/);
  for (const query of [
    "window=7d",
    "client_id=",
    "client_id=x&client_id=y",
    "client_id=x&window=30d",
    "client_id=x&window=7d&window=24h",
    "client_id=x&user=1",
  ]) {
    assert.equal((await owner.request.get(`${base}?${query}`)).status(), 400);
  }
  const actual = await report(owner, id, "24h");
  const limited = actual.points
    .flatMap((p) => p.rows)
    .filter((r) => r.status === 429)
    .reduce((n, r) => n + r.calls, 0);
  assert.equal(limited, 2);
  console.log(
    "PASS P9 real quota responses, same-name clients and environments isolated, archived and replaced hidden, invalid queries rejected",
  );

  // 在本轮临时库增加前六天 576 组记录和窗口外的对照行，与真实接口流量分别核对。
  assert(/^ioap0[0-9a-f]{10}$/.test(process.env.COMPOSE_PROJECT_NAME ?? ""));
  const sql = async (query: string) =>
    (
      await compose(
        "exec",
        "-T",
        "postgres",
        "psql",
        "-U",
        "ioa",
        "-v",
        "ON_ERROR_STOP=1",
        "-Atc",
        query,
      )
    ).trim();
  const midnight =
    "date_trunc('day',now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'";
  await sql(`insert into ioa_usage_hourly(client_id,hour,action,status,calls)
   select '${id}',(${midnight}) - i*interval '1 hour','app',s,
    case s when 200 then (2+i%8)*(1+(i-1)/24) when 429 then 2 when 400 then 3 else 1 end
   from generate_series(1,144) i cross join unnest(array[200,400,429,503]) s
   on conflict(client_id,hour,action,status) do update set calls=ioa_usage_hourly.calls+excluded.calls;
   insert into ioa_usage_hourly values('${id}',(${midnight})-interval '8 days','app',503,99999);`);
  const counts = await sql(`select sum(calls),sum(calls) filter(where status=429),
  sum(calls) filter(where status>=400 and status<>429),count(*) from ioa_usage_hourly
  where client_id='${id}' and hour>= (${midnight}) - interval '6 days'`);
  const [expected, throttled, errorsExpected, groups] = counts.split("|").map(Number);
  assert(expected && expected < 99999 && groups && groups > 576);
  const after = await summary(owner);
  const current = after.find((c) => c.clientId === id);
  assert(current);
  assert.deepEqual(
    [current.calls, current.limited, current.errors],
    [expected, throttled, errorsExpected],
  );
  assert.deepEqual(
    after.filter((c) => c.clientId !== id),
    before.filter((c) => c.clientId !== id),
  );
  const chart = await report(owner, id, "7d");
  assert.equal(
    chart.points.flatMap((p) => p.rows).reduce((n, r) => n + r.calls, 0),
    expected,
  );
  assert.equal((await report(owner, duplicate, "7d")).points.flatMap((p) => p.rows).length, 0);
  console.log(
    "PASS P9 PostgreSQL and 7-day report agree",
    groups,
    "hourly groups",
    expected,
    "calls, outside control excluded",
  );

  const button = (name: string) => owner.getByRole("button", { name, exact: true });
  const checkViewport = async () =>
    assert(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const screenshot = async (name: string) => {
    await checkViewport();
    await owner.locator(".usage-page .wrap").screenshot({ path: `.p9/${name}.png` });
  };
  await owner.setViewportSize({ width: 1280, height: 900 });
  await owner.emulateMedia({ colorScheme: "light" });
  await owner.goto(`${origin}/developer`);
  const card = owner.locator(".usage-overview a").filter({ hasText: "iOA machine · 测试" });
  await card.waitFor();
  assert((await card.innerText()).includes(expected.toLocaleString("zh-CN")));
  await owner.locator(".usage-overview").screenshot({ path: ".p9/overview.png" });
  await card.click();
  const bars = owner.locator(".usage-bars button");
  await bars.first().waitFor();
  assert.equal(await bars.count(), 7);
  assert.equal(
    await owner.locator('[data-total="calls"]').textContent(),
    expected.toLocaleString("zh-CN"),
  );
  assert.equal(await owner.getByLabel("应用和环境").inputValue(), id);
  await screenshot("weekly");
  await owner.locator(".usage-operation select").selectOption("app");
  await button("服务错误 5xx").click();
  await bars.first().focus();
  await owner.keyboard.press("Enter");
  assert.equal(await bars.first().getAttribute("aria-pressed"), "true");
  const line = owner.locator(".usage-table tbody tr");
  assert.equal(await line.count(), 1);
  assert.equal(await line.locator("td").nth(1).textContent(), "24");
  const got = owner.waitForEvent("download");
  await button("导出 CSV").click();
  const download = await got;
  const csv = await Bun.file(await download.path()).text();
  assert.equal(csv.trim().split("\r\n").length, 2);
  assert(csv.endsWith(",应用信息,503,24"));
  assert(!csv.includes(id) && !csv.includes("@"));
  await owner.setViewportSize({ width: 375, height: 840 });
  await owner.emulateMedia({ colorScheme: "dark" });
  await screenshot("filtered");
  await button("近 24 小时").click();
  await bars.nth(23).waitFor();
  assert.equal(await bars.count(), 24);
  await screenshot("hourly");
  await owner.getByLabel("应用和环境").selectOption(duplicate);
  await owner.getByText(/这段时间还没有调用/).waitFor();
  assert.equal(await bars.count(), 0);
  await screenshot("empty");
  await owner.getByLabel("应用和环境").selectOption(id);
  await bars.nth(23).waitFor();
  await owner.getByRole("link", { name: "接入调试台" }).click();
  await owner.waitForURL(
    (u) => u.pathname === "/developer/debug" && u.searchParams.get("client_id") === id,
  );
  await owner.goto(`${origin}/developer/usage?client_id=${encodeURIComponent(old)}`);
  await owner.getByText(/该客户端不可用/).waitFor();
  assert.equal(await bars.count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS P9 Chromium weekly and hourly, keyboard drilldown, scoped CSV, empty and retired states, debug link",
  );
}
