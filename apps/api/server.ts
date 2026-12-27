import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { RedisClient } from "bun";
import { auth, db, pool } from "../../packages/auth/auth";
import { catalog } from "../../packages/auth/catalog";
import { origin, required } from "../../packages/config";
import { openApi } from "../../packages/sdk/contract";
import { settings } from "./launch";
import { publicLoginOptions, renderLoginPage } from "./login-page";
import { prepareEvents, receiveEvents } from "./mail-feedback";
import { receivers } from "./mail-http";
import { metrics, observe } from "./metrics";
import { platform } from "./platform";
import { bearer, confirmation, machineResource, provider } from "./provider";
import { router } from "./routes";
import { secureAuth } from "./security";
import { finishSocial } from "./social";

const valkey = new RedisClient(required("VALKEY_URL"));
const limiter =
  "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n";
async function allow(ip: string, path: string, perMinute?: number) {
  const n = await Promise.race([
    valkey.send("EVAL", [limiter, "1", `ioa:rate:${path}:${ip}`]),
    Bun.sleep(1500).then(() => undefined),
  ]);
  if (n === undefined || n === null) throw new Error("rate service unavailable");
  const limits: Record<string, number> = {
    "/sign-in/email": 12,
    registration: 12,
    social: 18,
    identity: 10,
    "device-review": 20,
    "/device/code": 15,
    recover: 3,
    reauth: 6,
    "client-rotation": 10,
    "/two-factor/verify-totp": 12,
    "/two-factor/verify-backup-code": 8,
    "report-submit": 5,
  };
  return Number(n) <= (process.env.IOA_BENCH === "1" ? 20000 : (perMinute ?? limits[path] ?? 90));
}
const app = router(
  {
    loginOptions: publicLoginOptions(settings),
    social: (c, name) => finishSocial(c, valkey, name),
    authorize: secureAuth(valkey, provider(valkey), allow),
    confirmation,
    allow,
    metadata: oauthProviderAuthServerMetadata(auth),
    async healthy() {
      return Promise.race([
        Promise.all([pool.query('SELECT 1 FROM "user" LIMIT 1'), valkey.send("PING", [])]).then(
          ([, pong]) => pong === "PONG",
        ),
        Bun.sleep(1500).then(() => false),
      ]);
    },
  },
  origin,
);
const page = renderLoginPage(await Bun.file(`${import.meta.dir}/login.html`).text(), settings);
app.get("/login", (c) => c.html(page));
const hooks = receivers(process.env);
app.post("/api/mail/events/:provider", async (c) => {
  const name = c.req.param("provider");
  const receive = hooks.get(name);
  if (!receive) return c.body(null, 404);
  if (!(await allow(c.req.header("X-Ioa-Peer") ?? "local", `mail-event-${name}`, 600)))
    return c.body(null, 429);
  let events: ReturnType<typeof prepareEvents>;
  try {
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      await c.req.arrayBuffer(),
    );
    events = prepareEvents(required("IOA_MAIL_KEY"), name, receive(c.req.raw.headers, raw));
  } catch {
    return c.body(null, 401);
  }
  await receiveEvents(db, name, events);
  return c.text("ok", 200);
});
app.route("/api/v1", platform(valkey, allow));
app.get("/api/v1/catalog", (c) => c.json(catalog));
app.get("/open/v1/openapi.json", (c) => c.json(openApi(origin)));
app.get("/open/v1/me", (c) => bearer(c.req.raw, allow));
app.get("/open/v1/grant", (c) => bearer(c.req.raw, allow));
app.get("/open/v1/app", (c) => machineResource(c.req.raw, valkey, allow));
app.get("/open/v1/usage", (c) => machineResource(c.req.raw, valkey, allow));
app.post("/open/v1/app/revoke", (c) => machineResource(c.req.raw, valkey, allow));
app.get("/metrics", async (c) => c.text(await metrics(valkey)));
const http = Bun.serve({
  hostname: "0.0.0.0",
  port: 3000,
  fetch: observe(valkey, app.fetch, allow),
  maxRequestBodySize: 1024 * 1024,
});
console.log("iOA ready on", http.port, Bun.version);
process.once("SIGTERM", async () => {
  await http.stop();
  valkey.close();
  await pool.end();
});
