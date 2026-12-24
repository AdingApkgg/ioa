import { DEVICE_CODE_GRANT_TYPE, verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { RedisClient } from "bun";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { auth, db } from "../../packages/auth/auth";
import { quotaDefaults } from "../../packages/auth/catalog";
import { signedParameters, validConsent } from "../../packages/auth/policy";
import { hash, validRequest } from "../../packages/auth/review";
import { origin, resource } from "../../packages/config";
import {
  apps,
  developers,
  holds,
  quotas,
  revisions,
  testers,
  usage,
} from "../../packages/db/platform";
import { oauthConsent, user } from "../../packages/db/schema";
import { afterConsent, currentGrant } from "./management";
import { count } from "./metrics";
import { track } from "./traces";

const error = (error: string, status = 400) => Response.json({ error }, { status });
const throttled = () =>
  Response.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
const keys = createRemoteJWKSet(new URL("http://127.0.0.1:3000/api/auth/jwks"));
export async function binding(clientId: string) {
  const [row] = await db
    .select({
      app: apps,
      version: revisions,
      publisher: developers.publisher,
      perMinute: quotas.perMinute,
    })
    .from(revisions)
    .innerJoin(apps, eq(apps.id, revisions.appId))
    .innerJoin(developers, eq(developers.userId, apps.userId))
    .leftJoin(
      quotas,
      and(
        eq(quotas.appId, apps.id),
        eq(quotas.environment, revisions.environment),
        eq(quotas.userId, apps.userId),
      ),
    )
    .leftJoin(holds, eq(holds.userId, apps.userId))
    .where(
      and(
        eq(revisions.clientId, clientId),
        eq(revisions.status, "active"),
        eq(developers.status, "approved"),
        isNull(holds.userId),
      ),
    );
  return row && !row.app.paused && !row.app.archivedAt ? row : null;
}
type Binding = NonNullable<Awaited<ReturnType<typeof binding>>>;
export async function eligible({ app, version }: Binding, userId: string) {
  if (version.environment === "production" || app.userId === userId) return true;
  const [member] = await db
    .select()
    .from(testers)
    .where(and(eq(testers.appId, app.id), eq(testers.userId, userId)));
  return !!member;
}

async function access(token: string) {
  const result = await jwtVerify(token, keys, {
    algorithms: ["EdDSA"],
    issuer: `${origin}/api/auth`,
    audience: resource,
    typ: "at+jwt",
    requiredClaims: ["azp", "iat", "exp", "sub", "scope", "ioa_grant"],
  }).catch(() => null);
  const p = result?.payload;
  if (
    !p?.sub ||
    typeof p.azp !== "string" ||
    typeof p.scope !== "string" ||
    typeof p.ioa_grant !== "string"
  )
    return;
  const b = await binding(p.azp);
  if (!b || !(await eligible(b, p.sub))) return;
  const [grant] = await db
    .select({
      scopes: oauthConsent.scopes,
      grantedAt: oauthConsent.updatedAt,
      sub: user.id,
      name: user.name,
      image: user.image,
    })
    .from(oauthConsent)
    .innerJoin(user, eq(user.id, oauthConsent.userId))
    .where(
      and(eq(oauthConsent.id, p.ioa_grant), eq(oauthConsent.clientId, p.azp), eq(user.id, p.sub)),
    );
  const scopes = p.scope.split(" ");
  if (!grant || !scopes.every((s) => grant.scopes.includes(s) && b.version.scopes.includes(s)))
    return;
  return {
    ...grant,
    scopes,
    version: b.version.id,
    client: p.azp,
    grantId: p.ioa_grant,
    environment: b.version.environment,
    quotaKey: hash(b.app.id),
    perMinute: b.perMinute ?? quotaDefaults[b.version.environment],
  };
}
export async function bearer(
  req: Request,
  allow?: (key: string, path: string, perMinute?: number) => Promise<boolean>,
) {
  const raw = req.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  const claims = raw && (await access(raw));
  if (!claims)
    return Response.json(
      { error: "invalid_token" },
      { status: 401, headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' } },
    );
  const path = new URL(req.url).pathname;
  track(
    req,
    claims.version,
    path.endsWith("/userinfo") ? "userinfo" : path.endsWith("/grant") ? "grant" : "me",
  );
  if (path.endsWith("/userinfo")) return auth.handler(req);
  const detail = new URL(req.url).pathname === "/open/v1/grant";
  const scope = detail ? "grant:read" : "account:read";
  if (!claims.scopes.includes(scope)) {
    await count(claims.client, detail ? "grant" : "account", 403);
    return Response.json(
      { error: "insufficient_scope" },
      {
        status: 403,
        headers: { "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scope}"` },
      },
    );
  }
  const limited =
    allow && !(await allow(claims.quotaKey, `account-${claims.environment}`, claims.perMinute));
  await count(claims.client, detail ? "grant" : "account", limited ? 429 : 200);
  if (limited) return throttled();
  if (detail)
    return Response.json({
      client_id: claims.client,
      scopes: claims.scopes,
      granted_at: claims.grantedAt,
    });
  return Response.json({ sub: claims.sub, name: claims.name, image: claims.image });
}

async function signed(query: string) {
  const params = signedParameters(new URLSearchParams(query));
  if (
    !(await verifyOAuthQueryParams(params.toString(), (await auth.$context).secret).catch(
      () => false,
    ))
  )
    return;
  const b = await binding(params.get("client_id") ?? "");
  if (
    !b ||
    !validConsent(params, b.version.callback) ||
    !validRequest(params, b.version, resource) ||
    params.get("prompt") !== "consent"
  )
    return;
  return { b, params };
}
export async function confirmation(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return error("login_required", 401);
  const s = await signed(new URL(req.url).search);
  if (!s) return error("invalid_request");
  const { params, b } = s;
  if (!(await eligible(b, session.user.id))) return error("access_denied", 403);
  const { purpose, privacy, homepage, environment, callback } = b.version;
  return Response.json({
    name: b.app.name,
    icon: b.version.icon,
    host: new URL(callback).host,
    publisher: b.publisher,
    purpose,
    privacy,
    homepage,
    environment,
    email: session.user.email,
    scopes: params.get("scope")?.split(" "),
    query: params.toString(),
  });
}

export function provider(cache: RedisClient) {
  return async (req: Request) => {
    const url = new URL(req.url);
    const path = url.pathname.slice("/api/auth".length);
    if (path === "/device/code") {
      if (
        req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded" ||
        req.headers.has("authorization")
      )
        return error("invalid_request");
      const q = new URLSearchParams(await req.text());
      if (
        [...q.keys()].some(
          (k) => !["scope", "client_id", "resource"].includes(k) || q.getAll(k).length !== 1,
        ) ||
        q.get("resource") !== resource
      )
        return error("invalid_request");
      const b = await binding(q.get("client_id") ?? "");
      if (b) track(req, b.version.id, "device");
      if (b?.version.kind !== "device") return error("unauthorized_client");
      const scopes = (q.get("scope") ?? "").split(" ");
      if (
        !scopes.includes("openid") ||
        new Set(scopes).size !== scopes.length ||
        !scopes.every((x) => b.version.scopes.includes(x))
      )
        return error("invalid_scope");
      const headers = new Headers(req.headers);
      headers.delete("content-length");
      headers.delete("cookie");
      headers.set("content-type", "application/json");
      return auth.handler(
        new Request(req.url, {
          headers,
          method: "POST",
          body: JSON.stringify(Object.fromEntries(q)),
        }),
      );
    }
    if (path === "/oauth2/userinfo") return bearer(req);
    if (path === "/oauth2/authorize") {
      const q = url.searchParams;
      const b = await binding(q.get("client_id") ?? "");
      if (b) track(req, b.version.id, "authorize");
      if (!b || b.version.kind === "machine" || b.version.kind === "device")
        return error("unauthorized_client");
      if (
        q
          .get("scope")
          ?.split(" ")
          .some((s) => !b.version.scopes.includes(s))
      )
        return error("invalid_scope");
      if (
        !validRequest(q, b.version, resource) ||
        q.getAll("prompt").length > 1 ||
        (q.has("prompt") && q.get("prompt") !== "consent")
      )
        return error("invalid_request");
      const session = await auth.api.getSession({ headers: req.headers });
      if (session && !(await eligible(b, session.user.id))) return error("access_denied", 403);
      // 受邀联调强制显式同意，所有授权码经同一个确认入口登记。
      q.set("prompt", "consent");
      return auth.handler(new Request(url, { headers: req.headers }));
    }
    if (path === "/sign-in/email" || path === "/oauth2/consent") {
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
        return error("invalid_request");
      const data = await req
        .clone()
        .json()
        .catch(() => null);
      if (!data || typeof data !== "object") return error("invalid_request");
      if (path === "/sign-in/email" && !data.oauth_query) {
        if (Object.keys(data).some((k) => !["email", "password"].includes(k)))
          return error("invalid_request");
        return auth.handler(req);
      }
      const s = typeof data.oauth_query === "string" && (await signed(data.oauth_query));
      if (!s) return error("invalid_request");
      const { b, params } = s;
      const login = path === "/sign-in/email";
      if (!login) track(req, b.version.id, data.accept === false ? "deny" : "consent");
      const session = login ? null : await auth.api.getSession({ headers: req.headers });
      if (
        !login &&
        (!session || !(await eligible(b, session.user.id)) || typeof data.accept !== "boolean")
      )
        return error("access_denied", 403);
      // 只重建允许的请求字段；插件看不到未签名的扩权参数。
      const headers = new Headers(req.headers);
      headers.delete("content-length");
      headers.set("accept", "application/json");
      const requested = params.get("scope")?.split(" ") ?? [];
      const selected =
        data.scope === undefined
          ? requested
          : typeof data.scope === "string"
            ? data.scope.split(" ")
            : [];
      if (
        !login &&
        data.accept &&
        (!selected.includes("openid") ||
          !selected.every((s: string) => requested.includes(s)) ||
          new Set(selected).size !== selected.length)
      )
        return error("invalid_scope");
      const body = login
        ? { email: data.email, password: data.password }
        : { accept: data.accept, scope: data.accept ? selected.join(" ") : undefined };
      const clientId = b.version.clientId ?? "";
      const previous =
        session && data.accept ? await currentGrant(session.user.id, clientId) : undefined;
      const res = await auth.handler(
        new Request(req.url, {
          method: "POST",
          headers,
          body: JSON.stringify(login ? body : { ...body, oauth_query: params.toString() }),
        }),
      );
      if (!res.ok || login || !data.accept || !session) return res;
      const answer = await res.clone().json();
      const dest = new URL(answer.redirect_uri ?? answer.redirectURI ?? answer.url, origin);
      const code = dest.searchParams.get("code");
      const grant = await afterConsent(session.user.id, clientId, previous);
      if (!grant || !code || dest.origin + dest.pathname !== b.version.callback)
        return error("invalid_request");
      await cache.send("SET", [
        `ioa:code:${hash(code)}`,
        JSON.stringify({ grant: grant.id, sub: session.user.id, client: grant.clientId }),
        "EX",
        "60",
      ]);
      return res;
    }
    if (path === "/oauth2/token") {
      if (
        req.headers.has("authorization") ||
        req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded"
      )
        return error("invalid_request");
      const q = new URLSearchParams(await req.clone().text());
      const client = q.get("client_id") ?? "";
      const b = await binding(client);
      if (!b) return error("unauthorized_client");
      track(req, b.version.id, q.get("grant_type") === "refresh_token" ? "refresh" : "token");
      if ([...q.keys()].some((k) => q.getAll(k).length !== 1) || q.get("resource") !== resource)
        return error("invalid_target");
      let expected: string | undefined;
      const grant = q.get("grant_type");
      if (b.version.kind === "machine") {
        if (grant !== "client_credentials") return error("unauthorized_client");
        const scopes = (q.get("scope") ?? "").split(" ");
        if (
          !scopes.every((x) => b.version.scopes.includes(x)) ||
          new Set(scopes).size !== scopes.length
        )
          return error("invalid_scope");
        const res = await auth.handler(req);
        if (!res.ok) return res;
        const result = await res.clone().json();
        const identity = await machineIdentity(result.access_token);
        if (!identity || identity.client !== client || result.refresh_token || result.id_token)
          return error("invalid_grant");
        await cache.send("SET", [identity.key, "1", "EX", "600"]);
        return res;
      }
      if (b.version.kind === "device") {
        if (grant !== DEVICE_CODE_GRANT_TYPE || q.has("scope")) return error("unauthorized_client");
      } else if (grant === "authorization_code") {
        const key = `ioa:code:${hash(q.get("code") ?? "")}`;
        const saved = await cache.send("GET", [key]);
        if (!saved || q.get("redirect_uri") !== b.version.callback) return error("invalid_grant");
        const record = JSON.parse(String(saved));
        if (record.client !== client || !(await eligible(b, record.sub)))
          return error("invalid_grant");
        const [stillGranted] = await db
          .select({ id: oauthConsent.id })
          .from(oauthConsent)
          .where(
            and(
              eq(oauthConsent.id, record.grant),
              eq(oauthConsent.userId, record.sub),
              eq(oauthConsent.clientId, client),
            ),
          );
        if (!stillGranted) return error("invalid_grant");
        expected = record.grant;
      } else if (grant !== "refresh_token") return error("unsupported_grant_type");
      const res = await auth.handler(req);
      if (!res.ok) return res;
      const token = (await res.clone().json()).access_token;
      const claims = typeof token === "string" && (await access(token));
      if (!claims || claims.client !== client || (expected && claims.grantId !== expected))
        return error("invalid_grant");
      return res;
    }
    return auth.handler(req);
  };
}

async function machineIdentity(token: string) {
  const verified = await jwtVerify(token, keys, {
    algorithms: ["EdDSA"],
    issuer: `${origin}/api/auth`,
    audience: resource,
    typ: "at+jwt",
    requiredClaims: ["sub", "azp", "client_id", "jti", "scope", "exp", "iat"],
  }).catch(() => null);
  const p = verified?.payload;
  if (
    !p?.sub ||
    p.sub !== p.azp ||
    p.client_id !== p.sub ||
    typeof p.scope !== "string" ||
    p.ioa_grant ||
    !p.jti
  )
    return;
  const b = await binding(p.sub);
  const scopes = p.scope.split(" ");
  if (b?.version.kind !== "machine" || !scopes.every((scope) => b.version.scopes.includes(scope)))
    return;
  return { b, client: p.sub, key: `ioa:machine:${hash(p.jti)}`, scopes };
}
export async function machineResource(
  req: Request,
  cache: RedisClient,
  allow: (key: string, path: string, perMinute?: number) => Promise<boolean>,
) {
  const raw = req.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  const actor = raw && (await machineIdentity(raw));
  if (!actor || !(await cache.send("GET", [actor.key]))) return error("invalid_token", 401);
  track(
    req,
    actor.b.version.id,
    req.method === "POST"
      ? "revoke"
      : new URL(req.url).pathname.endsWith("/usage")
        ? "usage"
        : "app",
  );
  if (req.method === "POST") {
    // 读取配额耗尽时仍须能独立撤销机器令牌。
    if (!(await allow(hash(actor.client), "machine-revoke"))) return throttled();
    await cache.send("DEL", [actor.key]);
    return new Response(null, { status: 204 });
  }
  const stats = new URL(req.url).pathname.endsWith("/usage");
  const permitted = actor.scopes.includes(stats ? "usage:read" : "app:read");
  const { environment } = actor.b.version;
  const limited =
    permitted &&
    !(await allow(
      hash(actor.b.app.id),
      `account-${environment}`,
      actor.b.perMinute ?? quotaDefaults[environment],
    ));
  await count(actor.client, stats ? "usage" : "app", !permitted ? 403 : limited ? 429 : 200);
  if (!permitted) return error("insufficient_scope", 403);
  if (limited) return throttled();
  if (!stats)
    return Response.json({
      client_id: actor.client,
      name: actor.b.app.name,
      environment: actor.b.version.environment,
      publisher: actor.b.publisher,
    });
  const rows = await db
    .select({
      action: usage.action,
      status: usage.status,
      calls: sql<number>`sum(${usage.calls})::int`,
    })
    .from(usage)
    .where(
      and(eq(usage.clientId, actor.client), gt(usage.hour, new Date(Date.now() - 7 * 86400000))),
    )
    .groupBy(usage.action, usage.status);
  return Response.json({ client_id: actor.client, rows });
}
