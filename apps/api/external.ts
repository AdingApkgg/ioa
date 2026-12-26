import { createHash, randomBytes } from "node:crypto";
import type { RedisClient } from "bun";
import { and, eq } from "drizzle-orm";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { type auth, db } from "../../packages/auth/auth";
import { field, hash, Problem } from "../../packages/auth/review";
import { origin, production, required } from "../../packages/config";
import { record } from "../../packages/db/identity";
import { notify } from "../../packages/db/mail";
import { externalLinks, holds } from "../../packages/db/platform";
import { account, user } from "../../packages/db/schema";

type Current = typeof auth.$Infer.Session;
const redirect = `${origin}/api/v1/external/callback`;
const random = () => randomBytes(32).toString("base64url");
const stateKey = (s: Current, state: string) => `ioa:link:${hash(`${s.session.id}|${state}`)}`;
const issuer = process.env.IOA_LINK_ISSUER;
const fixture = !production && process.env.IOA_P3_PEER === "1";
function endpoint(raw: string, front = false) {
  if (!issuer) throw new Problem("link_disabled");
  const url = new URL(raw);
  if (url.origin !== issuer || url.username || url.password || url.hash || url.search)
    throw new Problem("invalid_provider");
  if (fixture && /^http:\/\/127\.0\.0\.1:\d+$/.test(issuer))
    return front ? url : new URL(`http://peer:3100${url.pathname}`);
  if (url.protocol !== "https:") throw new Problem("invalid_provider");
  return url;
}
async function config() {
  const r = await fetch(endpoint(`${issuer}/.well-known/openid-configuration`), {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Problem("invalid_provider");
  const doc = await r.json();
  if (doc.issuer !== issuer) throw new Problem("invalid_provider");
  return {
    authorize: endpoint(doc.authorization_endpoint, true),
    token: endpoint(doc.token_endpoint),
    keys: endpoint(doc.jwks_uri),
    client: required("IOA_LINK_CLIENT_ID"),
  };
}
export async function links(s: Current) {
  const rows = await db
    .select({ id: externalLinks.id, issuer: externalLinks.issuer, at: externalLinks.createdAt })
    .from(externalLinks)
    .where(eq(externalLinks.userId, s.user.id));
  return { issuer: issuer || null, rows };
}
export async function externalAction(
  s: Current,
  cache: RedisClient,
  action: string,
  data: Record<string, unknown>,
) {
  if (action === "unlink") {
    return db.transaction(async (tx) => {
      const [password] = await tx
        .select({ configured: account.password })
        .from(account)
        .where(and(eq(account.userId, s.user.id), eq(account.providerId, "credential")));
      if (!password?.configured) throw new Problem("last_identity", 409);
      const [row] = await tx
        .delete(externalLinks)
        .where(and(eq(externalLinks.id, field(data.id)), eq(externalLinks.userId, s.user.id)))
        .returning();
      if (!row) throw new Problem("not_found", 404);
      await record(tx, "identity.unlink", s.user.id, row.id);
      await notify(tx, s.user.id, "已解绑外部账号");
      return { ok: true };
    });
  }
  if (action !== "start" || !issuer) throw new Problem("link_disabled");
  const { client, authorize } = await config();
  const nonce = random(),
    verifier = random(),
    state = random();
  await cache.send("SET", [
    stateKey(s, state),
    JSON.stringify({ nonce, verifier, issuer }),
    "EX",
    "300",
    "NX",
  ]);
  authorize.search = new URLSearchParams({
    client_id: client,
    redirect_uri: redirect,
    response_type: "code",
    scope: "openid",
    prompt: "login",
    nonce,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();
  return { url: authorize.href };
}
export async function finishLink(s: Current, cache: RedisClient, query: URLSearchParams) {
  if (
    !issuer ||
    query.has("error") ||
    query.getAll("state").length !== 1 ||
    query.getAll("code").length !== 1 ||
    (query.has("iss") && (query.getAll("iss").length !== 1 || query.get("iss") !== issuer))
  )
    throw new Problem("invalid_link");
  const saved = await cache.send("GETDEL", [stateKey(s, field(query.get("state")))]);
  if (!saved) throw new Problem("invalid_link");
  const pending = JSON.parse(String(saved));
  if (pending.issuer !== issuer) throw new Problem("invalid_link");
  const { client, token, keys } = await config();
  const res = await fetch(token, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: field(query.get("code"), 2048),
      client_id: client,
      client_secret: required("IOA_LINK_CLIENT_SECRET"),
      redirect_uri: redirect,
      code_verifier: pending.verifier,
    }),
  });
  if (!res.ok) throw new Problem("invalid_link");
  const jwt = (await res.json()).id_token;
  const { payload: p } = await jwtVerify(jwt, createRemoteJWKSet(keys), {
    issuer,
    audience: client,
    algorithms: ["RS256", "ES256", "EdDSA"],
    requiredClaims: ["nonce", "sub", "iat", "exp"],
    maxTokenAge: "5m",
  });
  if (
    p.nonce !== pending.nonce ||
    (p.azp !== undefined && p.azp !== client) ||
    (Array.isArray(p.aud) && p.aud.length > 1 && p.azp !== client) ||
    typeof p.sub !== "string" ||
    !p.sub ||
    p.sub.length > 255
  )
    throw new Problem("invalid_link");
  await bindIdentity(s, issuer, p.sub);
}
export async function bindIdentity(
  s: Current,
  issuer: string,
  subject: string,
  requestId?: string,
) {
  // 只关联不可变的 issuer + sub。外部邮箱不参与匹配，也不保留外部令牌。
  await db.transaction(async (tx) => {
    await tx.select().from(user).where(eq(user.id, s.user.id)).for("update");
    if ((await tx.select().from(holds).where(eq(holds.userId, s.user.id))).length)
      throw new Problem("forbidden", 403);
    const [row] = await tx
      .insert(externalLinks)
      .values({ issuer, userId: s.user.id, subject })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new Problem("already_bound", 409);
    await record(tx, "identity.link", s.user.id, row.id, "ok", requestId);
    await notify(tx, s.user.id, "已绑定外部账号");
  });
}
