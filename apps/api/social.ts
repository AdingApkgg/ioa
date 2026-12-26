import { createHash, randomBytes } from "node:crypto";
import type { RedisClient } from "bun";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { auth, db, linkedLogin } from "../../packages/auth/auth";
import type { LoginFailure } from "../../packages/auth/login-failure";
import { field, hash, Problem } from "../../packages/auth/review";
import {
  isSocialProvider,
  type SocialProvider,
  socialIssuers,
  socialProviders,
} from "../../packages/auth/social";
import { origin, production, required } from "../../packages/config";
import { record } from "../../packages/db/identity";
import { notify } from "../../packages/db/mail";
import { externalLinks } from "../../packages/db/platform";
import { user } from "../../packages/db/schema";
import { bindIdentity } from "./external";
import { settings } from "./launch";
import { noteLogin } from "./login-failure";
import { confirmSession, issuedSession, sessionConfirmed } from "./security";

type Current = typeof auth.$Infer.Session;
const random = () => randomBytes(32).toString("base64url");
const fixture = !production && process.env.IOA_P3_PEER === "1";
// 在不同标签页授权不同提供方时，后打开的页面不能覆盖另一家的浏览器凭据。
const browserCookie = (provider: SocialProvider) =>
  `${production ? "__Host-" : ""}ioa.social.${provider}`;
const providers = {
  google: {
    issuer: socialIssuers.google,
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
  },
  github: {
    // 账号关联沿用站点标识。GitHub 授权响应中的 iss 则是授权服务器的完整地址。
    issuer: socialIssuers.github,
    authorizationIssuer: "https://github.com/login/oauth",
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
  },
  discord: {
    issuer: socialIssuers.discord,
    authorize: "https://discord.com/oauth2/authorize",
    token: "https://discord.com/api/oauth2/token",
  },
  telegram: {
    issuer: socialIssuers.telegram,
    authorize: "https://oauth.telegram.org/auth",
    token: "https://oauth.telegram.org/token",
  },
} as const satisfies Record<
  SocialProvider,
  { issuer: string; authorizationIssuer?: string; authorize: string; token: string }
>;
export function availableProviders() {
  return socialProviders
    .filter((k) => settings[k])
    .map((name) => ({ name, issuer: providers[name].issuer }));
}
function config(provider: unknown) {
  if (!isSocialProvider(provider) || !settings[provider]) throw new Problem("link_disabled", 403);
  const entry = providers[provider];
  const key = `IOA_${provider.toUpperCase()}_CLIENT_`;
  return {
    ...entry,
    authorizationIssuer: "authorizationIssuer" in entry ? entry.authorizationIssuer : entry.issuer,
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
  });
  if (o.provider === "google" || o.provider === "telegram") {
    params.set("scope", "openid");
    params.set("nonce", nonce);
    if (o.provider === "google") params.set("prompt", "select_account");
  } else {
    params.set("scope", o.provider === "discord" ? "identify" : "");
  }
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
  setCookie(c, browserCookie(o.provider), browser, {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure: production,
    maxAge: 300,
  });
  // 已确认用户要去的提供方。等待授权期间只预解析固定主机并准备公开密钥，
  // 不发送身份、令牌或授权码。回调仍由 jose 按原规则校验并处理密钥轮换。
  if (production) {
    Bun.dns.prefetch(new URL(o.token).hostname);
    if (o.provider === "github") Bun.dns.prefetch("api.github.com");
  }
  if (o.provider === "google" || o.provider === "telegram") {
    const jwks = keys[o.provider];
    if (!jwks.fresh && !jwks.reloading) void jwks.reload().catch(() => {});
  }
  return c.json({ url: `${o.authorize}?${params.toString()}` });
}

const keySet = (url: string) =>
  createRemoteJWKSet(new URL(fixture ? "http://peer:3100/jwks" : url), { timeoutDuration: 5000 });
const keys = {
  google: keySet("https://www.googleapis.com/oauth2/v3/certs"),
  telegram: keySet("https://oauth.telegram.org/.well-known/jwks.json"),
};
const accounts = {
  github: { url: "https://api.github.com/user", accept: "application/vnd.github+json" },
  discord: { url: "https://discord.com/api/v10/users/@me", accept: "application/json" },
};
async function identify(
  o: ReturnType<typeof config>,
  code: string,
  verifier: string,
  nonce: string,
  mark: (step: "token_exchange" | "user_info" | "id_token") => void,
) {
  mark("token_exchange");
  const headers = new Headers({ accept: "application/json" });
  const form = new URLSearchParams({
    code,
    grant_type: "authorization_code",
    redirect_uri: o.redirect,
    code_verifier: verifier,
  });
  if (o.provider === "telegram") {
    const credentials = Buffer.from(`${o.client}:${o.secret}`).toString("base64");
    headers.set("Authorization", `Basic ${credentials}`);
  } else {
    form.set("client_id", o.client);
    form.set("client_secret", o.secret);
  }
  const result = await fetch(o.token, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers,
    body: form,
  });
  if (!result.ok) throw new Problem("invalid_link");
  const body = await result.json();
  if (o.provider === "github" || o.provider === "discord") {
    if (
      typeof body.access_token !== "string" ||
      !body.access_token ||
      body.token_type?.toLowerCase() !== "bearer"
    )
      throw new Problem("invalid_link");
    const account = accounts[o.provider];
    mark("user_info");
    const res = await fetch(fixture ? `http://peer:3100/${o.provider}/user` : account.url, {
      headers: {
        Authorization: `Bearer ${body.access_token}`,
        Accept: account.accept,
        "User-Agent": "iOA",
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Problem("invalid_link");
    const { id } = await res.json();
    // Discord 雪花 ID 超过 JavaScript 安全整数范围，保留原始十进制串。
    if (o.provider === "discord") {
      if (
        typeof id !== "string" ||
        !/^[1-9]\d{0,19}$/.test(id) ||
        BigInt(id) > 18446744073709551615n
      )
        throw new Problem("invalid_link");
      return id;
    }
    if (!Number.isSafeInteger(id) || id <= 0) throw new Problem("invalid_link");
    return String(id);
  }
  mark("id_token");
  const { payload } = await jwtVerify(body.id_token, keys[o.provider], {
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
  let stage: LoginFailure["reason"] = "configuration";
  try {
    const o = config(provider);
    const q = new URL(c.req.url).searchParams;
    if (q.has("error")) {
      const known = [
        "access_denied",
        "redirect_uri_mismatch",
        "application_suspended",
        "invalid_scope",
      ] as const;
      const rejected = known.find((key) => key === q.get("error"));
      stage = rejected ?? "provider_rejected";
      throw new Problem("invalid_link");
    }
    stage = "browser_cookie";
    const browser = getCookie(c, browserCookie(o.provider));
    if (!browser) throw new Problem("invalid_link");
    stage = "callback_parameters";
    if (q.getAll("state").length !== 1 || q.getAll("code").length !== 1)
      throw new Problem("invalid_link");
    stage = "issuer";
    const issuers = q.getAll("iss");
    if (
      (o.provider === "discord" && issuers.length === 0) ||
      issuers.length > 1 ||
      (issuers.length === 1 && issuers[0] !== o.authorizationIssuer)
    )
      throw new Problem("invalid_link");
    stage = "pending_state";
    const saved = await cache.send("GETDEL", [
      pendingKey(provider, field(q.get("state")), browser),
    ]);
    if (!saved) throw new Problem("invalid_link");
    const pending = JSON.parse(String(saved));
    // 只有浏览器随机值和 state 均匹配后，才知道这次回调属于登录还是绑定。
    noteLogin(c.req.raw, { intent: pending.session === null ? "login" : "link" });
    stage = "session";
    const current = await auth.api.getSession({ headers: c.req.raw.headers });
    if ((current?.session.id ?? null) !== pending.session) throw new Problem("invalid_link");
    if (current) {
      noteLogin(c.req.raw, { actor: current.user.id });
      failure = "/security?link=failed";
      stage = "mfa_required";
      if (current.user.twoFactorEnabled && !(await sessionConfirmed(current)))
        throw new Problem("mfa_required");
    }
    stage = "provider_identity";
    const subject = await identify(
      o,
      field(q.get("code"), 2048),
      pending.verifier,
      pending.nonce,
      (step) => {
        stage = step;
      },
    );
    const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
    if (current) {
      stage = "binding";
      await bindIdentity(current, o.issuer, subject, requestId);
      return c.redirect("/security?link=ok", 303);
    }
    stage = "unavailable";
    const [linked] = await db
      .select({ uid: user.id, id: externalLinks.id })
      .from(externalLinks)
      .innerJoin(user, eq(user.id, externalLinks.userId))
      .where(
        and(
          eq(externalLinks.issuer, o.issuer),
          eq(externalLinks.subject, subject),
          eq(user.emailVerified, true),
        ),
      );
    if (!linked) {
      stage = "linked_login";
      throw new Problem("invalid_link");
    }
    stage = "session_issue";
    const headers = new Headers({
      Origin: origin,
      "User-Agent": c.req.header("user-agent") ?? "",
      "x-ioa-peer": c.req.header("x-ioa-peer") ?? "local",
    });
    const res = await linkedLogin.run(linked.uid, () =>
      auth.api.signInLinked({ headers, asResponse: true }),
    );
    if (!res.ok || (await res.json()).ok !== true) throw new Problem("invalid_link");
    const issued = await issuedSession(res);
    if (!issued || issued.current.user.id !== linked.uid || !issued.current.user.emailVerified)
      throw new Problem("invalid_link");
    stage = "login_audit";
    await db.transaction(async (tx) => {
      // 兑换授权码期间有可能解绑。只允许同一绑定、同一账号完成登录和审计。
      const [binding] = await tx
        .select({ id: externalLinks.id })
        .from(externalLinks)
        .where(and(eq(externalLinks.id, linked.id), eq(externalLinks.userId, linked.uid)))
        .for("share");
      if (!binding) throw new Problem("invalid_link");
      await confirmSession(tx, issued.current);
      await record(tx, "identity.login", linked.uid, linked.id, "ok", requestId);
      await notify(tx, linked.uid, "已使用绑定的外部账号登录");
    });
    c.header("Set-Cookie", issued.cookie, { append: true });
    return c.redirect("/account", 303);
  } catch {
    noteLogin(c.req.raw, { reason: stage });
    // 只记录受控枚举，不记录外部错误正文、URL、身份、浏览器凭据或票据。
    if (production && isSocialProvider(provider))
      console.warn("social callback failed", provider, stage);
    return c.redirect(failure, 303);
  }
}
