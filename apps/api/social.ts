import { createHash, randomBytes } from "node:crypto";
import type { RedisClient } from "bun";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { auth, db, linkedLogin } from "../../packages/auth/auth";
import { field, hash, Problem } from "../../packages/auth/review";
import { origin, production, required } from "../../packages/config";
import { record } from "../../packages/db/identity";
import { notify } from "../../packages/db/mail";
import { externalLinks } from "../../packages/db/platform";
import { user } from "../../packages/db/schema";
import { bindIdentity } from "./external";
import { settings } from "./launch";
import { strong } from "./security";

type Current = typeof auth.$Infer.Session;
const random = () => randomBytes(32).toString("base64url");
const fixture = !production && process.env.IOA_P3_PEER === "1";
const cookie = production ? "__Host-ioa.social" : "ioa.social";
const providers = {
  google: {
    issuer: "https://accounts.google.com",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
  },
  github: {
    issuer: "https://github.com",
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
  },
} as const;
export function availableProviders() {
  return (["google", "github"] as const)
    .filter((k) => settings[k])
    .map((name) => ({ name, issuer: providers[name].issuer }));
}
function config(provider: unknown) {
  if ((provider !== "google" && provider !== "github") || !settings[provider])
    throw new Problem("link_disabled", 403);
  const entry = providers[provider];
  const key = `IOA_${provider.toUpperCase()}_CLIENT_`;
  return {
    ...entry,
    provider,
    client: required(`${key}ID`),
    secret: required(`${key}SECRET`),
    redirect: `${origin}/api/auth/callback/${provider}`,
    authorize: fixture ? `${required("IOA_LINK_ISSUER")}/${provider}/authorize` : entry.authorize,
    token: fixture ? `http://peer:3100/${provider}/token` : entry.token,
  };
}
function pendingKey(provider: string, state: string, browser: string) {
  return `ioa:social:${hash([provider, state, browser].join("|"))}`;
}
export async function startSocial(
  c: Context,
  cache: RedisClient,
  provider: unknown,
  session: Current | null,
) {
  const o = config(provider);
  const state = random(),
    nonce = random(),
    verifier = random(),
    browser = random();
  const params = new URLSearchParams({
    client_id: o.client,
    redirect_uri: o.redirect,
    response_type: "code",
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    ...(o.provider === "google"
      ? { scope: "openid", nonce, prompt: "select_account" }
      : { scope: "" }),
  });
  if (
    !(await cache.send("SET", [
      pendingKey(o.provider, state, browser),
      JSON.stringify({ nonce, verifier, session: session?.session.id ?? null }),
      "EX",
      "300",
      "NX",
    ]))
  )
    throw new Problem("service_unavailable", 503);
  setCookie(c, cookie, browser, {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure: production,
    maxAge: 300,
  });
  return c.json({ url: `${o.authorize}?${params.toString()}` });
}

const keys = createRemoteJWKSet(
  new URL(fixture ? "http://peer:3100/jwks" : "https://www.googleapis.com/oauth2/v3/certs"),
);
async function identify(
  o: ReturnType<typeof config>,
  code: string,
  verifier: string,
  nonce: string,
) {
  const result = await fetch(o.token, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: { accept: "application/json" },
    body: new URLSearchParams({
      code,
      grant_type: "authorization_code",
      client_id: o.client,
      client_secret: o.secret,
      redirect_uri: o.redirect,
      code_verifier: verifier,
    }),
  });
  if (!result.ok) throw new Problem("invalid_link");
  const body = await result.json();
  if (o.provider === "github") {
    if (
      typeof body.access_token !== "string" ||
      !body.access_token ||
      body.token_type?.toLowerCase() !== "bearer"
    )
      throw new Problem("invalid_link");
    const res = await fetch(
      fixture ? "http://peer:3100/github/user" : "https://api.github.com/user",
      {
        headers: {
          Authorization: `Bearer ${body.access_token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "iOA",
        },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) throw new Problem("invalid_link");
    const { id } = await res.json();
    if (!Number.isSafeInteger(id) || id <= 0) throw new Problem("invalid_link");
    return String(id);
  }
  const { payload } = await jwtVerify(body.id_token, keys, {
    issuer: o.issuer,
    audience: o.client,
    algorithms: [fixture ? "ES256" : "RS256"],
    requiredClaims: ["iat", "exp", "sub", "nonce"],
    maxTokenAge: "5m",
  });
  if (
    payload.nonce !== nonce ||
    (payload.azp !== undefined && payload.azp !== o.client) ||
    (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== o.client)
  )
    throw new Problem("invalid_link");
  return field(payload.sub, 255);
}

// state 和浏览器随机值同时匹配才消费。回调中的邮箱、跳转地址和账号 ID 一概不用。
export async function finishSocial(c: Context, cache: RedisClient, provider: string) {
  let failure = "/login#social-failed";
  try {
    const o = config(provider);
    const q = new URL(c.req.url).searchParams;
    const browser = getCookie(c, cookie);
    if (
      !browser ||
      q.has("error") ||
      q.getAll("state").length !== 1 ||
      q.getAll("code").length !== 1 ||
      (q.has("iss") && (q.getAll("iss").length !== 1 || q.get("iss") !== o.issuer))
    )
      throw new Problem("invalid_link");
    const saved = await cache.send("GETDEL", [
      pendingKey(provider, field(q.get("state")), browser),
    ]);
    if (!saved) throw new Problem("invalid_link");
    const pending = JSON.parse(String(saved));
    const current = await auth.api.getSession({ headers: c.req.raw.headers });
    if ((current?.session.id ?? null) !== pending.session) throw new Problem("invalid_link");
    if (current) {
      failure = "/security?link=failed";
      if (current.user.twoFactorEnabled && !(await strong(cache, current)))
        throw new Problem("mfa_required");
    }
    const subject = await identify(o, field(q.get("code"), 2048), pending.verifier, pending.nonce);
    if (current) {
      await bindIdentity(current, o.issuer, subject);
      return c.redirect("/security?link=ok", 303);
    }
    const [linked] = await db
      .select({ uid: user.id, email: user.email, mfa: user.twoFactorEnabled, id: externalLinks.id })
      .from(externalLinks)
      .innerJoin(user, eq(user.id, externalLinks.userId))
      .where(
        and(
          eq(externalLinks.issuer, o.issuer),
          eq(externalLinks.subject, subject),
          eq(user.emailVerified, true),
        ),
      );
    if (!linked) throw new Problem("invalid_link");
    const headers = new Headers({
      Origin: origin,
      "User-Agent": c.req.header("user-agent") ?? "",
      "x-ioa-peer": c.req.header("x-ioa-peer") ?? "local",
    });
    const res = await linkedLogin.run(linked.uid, () =>
      auth.api.signInLinked({ headers, asResponse: true }),
    );
    if (!res.ok) throw new Problem("invalid_link");
    const mfa = (await res.json()).twoFactorRedirect === true;
    // 版本升级即使改变了插件行为，也不能让启用 TOTP 的用户拿到单因素会话。
    if (!!linked.mfa !== mfa) throw new Problem("invalid_link");
    const cookies = res.headers
      .getSetCookie()
      .filter((v) => (mfa ? v.includes(".two_factor=") : v.includes(".session_token=")));
    if (!cookies.length) throw new Problem("invalid_link");
    await db.transaction(async (tx) => {
      await record(tx, mfa ? "identity.challenge" : "identity.login", linked.uid, linked.id);
      if (!mfa) await notify(tx, linked.email, "已使用绑定的外部账号登录");
    });
    for (const value of cookies) c.header("Set-Cookie", value, { append: true });
    return c.redirect(mfa ? "/mfa" : "/account", 303);
  } catch {
    return c.redirect(failure, 303);
  }
}
