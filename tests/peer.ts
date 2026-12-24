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
for (const provider of ["github", "google"]) {
  const redirect = `${process.env.IOA_ORIGIN}/api/auth/callback/${provider}`;
  const client = `isolated-${provider}`;
  const pending = new Map<string, { challenge: string; nonce: string }>();
  const tokens = new Set<string>();
  peer.get(`/${provider}/authorize`, (c) => {
    const q = c.req.query();
    if (
      q.redirect_uri !== redirect ||
      q.client_id !== client ||
      !q.state ||
      q.code_challenge_method !== "S256" ||
      !q.code_challenge ||
      (provider === "google" && (!q.nonce || q.scope !== "openid"))
    )
      return c.text("invalid", 400);
    const code = crypto.randomUUID();
    pending.set(code, { challenge: q.code_challenge, nonce: q.nonce ?? "" });
    return c.redirect(`${redirect}?${new URLSearchParams({ state: q.state, code }).toString()}`);
  });
  peer.post(`/${provider}/token`, async (c) => {
    const b = await c.req.parseBody(),
      code = String(b.code);
    const req = pending.get(code);
    pending.delete(code);
    if (
      !req ||
      b.client_id !== client ||
      b.client_secret !== process.env.IOA_LINK_CLIENT_SECRET ||
      b.redirect_uri !== redirect ||
      createHash("sha256").update(String(b.code_verifier)).digest("base64url") !== req.challenge
    )
      return c.text("invalid", 400);
    if (provider === "github") {
      const access_token = crypto.randomUUID();
      tokens.add(access_token);
      return c.json({ access_token, token_type: "bearer" });
    }
    const id_token = await new SignJWT({ nonce: req.nonce, email: "traveler@example.com" })
      .setProtectedHeader({ alg: "ES256", kid: "peer" })
      .setIssuer("https://accounts.google.com")
      .setSubject("immutable-google-id")
      .setAudience(client)
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(pair.privateKey);
    return c.json({ id_token });
  });
  if (provider === "github")
    peer.get("/github/user", (c) =>
      tokens.delete((c.req.header("Authorization") ?? "").slice(7))
        ? c.json({ id: 4567, email: "traveler@example.com" })
        : c.text("invalid", 401),
    );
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
