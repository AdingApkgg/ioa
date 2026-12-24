import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

const authPaths = new Set([
  "POST /sign-in/email",
  "POST /two-factor/enable",
  "POST /two-factor/disable",
  "POST /two-factor/verify-totp",
  "POST /two-factor/verify-backup-code",
  "POST /two-factor/generate-backup-codes",
  "GET /passkey/generate-register-options",
  "GET /passkey/generate-authenticate-options",
  "POST /passkey/verify-registration",
  "POST /passkey/verify-authentication",
  "POST /passkey/delete-passkey",
  "POST /sign-out",
  "GET /get-session",
  "GET /oauth2/authorize",
  "POST /oauth2/consent",
  "POST /oauth2/token",
  "POST /device/code",
  "GET /oauth2/userinfo",
  "POST /oauth2/userinfo",
  "POST /oauth2/revoke",
  "GET /jwks",
  "GET /.well-known/openid-configuration",
  "GET /.well-known/oauth-authorization-server",
]);

type Services = {
  authorize: (request: Request) => Promise<Response>;
  metadata: (request: Request) => Promise<Response>;
  confirmation: (request: Request) => Promise<Response>;
  healthy: () => Promise<boolean>;
  allow: (ip: string, route: string) => Promise<boolean>;
};

export function router(services: Services, origin: string) {
  const app = new Hono();
  let activePasswords = 0;
  // scrypt 需要较多内存。跨入口限制同时计算量，避免认证突发挤掉协议接口。
  app.use("*", async (c, next) => {
    if (
      c.req.method !== "POST" ||
      !/\/(sign-in\/email|register\/confirm|recover\/reset|security\/(export|close|password|email-start)|external\/(start|unlink)|two-factor\/(enable|disable|generate-backup-codes)|passkey\/(verify-registration|delete-passkey))$/.test(
        c.req.path,
      )
    )
      return next();
    if (activePasswords >= 3) {
      c.header("Retry-After", "2");
      return c.json({ error: "rate_limited" }, 429);
    }
    activePasswords++;
    try {
      await next();
    } finally {
      activePasswords--;
    }
  });
  app.onError((_err, c) => c.json({ error: "service_unavailable" }, 503));
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  const normalLimit = bodyLimit({ maxSize: 16384 });
  const eventLimit = bodyLimit({ maxSize: 1024 * 1024 });
  app.use("*", (c, next) =>
    (c.req.path.startsWith("/api/mail/events/") ? eventLimit : normalLimit)(c, next),
  );
  app.get("/health/live", (c) => c.text("ok"));
  app.get("/health/ready", async (c) =>
    (await services.healthy()) ? c.text("ok") : c.text("unavailable", 503),
  );
  app.get("/.well-known/oauth-authorization-server/api/auth", (c) => services.metadata(c.req.raw));
  app.get("/api/v1/consent", (c) => services.confirmation(c.req.raw));
  app.all("/api/auth/*", async (c) => {
    const path = new URL(c.req.raw.url).pathname.slice("/api/auth".length);
    if (!authPaths.has(`${c.req.method} ${path}`)) return c.json({ error: "not_found" }, 404);
    const security = path.startsWith("/passkey/") || path.startsWith("/two-factor/");
    if (
      security &&
      (c.req.method === "GET"
        ? c.req.header("X-IOA-Intent") !== "webauthn"
        : c.req.header("origin") !== origin)
    )
      return c.json({ error: "invalid_origin" }, 403);
    if (
      ["/sign-in/email", "/sign-out", "/oauth2/consent"].includes(path) &&
      c.req.header("origin") !== origin
    )
      return c.json({ error: "invalid_origin" }, 403);
    if (
      security ||
      ["/sign-in/email", "/oauth2/token", "/oauth2/authorize", "/device/code"].includes(path)
    ) {
      if (!(await services.allow(c.req.header("X-Ioa-Peer") ?? "local", path))) {
        c.header("Retry-After", "60");
        return c.json({ error: "rate_limited" }, 429);
      }
    }
    return services.authorize(c.req.raw);
  });
  return app;
}
