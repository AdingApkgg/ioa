// 独立的回环客户端，只使用公开发现文档和标准协议。
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { createLocalJWKSet, jwtVerify } from "jose";

const clientId = process.env.CLIENT_ID;
assert(clientId);
const origin = process.env.DEMO_ORIGIN ?? "http://127.0.0.1:28671";
const issuer = `${process.env.IOA_ORIGIN ?? "http://localhost:28670"}/api/auth`;
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
assert(/^http:\/\/localhost:\d+\/api\/auth$/.test(issuer));
const environment = process.env.DEMO_ENV;
assert(!environment || ["test", "production"].includes(environment));
const callbackPath = environment ? `/${environment}/callback` : "/callback";
const callback = origin + callbackPath;
const resource = new URL("/open/v1", issuer).href;
const metadata = await fetch(`${issuer}/.well-known/openid-configuration`).then((r) => r.json());
assert.equal(metadata.issuer, issuer);
const endpoint = (name: string) => {
  const target = metadata[name];
  assert(typeof target === "string" && target.startsWith(`${issuer}/`));
  return target;
};
const random = () => randomBytes(32).toString("base64url");
type Tokens = { access_token: string; refresh_token?: string; id_token?: string };
type Instance = {
  state: string;
  nonce: string;
  verifier: string;
  until: number;
  tokens?: Tokens;
  subject?: string;
  busy?: boolean;
};
const sessions = new Map<string, Instance>();
const plainHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
};
function page(title: string, body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Orbit</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font:16px system-ui;color:#1e2342;background:#f2f4fc}main{padding:40px;border-radius:24px;background:white;max-width:400px;margin:20px}b{color:#5745cb;letter-spacing:.12em}p{line-height:1.7;color:#565b70}a,button{display:inline-block;padding:12px 18px;border:0;border-radius:12px;background:#35326d;color:white;text-decoration:none;cursor:pointer;font:inherit}form{display:inline-block;margin-right:8px}</style><main><b>◉ ORBIT</b><h1>${title}</h1>${body}</main></html>`,
    { status, headers: { ...plainHeaders, "Content-Type": "text/html; charset=utf-8" } },
  );
}
async function exchange(fields: Record<string, string>, name = "token_endpoint") {
  return fetch(endpoint(name), {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({ client_id: String(clientId), ...fields }),
    signal: AbortSignal.timeout(8000),
  });
}
async function validate(s: Instance, t: Tokens, initial = false) {
  const keys = await fetch(endpoint("jwks_uri"), { cache: "no-store" }).then((r) => r.json());
  const jwks = createLocalJWKSet(keys);
  if (initial) {
    assert(t.id_token);
    const { payload } = await jwtVerify(t.id_token, jwks, {
      issuer,
      audience: clientId,
      algorithms: ["EdDSA"],
      requiredClaims: ["sub", "exp", "iat", "nonce"],
    });
    assert.equal(payload.nonce, s.nonce);
    s.subject = payload.sub;
  }
  assert(s.subject && t.access_token);
  const { payload } = await jwtVerify(t.access_token, jwks, {
    issuer,
    audience: resource,
    typ: "at+jwt",
    subject: s.subject,
    algorithms: ["EdDSA"],
    requiredClaims: ["exp", "azp"],
  });
  assert.equal(payload.azp, clientId);
  assert(typeof payload.scope === "string");
  const scopes = payload.scope.split(" ");
  assert.equal(scopes.includes("offline_access"), Boolean(t.refresh_token));
  return scopes;
}
const connected = (title: string, scopes: string[]) =>
  page(
    title,
    `<p>iOA 已验证你的身份。Orbit 只在服务端保留当前会话的令牌。</p>${scopes.includes("account:read") ? '<form method="post" action="/summary"><button>读取账号摘要</button></form>' : "<p>未授权读取账号摘要。</p>"}${scopes.includes("offline_access") ? '<form method="post" action="/refresh"><button>刷新令牌</button></form><form method="post" action="/revoke"><button>撤销令牌</button></form>' : "<p>未授权离线刷新。</p>"}`,
  );
const again = '<a href="/start">使用 iOA 登录</a>';
function bounce(path: string) {
  return new Response(null, { status: 303, headers: { ...plainHeaders, Location: path } });
}

Bun.serve({
  hostname: "127.0.0.1",
  port: Number(new URL(origin).port),
  async fetch(req) {
    const url = new URL(req.url);
    if (url.origin !== origin) return new Response(null, { status: 400 });
    const id = req.headers.get("cookie")?.match(/(?:^|; )orbit=([\w-]+)/)?.[1];
    const current = id ? sessions.get(id) : undefined;
    const route = `${req.method} ${url.pathname}`;
    try {
      if (route === "GET /")
        return page(
          "欢迎来到 Orbit",
          `<p>通过 iOA 登录，体验第三方应用请求授权的完整流程。</p>${again}`,
        );
      if (route === "GET /privacy")
        return page(
          "隐私政策",
          "<p>Orbit 仅用于受邀联调。账号摘要仅用于本次展示，令牌在内存中最多保存 10 分钟。</p>",
        );
      if (route === "GET /start") {
        const key = random();
        const s = {
          state: random(),
          verifier: random(),
          nonce: random(),
          until: Date.now() + 600000,
        };
        sessions.set(key, s);
        const dest = new URL(endpoint("authorization_endpoint"));
        dest.search = new URLSearchParams({
          client_id: String(clientId),
          redirect_uri: callback,
          response_type: "code",
          resource,
          scope: "openid profile offline_access account:read",
          prompt: "consent",
          nonce: s.nonce,
          state: s.state,
          code_challenge: createHash("sha256").update(s.verifier).digest("base64url"),
          code_challenge_method: "S256",
        }).toString();
        const response = bounce(dest.href);
        response.headers.set(
          "Set-Cookie",
          `orbit=${key}; Max-Age=600; Path=/; HttpOnly; SameSite=Lax`,
        );
        return response;
      }
      if (!id || !current || current.until < Date.now()) return page("会话已过期", again, 401);
      const s = current;
      if (route === `GET ${callbackPath}`) {
        const q = url.searchParams;
        assert(s.state && q.get("state") === s.state && q.get("iss") === issuer);
        s.state = "";
        if (q.get("error") === "access_denied") {
          sessions.delete(id);
          return page("已拒绝授权", again);
        }
        const code = q.get("code");
        assert(code);
        const result = await exchange({
          grant_type: "authorization_code",
          code,
          redirect_uri: callback,
          code_verifier: s.verifier,
          resource,
        });
        assert(result.ok);
        const tokens = await result.json();
        await validate(s, tokens, true);
        s.tokens = tokens;
        return bounce("/connected");
      }
      const tokens = s.tokens;
      if (!tokens) return page("尚未授权", again, 401);
      if (route === "GET /connected") {
        return connected("已连接 iOA", await validate(s, tokens));
      }
      if (req.headers.get("origin") !== origin || s.busy)
        return new Response(null, { status: 403 });
      s.busy = true;
      try {
        if (route === "POST /summary") {
          const result = await fetch(`${resource}/me`, {
            headers: { Authorization: `Bearer ${tokens.access_token}` },
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          });
          if (result.status === 401 || result.status === 403)
            return page("无法读取账号摘要", `<p>请检查应用状态与授权。</p>${again}`, result.status);
          assert(result.ok);
          const data = await result.json();
          assert.equal(data.sub, s.subject);
          const safe = String(data.name)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;");
          return page("账号摘要已读取", `<p>昵称 · ${safe}</p><a href='/connected'>返回应用</a>`);
        }
        if (!tokens.refresh_token) return page("未授权离线刷新", again, 403);
        const grant = {
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          resource,
        };
        if (route === "POST /refresh") {
          const res = await exchange(grant);
          assert(res.ok);
          const next = await res.json();
          assert.notEqual(next.refresh_token, tokens.refresh_token);
          const accepted = await validate(s, next);
          s.tokens = next;
          return connected("令牌已刷新", accepted);
        }
        if (route === "POST /revoke") {
          const res = await exchange(
            { token: tokens.refresh_token, token_type_hint: "refresh_token" },
            "revocation_endpoint",
          );
          assert(res.ok);
          const retry = await exchange(grant);
          assert.equal(retry.status, 400);
          assert.equal((await retry.json()).error, "invalid_grant");
          sessions.delete(id);
          return page("令牌已撤销", `<p>旧刷新令牌已无法续期。</p>${again}`);
        }
        return new Response(null, { status: 404 });
      } finally {
        s.busy = false;
      }
    } catch {
      console.error("OIDC verification failed", route);
      return page("无法验证授权结果", again, 400);
    }
  },
});
setInterval(() => {
  for (const [id, s] of sessions) if (s.until < Date.now()) sessions.delete(id);
}, 60000).unref();
console.log("Orbit ready", origin);
