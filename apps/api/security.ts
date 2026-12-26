import type { RedisClient } from "bun";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { auth, db, operator, staffRole } from "../../packages/auth/auth";
import { readLoginFailure } from "../../packages/auth/login-failure";
import { email, field, hash, Problem } from "../../packages/auth/review";
import { socialProviderForIssuer } from "../../packages/auth/social";
import { allowedAdmin, permissions, type StaffRole } from "../../packages/auth/staff";
import { record, revokeIdentity } from "../../packages/db/identity";
import { notify } from "../../packages/db/mail";
import {
  apps,
  audit,
  emailAddresses,
  events,
  externalLinks,
  holds,
  outbox,
  verifiedSessions,
} from "../../packages/db/platform";
import { passkey, session, user } from "../../packages/db/schema";
import { changeCredentials } from "./credentials";
import { links } from "./external";
import { myReports } from "./governance";
import { serviceHealth } from "./health";
import { challenge, policy, temporaryPause } from "./launch";
import { factorAuditId, recordLinkedLogin } from "./login-audit";
import { noteLogin } from "./login-failure";
import { budgets, quality } from "./mail-quality";
import { snapshot } from "./management";
import { teamOverview } from "./team";

type Current = typeof auth.$Infer.Session;
type Input = Record<string, unknown>;
const deny = () => Response.json({ error: "forbidden" }, { status: 403 });
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
// 只在服务端确认本次登录方式成功后写入。账号仍须已启用两步验证才能使用受限功能。
export async function confirmSession(tx: Tx, s: Current) {
  if (!s.user.twoFactorEnabled) return;
  await tx
    .insert(verifiedSessions)
    .values({ sessionId: s.session.id, userId: s.user.id })
    .onConflictDoNothing();
}
export async function sessionConfirmed(s: Current) {
  if (!s.user.twoFactorEnabled) return false;
  const [match] = await db
    .select({ id: verifiedSessions.sessionId })
    .from(verifiedSessions)
    .where(
      and(eq(verifiedSessions.sessionId, s.session.id), eq(verifiedSessions.userId, s.user.id)),
    );
  return !!match;
}
export async function adminGate(s: Current, method: string, action: string, operation?: unknown) {
  const role = await staffRole(s.user.id);
  if (!role || !allowedAdmin(role, method, action, operation)) throw new Problem("forbidden", 403);
  if (action === "workspace" && !s.user.twoFactorEnabled)
    throw new Problem("mfa_setup_required", 403);
  if (!(await sessionConfirmed(s))) throw new Problem("mfa_required", 403);
  return role;
}
export async function passwordCheck(headers: Headers, password: unknown) {
  if (typeof password !== "string" || !password || password.length > 128)
    throw new Problem("invalid_password");
  const result = await auth.api.verifyPassword({ headers, body: { password } }).catch(() => null);
  if (!result?.status) throw new Problem("reauth_required", 403);
}
// 需要新会话时仅检查这次响应实际签发的 Cookie，不能回退到浏览器带来的其他会话。
export async function issuedSession(res: Response) {
  const name = (await auth.$context).authCookies.sessionToken.name;
  const cookies = res.headers.getSetCookie().filter((v) => v.startsWith(`${name}=`));
  const [cookie] = cookies;
  if (!cookie || cookies.length !== 1 || cookie.startsWith(`${name}=;`)) return null;
  const headers = new Headers({ cookie: cookie.split(";", 1)[0] ?? "" });
  const current = await auth.api.getSession({ headers });
  return current ? { cookie, current } : null;
}
export function secureAuth(
  cache: RedisClient,
  handler: (req: Request) => Promise<Response>,
  allow: (key: string, path: string) => Promise<boolean>,
) {
  return async (req: Request) => {
    const url = new URL(req.url);
    const path = url.pathname.slice("/api/auth".length);
    const intent = path.startsWith("/passkey/") || path.startsWith("/two-factor/");
    const login = path === "/sign-in/email";
    const consent = path === "/oauth2/consent";
    if (!intent && !login && !consent) return handler(req);
    const input =
      req.method === "POST"
        ? await req
            .clone()
            .json()
            .catch(() => null)
        : {};
    if (
      !input ||
      typeof input !== "object" ||
      (intent &&
        (input.oauth_query || input.trustDevice || input.createSession || input.disableSession))
    )
      return deny();
    if (login) {
      const original = req;
      // 仅归一化密码登录标识。主邮箱、找回路径、OIDC 声明和 MFA 均由原账号决定。
      if (typeof input.email === "string" && input.email.length <= 254) {
        const address = input.email.trim().toLowerCase();
        const [owner] = await db
          .select({ email: user.email })
          .from(emailAddresses)
          .innerJoin(user, eq(emailAddresses.userId, user.id))
          .where(
            and(
              eq(emailAddresses.email, address),
              eq(emailAddresses.primary, false),
              eq(user.emailVerified, true),
            ),
          );
        if (!(await allow(hash(owner?.email ?? address), "identity")))
          return Response.json({ error: "rate_limited" }, { status: 429 });
        if (owner) {
          const headers = new Headers(req.headers);
          headers.delete("content-length");
          req = new Request(req.url, {
            method: "POST",
            headers,
            body: JSON.stringify({ ...input, email: owner.email }),
          });
        }
      } else return Response.json({ error: "invalid_input" }, { status: 400 });
      try {
        await challenge(req.headers.get("X-IOA-Challenge"), "login", original);
      } catch (e) {
        if (e instanceof Problem) return Response.json({ error: e.message }, { status: e.status });
        throw e;
      }
    }
    const verify = path === "/two-factor/verify-totp" || path === "/two-factor/verify-backup-code";
    const passLogin = path === "/passkey/verify-authentication";
    const previous = intent || consent ? await auth.api.getSession({ headers: req.headers }) : null;
    // 已有会话在安全设置中验证动态码时，不能消费其他标签页的登录归属。
    const factorLogin = verify && !previous;
    if (verify && previous) noteLogin(req, { stepUp: true });
    let challengeId: string | undefined;
    if (factorLogin) {
      const name = (await auth.$context).createAuthCookie("two_factor").name;
      try {
        challengeId = factorAuditId(req.headers.get("cookie") ?? "", name);
        noteLogin(req, { challengeId });
      } catch {
        noteLogin(req, { reason: "factor_session" });
        return deny();
      }
    }
    if (intent && !verify && !passLogin && path !== "/passkey/generate-authenticate-options") {
      if (!previous) return deny();
      if (previous.user.twoFactorEnabled && !(await sessionConfirmed(previous))) return deny();
      if (path === "/two-factor/enable" && previous.user.twoFactorEnabled) return deny();
      if (path === "/two-factor/disable" && (await operator(previous.user.id))) return deny();
      if (path === "/passkey/verify-registration" || path === "/passkey/delete-passkey") {
        try {
          await passwordCheck(req.headers, input.password);
        } catch {
          return deny();
        }
      }
    }
    const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
    const res = await handler(req);
    if (!res.ok) {
      // 登录类拒绝统一在网关写入一次，包含提前返回且未进入插件的请求。
      if (!login && !factorLogin && !passLogin && path !== "/passkey/generate-authenticate-options")
        await record(db, path, previous?.user.id, undefined, "denied", requestId);
      return res;
    }
    if (req.method !== "POST") return res;
    if (login && (await res.clone().json()).twoFactorRedirect) return res;
    const issued = await issuedSession(res);
    if (
      (factorLogin && (!issued || !challengeId)) ||
      (passLogin && (!issued || issued.current.session.id === previous?.session.id))
    ) {
      // 插件行为改变时也不能把没有可核对会话的成功响应交给浏览器。
      return Response.json({ error: "service_unavailable" }, { status: 503 });
    }
    const current = issued?.current ?? (await auth.api.getSession({ headers: req.headers }));
    if (!current) return res;
    const uid = current.user.id;
    let message = "";
    if (login || passLogin || verify) {
      const device = hash(
        `${uid}|${req.headers.get("user-agent") ?? ""}|${req.headers.get("X-Ioa-Peer") ?? ""}`,
      );
      if (await cache.send("SET", [`ioa:device:${device}`, "1", "EX", "2592000", "NX"]))
        message = "新设备登录";
    }
    if (intent && !passLogin && (!verify || previous)) message = "账号安全设置已验证或更新";
    if (path === "/two-factor/verify-backup-code") message = "使用了恢复码，请检查两步验证设置";
    if (consent && input.accept && typeof input.oauth_query === "string") {
      const params = new URLSearchParams(input.oauth_query);
      if ((input.scope ?? params.get("scope") ?? "").split(" ").includes("offline_access")) {
        const key = `ioa:offline:${hash(`${uid}|${params.get("client_id")}`)}`;
        if (await cache.send("SET", [key, "1", "EX", "3600", "NX"]))
          message = "应用获得了离线刷新权限";
      }
    }
    const target =
      passLogin && typeof input.response?.id === "string" ? hash(input.response.id) : undefined;
    await db.transaction(async (tx) => {
      if (verify && previous && !previous.user.twoFactorEnabled)
        await tx
          .delete(session)
          .where(and(eq(session.userId, uid), ne(session.id, current.session.id)));
      if (verify || passLogin) await confirmSession(tx, current);
      // 验证和登录共用本次请求 ID。验证记录的目标可反查发起挑战的回调请求。
      const callback = challengeId
        ? await recordLinkedLogin(tx, uid, challengeId, requestId)
        : undefined;
      await record(tx, path, uid, callback ?? target, "ok", requestId);
      if (message) await notify(tx, uid, message);
    });
    return res;
  };
}

// 使用当时的关联 ID 和所有者。解绑后只展示通用事件，不能套用后来重绑的账号。
const auditIdentity = and(
  eq(externalLinks.id, audit.target),
  eq(externalLinks.userId, audit.actor),
);

export async function securityOverview(current: Current) {
  const uid = current.user.id;
  const [keys, activity, aliases, confirmed] = await Promise.all([
    db
      .select({
        id: passkey.id,
        name: passkey.name,
        credential: passkey.credentialID,
        createdAt: passkey.createdAt,
      })
      .from(passkey)
      .where(eq(passkey.userId, uid)),
    db
      .select({
        action: audit.action,
        at: audit.createdAt,
        issuer: externalLinks.issuer,
        result: audit.result,
        target: audit.target,
      })
      .from(audit)
      .leftJoin(externalLinks, auditIdentity)
      .where(eq(audit.actor, uid))
      .orderBy(desc(audit.createdAt), desc(audit.action))
      .limit(10),
    db
      .select()
      .from(emailAddresses)
      .where(and(eq(emailAddresses.userId, uid), eq(emailAddresses.primary, false)))
      .orderBy(emailAddresses.email),
    sessionConfirmed(current),
  ]);
  const lastUses = keys.length
    ? await db
        .select({
          target: audit.target,
          at: sql<Date>`max(${audit.createdAt})`,
        })
        .from(audit)
        .where(
          and(
            eq(audit.actor, uid),
            eq(audit.action, "/passkey/verify-authentication"),
            eq(audit.result, "ok"),
          ),
        )
        .groupBy(audit.target)
    : [];
  return {
    aliases: aliases.map(({ email }) => email),
    recoveryEmail: aliases.find((row) => row.recovery)?.email ?? current.user.email,
    notificationEmail: aliases.find((row) => row.notifications)?.email ?? current.user.email,
    aliasLogin: true,
    enabled: !!current.user.twoFactorEnabled,
    confirmed,
    staffVerified: confirmed && (await operator(uid)),
    keys: keys.map((k) => ({
      id: k.id,
      name: k.name,
      createdAt: k.createdAt,
      lastUsed: lastUses.find((a) => a.target === hash(k.credential))?.at,
    })),
    activity: activity.map(({ action, at, issuer, target, result }) => {
      const failure = readLoginFailure(action, target);
      return {
        action,
        at,
        result,
        step: failure?.step,
        provider: failure?.provider ?? socialProviderForIssuer(issuer),
      };
    }),
  };
}
export async function privateAction(
  cache: RedisClient,
  s: Current,
  headers: Headers,
  action: string,
  data: Input,
) {
  if (
    [
      "password",
      "email-start",
      "email-confirm",
      "alias-start",
      "alias-confirm",
      "alias-remove",
      "alias-settings",
    ].includes(action)
  ) {
    if (s.user.twoFactorEnabled && !(await sessionConfirmed(s)))
      throw new Problem("mfa_required", 403);
    return changeCredentials(cache, s, action, data, headers.get("x-request-id") ?? undefined);
  }
  if (action !== "export" && action !== "close") throw new Problem("not_found", 404);
  await passwordCheck(headers, data.password);
  if (s.user.twoFactorEnabled && !(await sessionConfirmed(s)))
    throw new Problem("mfa_required", 403);
  const uid = s.user.id;
  if (action === "export") {
    const info = await snapshot(s);
    const security = await securityOverview(s);
    await db.transaction(async (tx) => {
      await record(tx, "account.export", uid);
      await notify(tx, uid, "已导出个人资料");
    });
    return {
      user: { id: uid, ...info.me },
      grants: info.grants,
      reports: await myReports(uid),
      devices: info.devices.map((d) => ({ agent: d.agent, current: d.current })),
      external: (await links(s)).rows,
      collaborations: (await teamOverview(s)).shared,
      profile: info.profiles,
      applications: info.applications,
      versions: info.versions,
      security,
    };
  }
  if (data.confirm !== s.user.email || (await operator(uid)))
    throw new Problem("closure_denied", 403);
  return db.transaction(async (tx) => {
    await tx.select().from(user).where(eq(user.id, uid)).for("update");
    const [owned] = await tx
      .select()
      .from(apps)
      .where(and(eq(apps.userId, uid), isNull(apps.archivedAt)))
      .limit(1);
    if (owned) throw new Problem("owned_apps", 409);
    const eraseAt = new Date(Date.now() + 7 * 86400000);
    await tx
      .insert(holds)
      .values({ userId: uid, kind: "closing", reason: "本人申请注销", eraseAt });
    await revokeIdentity(tx, uid);
    await record(tx, "account.closing", uid);
    await notify(tx, uid, "已冻结账号。七天后将清理身份资料，期间可联系管理员申请恢复。");
    return { eraseAt };
  });
}
export async function operations(role: StaffRole, cache: RedisClient) {
  const can = permissions(role);
  const recent = can.audit
    ? await db
        .select({
          id: audit.id,
          actor: audit.actor,
          target: audit.target,
          action: audit.action,
          result: audit.result,
          requestId: audit.requestId,
          issuer: externalLinks.issuer,
          createdAt: audit.createdAt,
        })
        .from(audit)
        .leftJoin(externalLinks, auditIdentity)
        .orderBy(desc(audit.createdAt), desc(audit.action))
        .limit(60)
        .then((rows) =>
          rows.map(({ issuer, ...event }) => {
            const failure = readLoginFailure(event.action, event.target);
            return {
              ...event,
              target: failure ? (failure.callback ?? null) : event.target,
              provider: failure?.provider ?? socialProviderForIssuer(issuer),
              failure,
            };
          }),
        )
    : [];
  const history = can.audit
    ? await db.select().from(events).orderBy(desc(events.createdAt)).limit(30)
    : [];
  if (!can.service)
    return {
      recent,
      history,
      queue: [],
      failures: [],
      health: null,
      mailQuality: [],
      capacity: [],
      policy: null,
      paused: false,
      openAllowed: false,
    };
  const [queue, failures, paused] = await Promise.all([
    db
      .select({ state: outbox.state, total: sql<number>`count(*)::int` })
      .from(outbox)
      .groupBy(outbox.state),
    db
      .select({ id: outbox.id, kind: outbox.kind })
      .from(outbox)
      .where(and(eq(outbox.state, "failed"), gt(outbox.expires, new Date())))
      .limit(20),
    temporaryPause(cache),
  ]);
  const [health, mailQuality, capacity] = await Promise.all([
    serviceHealth(cache),
    quality(db),
    budgets(db),
  ]);
  return {
    recent,
    history,
    queue,
    failures,
    health,
    mailQuality,
    capacity,
    policy: can.moderate ? await policy() : null,
    paused,
    openAllowed: process.env.IOA_REGISTRATION === "public",
  };
}
export async function moderate(s: Current, data: Input, requestId?: string) {
  const reason = field(data.reason, 150);
  const action = field(data.action);
  return db.transaction(async (tx) => {
    if (action === "retry") {
      const [job] = await tx
        .update(outbox)
        .set({ state: "pending", attempts: 0, due: new Date() })
        .where(
          and(
            eq(outbox.id, field(data.id)),
            eq(outbox.state, "failed"),
            gt(outbox.expires, new Date()),
          ),
        )
        .returning({ id: outbox.id });
      if (!job) throw new Problem("stale_request", 409);
      await record(tx, "mail.retry", s.user.id, job.id, "ok", requestId);
      await tx
        .insert(events)
        .values({ userId: s.user.id, target: job.id, action: "mail.retry", reason });
      return { ok: true };
    }
    const [target] = await tx
      .select()
      .from(user)
      .where(eq(user.email, email(data.email)))
      .for("update");
    if (!target || (await operator(target.id))) throw new Problem("forbidden", 403);
    const uid = target.id;
    if (action === "ban") {
      await tx.insert(holds).values({ userId: uid, kind: "banned", reason });
      await revokeIdentity(tx, uid);
    } else if (action === "unban" || action === "restore") {
      const [old] = await tx
        .delete(holds)
        .where(
          and(
            eq(holds.userId, uid),
            eq(holds.kind, action === "restore" ? "closing" : "banned"),
            action === "restore" ? gt(holds.eraseAt, new Date()) : undefined,
          ),
        )
        .returning();
      if (!old) throw new Problem("stale_request", 409);
    } else throw new Problem("invalid_input");
    await tx.insert(events).values({ userId: s.user.id, target: uid, action, reason });
    await record(tx, action, s.user.id, uid, "ok", requestId);
    await notify(tx, uid, action === "ban" ? "账号已暂停使用" : "账号使用已恢复，请重新登录");
    return { ok: true };
  });
}
