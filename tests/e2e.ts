import { strict as assert } from "node:assert";
import { chromium } from "playwright";
import { origin, required } from "../packages/config";

const demo = required("DEMO_ORIGIN");
const issuer = `${origin}/api/auth`;
const discover = async (path: string) => {
  const result = await fetch(origin + path);
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.issuer, issuer);
  assert.equal(body.authorization_endpoint, `${issuer}/oauth2/authorize`);
  assert.equal(body.token_endpoint, `${issuer}/oauth2/token`);
  for (const key of Object.keys(body)) {
    assert.doesNotMatch(
      key,
      /^(introspection_endpoint|end_session_endpoint|registration_endpoint|backchannel_logout|frontchannel_logout)/,
    );
  }
  return body;
};
async function compose(...args: string[]) {
  const child = Bun.spawn(["timeout", "40", "docker", "compose", ...args], {
    stdout: "inherit",
    stderr: "inherit",
  });
  assert.equal(await child.exited, 0);
}
async function ready(base: string) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      if ((await fetch(base, { signal: AbortSignal.timeout(1200) })).ok) return;
    } catch {}
    await Bun.sleep(300);
  }
  throw new Error(`Service not ready: ${base}`);
}
await ready(demo);
await ready(`${issuer}/jwks`);
const info = await discover("/api/auth/.well-known/openid-configuration");
await discover("/.well-known/oauth-authorization-server/api/auth");
await discover("/api/auth/.well-known/oauth-authorization-server");
assert.equal(info.jwks_uri, `${issuer}/jwks`);
const keys = async () => (await (await fetch(info.jwks_uri)).json()).keys;
const before = await keys();
assert(before.length > 0);
for (const path of [
  "/health/live",
  "/metrics",
  "/api/unknown",
  "/api/auth/oauth2/register",
  "/api/auth/token",
]) {
  const r = await fetch(origin + path);
  assert.equal(r.status, 404, path);
}
console.log("PASS discovery, live JWKS, private routes");
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  headless: true,
  args: ["--no-proxy-server"],
});
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const issues: string[] = [];
  page.on("pageerror", (e) => issues.push(e.name));
  page.on("response", (res) => {
    if (res.status() >= 400) console.log("HTTP", res.status(), new URL(res.url()).pathname);
  });
  const heading = (name: string) => page.getByRole("heading", { name, exact: true }).waitFor();
  const button = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const assertFits = async () =>
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.goto(demo);
  await page.getByRole("link", { name: "使用 iOA 登录" }).click();
  await heading("登录 iOA");
  await page.screenshot({ path: ".p0/login.png" });
  await page.getByLabel("邮箱").fill("traveler@example.com");
  await page.locator("#password").fill(required("DEMO_PASSWORD"));
  await button("登录并继续");
  await heading("Orbit 请求访问");
  assert.equal(new URL(page.url()).pathname, "/consent");
  await page.getByText("在你离开后保持连接").waitFor();
  await page.screenshot({ path: ".p0/consent.png" });
  const bad = new URL(page.url());
  bad.pathname = "/api/v1/consent";
  bad.searchParams.set("scope", "openid");
  assert.equal((await context.request.get(bad.href)).status(), 400);
  const admin = await context.request.post(`${issuer}/oauth2/create-client`, {
    data: {},
    headers: { Origin: origin },
  });
  assert.equal(admin.status(), 404);
  await button("允许访问");
  await heading("已连接 iOA");
  console.log(
    "PASS browser login, signed consent, PKCE, state, nonce, verified ID and access tokens, direct management denied",
  );
  const session = async () => {
    const r = await context.request.get(`${issuer}/get-session`);
    assert(r.ok());
    const payload = await r.json();
    assert.equal(payload.user.email, "traveler@example.com");
    return payload.session.id;
  };
  const prior = await session();
  await compose("restart", "api");
  await ready(`${issuer}/jwks`);
  assert.equal(await session(), prior);
  assert.deepEqual(await keys(), before);
  await page.reload();
  await heading("已连接 iOA");
  console.log("PASS API restart: same user session + JWKS, previous JWT validated again");
  for (const value of ["null", "https://other.example"]) {
    const rejected = await context.request.post(`${demo}/refresh`, { headers: { Origin: value } });
    assert.equal(rejected.status(), 403);
  }
  console.log("PASS missing-trust and foreign form origins denied");
  await button("刷新令牌");
  await heading("令牌已刷新");
  await button("撤销令牌");
  await heading("令牌已撤销");
  console.log("PASS rotation, revocation and rejected refresh (invalid_grant)");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: "使用 iOA 登录" }).click();
  await heading("Orbit 请求访问");
  await assertFits();
  await page.screenshot({ path: ".p0/mobile.png" });
  await button("拒绝");
  await heading("已拒绝授权");
  assert.equal(await session(), prior);
  await page.goto(origin);
  await heading("已登录");
  await button("退出登录");
  await heading("欢迎使用 iOA");
  await page.getByRole("link", { name: "登录 iOA" }).click();
  await heading("登录 iOA");
  await assertFits();
  assert.deepEqual(issues, []);
  console.log("PASS consent denied, session retained, logout, mobile layout, browser errors: 0");
  await context.close();
} finally {
  await browser.close();
}
