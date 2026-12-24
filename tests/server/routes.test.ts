import { expect, test } from "bun:test";
import { router } from "../../apps/api/routes";

const origin = "http://localhost:28670";
const handle = async () => new Response("provider");
const app = router(
  {
    authorize: handle,
    metadata: handle,
    confirmation: handle,
    healthy: async () => true,
    allow: async () => false,
  },
  origin,
);
test("插件管理和任意注册接口无法通过公开网关", async () => {
  expect((await app.request("/api/auth/device")).status).toBe(404);
  for (const path of [
    "oauth2/register",
    "oauth2/create-client",
    "oauth2/update-client",
    "oauth2/delete-client",
    "admin/oauth2/create-client",
    "sign-up/email",
    "token",
    "device/token",
    "device/approve",
    "device/deny",
  ]) {
    const r = await app.request(`/api/auth/${path}`, { method: "POST" });
    expect(r.status).toBe(404);
  }
});
test("同源检查与限流独立生效", async () => {
  const post = (source: string) =>
    app.request("/api/auth/sign-in/email", { method: "POST", headers: { Origin: source } });
  expect((await post("https://other.example")).status).toBe(403);
  expect((await post(origin)).status).toBe(429);
});
test("准确转发发现文档", async () => {
  expect(await (await app.request("/.well-known/oauth-authorization-server/api/auth")).text()).toBe(
    "provider",
  );
  expect((await app.request("/api/auth/jwks")).status).toBe(200);
});
