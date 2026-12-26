// 无真实用户或外部投递。只在 P3 隔离网络使用一次性密钥和固定身份。
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

assert(process.env.IOA_P3_PEER === "1" && !process.env.IOA_ENV);
const issuer = process.env.IOA_LINK_ISSUER ?? "";
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(issuer));
const redirect = `${process.env.IOA_ORIGIN}/api/v1/external/callback`;
const pair = await generateKeyPair("ES256");
const jwk = { ...(await exportJWK(pair.publicKey)), kid: "peer", alg: "ES256" };
const codes = new Map<string, { challenge: string; nonce: string }>();
const peer = new Hono();
peer.get("/.well-known/openid-configuration", (c) =>
  c.json({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
  }),
);
peer.get("/jwks", (c) => c.json({ keys: [jwk] }));
peer.get("/authorize", (c) => {
  const q = c.req.query();
  if (
    q.redirect_uri !== redirect ||
    q.client_id !== "ioa" ||
    q.code_challenge_method !== "S256" ||
    !q.state ||
    !q.nonce ||
    !q.code_challenge
  )
    return c.text("invalid", 400);
  const code = crypto.randomUUID();
  codes.set(code, { challenge: q.code_challenge, nonce: q.nonce });
  const params = new URLSearchParams({ code, state: q.state, iss: issuer });
  return c.redirect(`${redirect}?${params.toString()}`);
});
peer.post("/token", async (c) => {
  const data = await c.req.parseBody();
  const code = String(data.code);
  const record = codes.get(code);
  codes.delete(code);
  if (
    !record ||
    data.client_id !== "ioa" ||
    data.client_secret !== process.env.IOA_LINK_CLIENT_SECRET ||
    data.redirect_uri !== redirect ||
    createHash("sha256").update(String(data.code_verifier)).digest("base64url") !== record.challenge
  )
    return c.text("invalid", 400);
  const id = await new SignJWT({ nonce: record.nonce, email: "traveler@example.com" })
    .setProtectedHeader({ alg: "ES256", kid: "peer" })
    .setIssuer(issuer)
    .setSubject("other-site-id")
    .setAudience("ioa")
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(pair.privateKey);
  return c.json({ id_token: id });
});
// 同一个测试凭据只对应一家提供商，授权码和访问令牌均为一次性。
for (const provider of ["github", "google", "discord", "telegram"]) {
  const redirect = `${process.env.IOA_ORIGIN}/api/auth/callback/${provider}`;
  const discord = provider === "discord";
  const telegram = provider === "telegram";
  const oidc = provider === "google" || telegram;
  const client = discord || telegram ? `fixture-${provider}` : `isolated-${provider}`;
  const secret = discord || telegram ? `${client}-secret` : process.env.IOA_LINK_CLIENT_SECRET;
  const pending = new Map<string, { challenge: string; nonce: string; invalid: boolean }>();
  const tokens = new Map<string, boolean>();
  peer.get(`/${provider}/authorize`, (c) => {
    const q = c.req.query();
    if (
      q.response_type !== "code" ||
      q.redirect_uri !== redirect ||
      q.client_id !== client ||
      q.client_secret !== undefined ||
      !q.state ||
      q.code_challenge_method !== "S256" ||
      !/^[a-zA-Z0-9_-]{43}$/.test(q.code_challenge ?? "") ||
      (oidc && (!q.nonce || q.scope !== "openid")) ||
      (discord && q.scope !== "identify")
    )
      return c.text("invalid", 400);
    const params = new URLSearchParams({ state: q.state });
    if (provider === "github") params.set("iss", "https://github.com/login/oauth");
    if (discord) params.set("iss", "https://discord.com");
    const scenario = c.req.header("X-IOA-Test");
    if (scenario === "deny") {
      params.set("error", "access_denied");
    } else {
      const code = crypto.randomUUID();
      pending.set(code, {
        challenge: q.code_challenge ?? "",
        nonce: q.nonce ?? "",
        invalid: scenario === "invalid-identity",
      });
      params.set("code", code);
    }
    return c.redirect(`${redirect}?${params}`);
  });
  peer.post(`/${provider}/token`, async (c) => {
    const b = await c.req.parseBody(),
      code = String(b.code);
    const req = pending.get(code);
    pending.delete(code);
    const authorization = c.req.header("Authorization");
    const authenticated = telegram
      ? authorization === `Basic ${btoa(`${client}:${secret}`)}` &&
        b.client_secret === undefined &&
        (b.client_id === undefined || b.client_id === client)
      : !authorization && b.client_id === client && b.client_secret === secret;
    if (
      !req ||
      !authenticated ||
      b.grant_type !== "authorization_code" ||
      b.redirect_uri !== redirect ||
      typeof b.code_verifier !== "string" ||
      createHash("sha256").update(b.code_verifier).digest("base64url") !== req.challenge
    )
      return c.text("invalid", 400);
    if (!oidc) {
      const access_token = crypto.randomUUID();
      tokens.set(access_token, req.invalid);
      return c.json({ access_token, token_type: "bearer" });
    }
    const id_token = await new SignJWT({
      nonce: req.invalid ? crypto.randomUUID() : req.nonce,
      ...(telegram ? {} : { email: "traveler@example.com" }),
    })
      .setProtectedHeader({ alg: "ES256", kid: "peer" })
      .setIssuer(telegram ? "https://oauth.telegram.org" : "https://accounts.google.com")
      .setSubject(telegram ? "7354981201" : "immutable-google-id")
      .setAudience(client)
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(pair.privateKey);
    return c.json({ id_token });
  });
  if (!oidc)
    peer.get(`/${provider}/user`, (c) => {
      const token = c.req.header("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
      if (!token || !tokens.has(token)) return c.text("invalid", 401);
      const invalid = tokens.get(token);
      tokens.delete(token);
      // Discord 的 snowflake 超出 JS 安全整数，测试响应刻意保留字符串。
      return discord
        ? c.json({ id: invalid ? "not-a-snowflake" : "1234567890123456789" })
        : c.json({ id: 4567, email: "traveler@example.com" });
    });
}
const receipts: { body: string; timestamp: string; signature: string }[] = [];
peer.post("/events", async (c) => {
  receipts.push({
    body: await c.req.text(),
    timestamp: c.req.header("x-ioa-timestamp") ?? "",
    signature: c.req.header("x-ioa-signature") ?? "",
  });
  return c.text("fixture", receipts.length === 1 ? 503 : 200);
});
peer.get("/receipts", (c) => c.json(receipts));
Bun.serve({ port: 3100, fetch: peer.fetch });
