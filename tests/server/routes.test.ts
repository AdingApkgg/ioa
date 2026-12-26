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
    "oauth2/introspect",
    "oauth2/end-session",
    "callback/github",
    "sign-in/social",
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
test("社交回调只接收已支持的提供方，执行限流且不缓存", async () => {
  let permitted = false;
  const gateway = router(
    {
      authorize: handle,
      metadata: handle,
      confirmation: handle,
      healthy: async () => true,
      allow: async (_, action) => permitted && action === "social",
      social: async (c, name) => c.text(name),
    },
    origin,
  );
  const callback = (name: string) => gateway.request(`/api/auth/callback/${name}`);
  expect((await callback("discord")).status).toBe(429);
  permitted = true;
  for (const name of ["google", "github", "discord", "telegram"]) {
    const r = await callback(name);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.text()).toBe(name);
  }
  for (const name of ["unknown", "constructor", "tg", "whatsapp"]) {
    expect((await callback(name)).status).toBe(404);
  }
});
test("同源检查与限流独立生效", async () => {
  const post = (source: string) =>
    app.request("/api/auth/sign-in/email", { method: "POST", headers: { Origin: source } });
  expect((await post("https://other.example")).status).toBe(403);
  expect((await post(origin)).status).toBe(429);
});
test("三个发现入口只发布网关实际开放的接口", async () => {
  const serve = async () =>
    Response.json({
      issuer: origin,
      token_endpoint: "token",
      introspection_endpoint: "hidden",
      introspection_endpoint_auth_methods_supported: ["client_secret_post"],
      end_session_endpoint: "hidden",
      registration_endpoint: "hidden",
    });
  const gateway = router(
    {
      authorize: serve,
      metadata: serve,
      confirmation: handle,
      healthy: async () => true,
      allow: async () => true,
    },
    origin,
  );
  for (const url of [
    "/.well-known/oauth-authorization-server/api/auth",
    "/api/auth/.well-known/openid-configuration",
    "/api/auth/.well-known/oauth-authorization-server",
  ]) {
    const r = await gateway.request(url);
    expect(await r.json()).toEqual({ issuer: origin, token_endpoint: "token" });
    expect(r.headers.get("cache-control")).toBe("no-store");
  }
  expect((await app.request("/api/auth/jwks")).status).toBe(200);
});
