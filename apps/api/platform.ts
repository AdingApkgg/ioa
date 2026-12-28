import type { RedisClient } from "bun";
import { Hono } from "hono";
import { auth } from "../../packages/auth/auth";
import { email, hash, Problem } from "../../packages/auth/review";
import { isSocialProvider } from "../../packages/auth/social";
import { permissions } from "../../packages/auth/staff";
import { origin as base, mailDisabled, origin, production } from "../../packages/config";
import { deviceDecision } from "./device";
import { externalAction, finishLink, links } from "./external";
import { decideReport, myReports, reportQueue, setQuota, submitReport } from "./governance";
import { challenge, settings, statusSnapshot, updatePolicy } from "./launch";
import { noteLogin } from "./login-failure";
import { develop, personal, review, snapshot } from "./management";
import { binding } from "./provider";
import { registration, registrationFlags } from "./registration";
import {
  adminGate,
  moderate,
  operations,
  passwordCheck,
  privateAction,
  securityOverview,
  sessionConfirmed,
} from "./security";
import { availableProviders, startSocial } from "./social";
import { teamAction, teamOverview } from "./team";
import { readTraces } from "./traces";
import { statistics, usageSummary, usageTrend } from "./usage";

export function platform(
  cache: RedisClient,
  allow: (ip: string, path: string) => Promise<boolean>,
) {
  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof Problem) return c.json({ error: err.message }, err.status);
    console.error("platform unavailable", err.name, c.req.routePath);
    return c.json({ error: "service_unavailable" }, 503);
  });
  app.use("*", async (c, next) => {
    if (c.req.method === "POST") {
      if (c.req.header("Origin") !== origin) throw new Problem("invalid_origin", 403);
      if (c.req.header("Content-Type")?.split(";")[0] !== "application/json")
        throw new Problem("invalid_input");
      if (
        !(await allow(
          c.req.header("X-Ioa-Peer") ?? "local",
          c.req.path.startsWith("/api/v1/register") ? "registration" : "management",
        ))
      )
        throw new Problem("rate_limited", 429);
    }
    await next();
  });
  async function usage(userId: string, params = new URLSearchParams()) {
    if (!(await allow(userId, "usage-read"))) throw new Problem("rate_limited", 429);
    return params.size ? usageTrend(userId, params) : usageSummary(userId);
  }

  // 首屏一次读取会话。只组合当前页面需要的数据，后台仍逐项按角色隔离。
  app.get("/workspace/:section", async (c) => {
    const section = c.req.param("section");
    const s = await account(c.req.raw);
    const uid = s.user.id;
    if (section === "account") {
      const [data, mine] = await Promise.all([snapshot(s, false, "account"), myReports(uid, 30)]);
      return c.json({ data, mine });
    }
    if (section === "security") {
      const [data, extra, panel] = await Promise.all([
        snapshot(s, false, "header"),
        securityOverview(s),
        links(s),
      ]);
      return c.json({ data, extra, panel: { ...panel, providers: availableProviders() } });
    }
    if (section === "developer") {
      const data = await snapshot(s, false, "apps");
      if (data.role && data.role !== "admin") throw new Problem("staff_only", 403);
      // 统计有单独的读取限流。暂时不可用时，仍可管理应用。
      const [panel, extra] = await Promise.all([teamOverview(s), usage(uid).catch(() => null)]);
      return c.json({ data, panel, extra });
    }
    if (section === "admin") {
      const role = await adminGate(s, "GET", "workspace");
      const can = permissions(role);
      const [data, extra, queue] = await Promise.all([
        snapshot(s, can.review, can.review ? "apps" : "header"),
        can.audit || can.service ? operations(role, cache) : null,
        can.review ? reportQueue(uid) : [],
      ]);
      if (data.role !== role) throw new Problem("forbidden", 403);
      return c.json({ data, extra, queue });
    }
    throw new Problem("not_found", 404);
  });
  app.get("/team", async (c) => c.json(await teamOverview(await account(c.req.raw))));
  app.get("/external", async (c) =>
    c.json({ ...(await links(await account(c.req.raw))), providers: availableProviders() }),
  );
  app.get("/external/callback", async (c) => {
    try {
      const s = await account(c.req.raw);
      if (s.user.twoFactorEnabled && !(await sessionConfirmed(s)))
        throw new Problem("mfa_required", 403);
      await finishLink(s, cache, new URL(c.req.url).searchParams);
      return c.redirect("/security?link=ok", 303);
    } catch {
      return c.redirect("/security?link=failed", 303);
    }
  });
  app.get("/me", async (c) => c.json(await snapshot(await account(c.req.raw))));
  app.get("/me/reports", async (c) =>
    c.json(await myReports((await account(c.req.raw)).user.id, 30)),
  );
  app.get("/admin/reports", async (c) => {
    const s = await account(c.req.raw);
    await adminGate(s, "GET", "reports");
    return c.json(await reportQueue(s.user.id));
  });
  app.get("/admin/reviews", async (c) => {
    const s = await account(c.req.raw);
    await adminGate(s, "GET", "reviews");
    return c.json(await snapshot(s, true));
  });
  app.get("/admin/operations", async (c) => {
    const s = await account(c.req.raw);
    const role = await adminGate(s, "GET", "operations");
    return c.json(await operations(role, cache));
  });
  app.get("/security", async (c) => c.json(await securityOverview(await account(c.req.raw))));
  app.get("/developer/traces", async (c) => {
    const s = await account(c.req.raw);
    if (!(await allow(s.user.id, "trace-read"))) throw new Problem("rate_limited", 429);
    const bound = await binding(c.req.query("client_id") ?? "");
    if (!bound || bound.app.userId !== s.user.id) throw new Problem("not_found", 404);
    return c.json({ rows: await readTraces(cache, bound.version.id) });
  });
  app.get("/developer/stats", async (c) => {
    const { user } = await account(c.req.raw);
    return c.json(await statistics(user.id));
  });
  app.get("/developer/usage", async (c) => {
    const { user } = await account(c.req.raw);
    return c.json(await usage(user.id, new URL(c.req.url).searchParams));
  });
  // 登录只需当前实例的公开配置，不能因注册策略或暂停开关读取失败而阻塞。
  app.get("/login-options", (c) => {
    if (production && settings.siteKey && c.req.header("Sec-Fetch-Site") === "same-origin")
      Bun.dns.prefetch("challenges.cloudflare.com");
    const { siteKey, github, google, discord, telegram } = settings;
    return c.json({ siteKey, github, google, discord, telegram, mailAvailable: !mailDisabled });
  });
  app.get("/registration", async (c) => {
    return c.json({
      ...(await registrationFlags(cache)),
      mailAvailable: !mailDisabled,
      ...settings,
    });
  });
  app.get("/status", async (c) => c.json(await statusSnapshot(cache)));
  app.post("/:area/:action", async (c) => {
    const { area, action } = c.req.param();
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Problem("invalid_input");
    if (
      mailDisabled &&
      (area === "register" ||
        area === "recover" ||
        (area === "security" &&
          (action.startsWith("email-") || ["alias-start", "alias-confirm"].includes(action))))
    )
      throw new Problem("mail_disabled", 403);
    if (area === "register" && ["send", "confirm"].includes(action))
      return c.json(await registration(cache, body, action === "send"));
    if (area === "recover") {
      if (action === "request") {
        const address = email(body.email);
        if (!(await allow(hash(address), "recover"))) throw new Problem("rate_limited", 429);
        await challenge(body.challenge, "recover");
        await auth.api.requestPasswordReset({
          body: { email: address, redirectTo: `${base}/recover` },
        });
        return c.json({ ok: true });
      }
      if (action === "reset") {
        if (
          typeof body.token !== "string" ||
          !body.token ||
          typeof body.password !== "string" ||
          body.password.length < 12 ||
          body.password.length > 128
        )
          throw new Problem("invalid_input");
        const done = await auth.api
          .resetPassword({ body: { token: body.token, newPassword: body.password } })
          .catch(() => null);
        if (!done) throw new Problem("invalid_link");
        return c.json({ ok: true });
      }
    }
    if (area === "social" && action === "start") {
      if (isSocialProvider(body.provider)) noteLogin(c.req.raw, { provider: body.provider });
      if (!(await allow(c.req.header("X-Ioa-Peer") ?? "local", "social")))
        throw new Problem("rate_limited", 429);
      if (await auth.api.getSession({ headers: c.req.raw.headers }))
        throw new Problem("already_signed_in", 409);
      await challenge(body.challenge, "login", c.req.raw);
      return startSocial(c, cache, body.provider, null);
    }
    const current = await account(c.req.raw);
    if (area === "device") {
      if (!(await allow(current.user.id, "device-review"))) throw new Problem("rate_limited", 429);
      return c.json(await deviceDecision(current, c.req.raw.headers, cache, action, body));
    }
    if (area === "team") {
      if (!(await sessionConfirmed(current))) throw new Problem("mfa_required", 403);
      return c.json(await teamAction(current, action, body));
    }
    if (area === "external") {
      if (!(await allow(current.user.id, "reauth"))) throw new Problem("rate_limited", 429);
      if (current.user.twoFactorEnabled && !(await sessionConfirmed(current)))
        throw new Problem("mfa_required", 403);
      await passwordCheck(c.req.raw.headers, body.password);
      if (action === "start" && body.provider !== undefined)
        return startSocial(c, cache, body.provider, current);
      return c.json(await externalAction(current, cache, action, body));
    }
    if (area === "security") {
      if (!(await allow(current.user.id, "reauth"))) throw new Problem("rate_limited", 429);
      return c.json(await privateAction(cache, current, c.req.raw.headers, action, body));
    }
    if (area === "admin") {
      await adminGate(current, "POST", action, body.action);
      if (action === "policy")
        return c.json(await updatePolicy(current.user.id, body, c.req.header("X-Request-Id")));
      if (action === "quotas")
        return c.json(await setQuota(current.user.id, body, c.req.header("X-Request-Id")));
      if (action === "reports")
        return c.json(await decideReport(current.user.id, body, c.req.header("X-Request-Id")));
      if (action === "moderate")
        return c.json(await moderate(current, body, c.req.header("X-Request-Id")));
      return c.json(await review(current, c.req.raw.headers, action, body));
    }
    if (
      area === "developer" &&
      (action === "claim" || action === "rotate" || action === "archive")
    ) {
      if (!(await sessionConfirmed(current))) throw new Problem("mfa_required", 403);
      if (action === "rotate" && !(await allow(current.user.id, "client-rotation")))
        throw new Problem("rate_limited", 429);
    }
    if (area === "me" && action === "reports") {
      if (!(await allow(current.user.id, "report-submit"))) throw new Problem("rate_limited", 429);
      return c.json(await submitReport(current.user.id, body, c.req.header("X-Request-Id")));
    }
    if (area === "me")
      return c.json(await personal(current, action, body, c.req.header("X-Request-Id")));
    if (area === "developer")
      return c.json(await develop(current, action, body, undefined, c.req.header("X-Request-Id")));
    throw new Problem("not_found", 404);
  });
  return app;
}
async function account(req: Request) {
  const current = await auth.api.getSession({ headers: req.headers });
  if (!current?.user.emailVerified) throw new Problem("login_required", 401);
  return current;
}
