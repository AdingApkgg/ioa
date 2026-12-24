import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";

import type { components } from "./openapi.js";

export type { components, operations, paths } from "./openapi.js";
export type Resources = {
  me: components["schemas"]["Account"];
  grant: components["schemas"]["Grant"];
  app: components["schemas"]["Application"];
  usage: components["schemas"]["Usage"];
};
export type TokenSet = {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
  id_token?: string;
  refresh_token?: string;
};
export type DeviceCode = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
};
export class OAuthError extends Error {
  constructor(
    public code: string,
    public status: number,
    public requestId?: string,
  ) {
    super(code);
  }
}
const random = () => randomBytes(32).toString("base64url");
const request = async <T>(url: string, opts?: RequestInit): Promise<T> => {
  const response = await fetch(url, {
    ...opts,
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok)
    throw new OAuthError(
      (await response.json().catch(() => null))?.error ?? "http_error",
      response.status,
      response.headers.get("X-Request-Id") ?? undefined,
    );
  const body = await response.text();
  return body ? JSON.parse(body) : (undefined as T);
};
// 给桌面程序和可信服务端使用。事务状态保存在发起进程中，同一回调只能使用一次。
export async function createClient(options: {
  issuer: string;
  clientId: string;
  clientSecret?: string;
}) {
  const { issuer, clientId, clientSecret } = options;
  const base = new URL(issuer);
  if (
    !clientId ||
    issuer !== `${base.origin}/api/auth` ||
    !(base.protocol === "https:" || (base.hostname === "localhost" && base.protocol === "http:"))
  )
    throw new Error("invalid_issuer");
  const resource = `${base.origin}/open/v1`;
  const meta = await request<Record<string, string>>(`${issuer}/.well-known/openid-configuration`);
  if (meta.issuer !== issuer) throw new Error("issuer_mismatch");
  function endpoint(name: string) {
    const path = meta[name];
    if (!path?.startsWith(`${issuer}/`) || new URL(path).origin !== base.origin)
      throw new Error("invalid_metadata");
    return path;
  }
  const keys = createRemoteJWKSet(new URL(endpoint("jwks_uri")));
  const form = (fields: Record<string, string>) =>
    new URLSearchParams({
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      ...fields,
    });
  async function exchange(fields: Record<string, string>) {
    const t = await request<TokenSet>(endpoint("token_endpoint"), {
      method: "POST",
      body: form({ ...fields, resource }),
    });
    if (!t.access_token || t.token_type?.toLowerCase() !== "bearer")
      throw new Error("invalid_token_response");
    const { payload } = await jwtVerify(t.access_token, keys, {
      issuer,
      audience: resource,
      algorithms: ["EdDSA"],
      typ: "at+jwt",
      requiredClaims: ["exp", "iat", "azp", "sub", "scope"],
    });
    if (payload.azp !== clientId) throw new Error("client_mismatch");
    return { tokens: t, subject: payload.sub };
  }
  return {
    authorize(redirect: string, scope: string[]) {
      const state = random(),
        nonce = random(),
        verifier = random();
      const url = new URL(endpoint("authorization_endpoint"));
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: "code",
        state,
        nonce,
        resource,
        scope: scope.join(" "),
        prompt: "consent",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      }).toString();
      let used = false;
      return {
        url: url.href,
        finish: async (callback: string) => {
          const u = new URL(callback);
          const q = u.searchParams;
          if (
            used ||
            u.origin + u.pathname !== redirect ||
            u.username ||
            u.password ||
            u.hash ||
            q.get("state") !== state ||
            q.get("iss") !== issuer ||
            ["state", "iss", "code", "error"].some((k) => q.getAll(k).length > 1)
          )
            throw new Error("invalid_callback");
          used = true;
          const code = q.get("code");
          if (!code || q.has("error")) throw new OAuthError(q.get("error") ?? "missing_code", 400);
          const { tokens, subject } = await exchange({
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
            grant_type: "authorization_code",
          });
          if (!tokens.id_token) throw new Error("missing_id_token");
          const { payload } = await jwtVerify(tokens.id_token, keys, {
            issuer,
            audience: clientId,
            algorithms: ["EdDSA"],
            requiredClaims: ["exp", "iat", "sub", "nonce"],
          });
          if (
            payload.nonce !== nonce ||
            payload.sub !== subject ||
            (payload.azp !== undefined && payload.azp !== clientId)
          )
            throw new Error("identity_mismatch");
          return { tokens, subject };
        },
      };
    },
    refresh: (refresh_token: string) => exchange({ grant_type: "refresh_token", refresh_token }),
    machine: (scope: string[]) =>
      exchange({ grant_type: "client_credentials", scope: scope.join(" ") }),
    startDevice: (scope: string[]) =>
      request<DeviceCode>(endpoint("device_authorization_endpoint"), {
        method: "POST",
        body: form({ resource, scope: scope.join(" ") }),
      }),
    async waitForDevice(device: DeviceCode, signal?: AbortSignal) {
      const end = Date.now() + device.expires_in * 1000;
      let interval = Math.max(device.interval || 5, 1);
      while (Date.now() < end) {
        signal?.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const stop = () => {
            clearTimeout(timer);
            reject(signal?.reason);
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", stop);
            resolve();
          }, interval * 1000);
          signal?.addEventListener("abort", stop, { once: true });
        });
        if (Date.now() >= end) break;
        try {
          return await exchange({
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: device.device_code,
          });
        } catch (e) {
          if (!(e instanceof OAuthError)) throw e;
          if (e.code === "slow_down") interval += 5;
          else if (e.code !== "authorization_pending") throw e;
        }
      }
      throw new OAuthError("expired_token", 400);
    },
    read: <K extends keyof Resources>(path: K, token: string): Promise<Resources[K]> =>
      request<Resources[K]>(`${resource}/${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
    revokeMachine: (token: string) =>
      request<void>(`${resource}/app/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
    revokeRefresh: (token: string) =>
      request<void>(endpoint("revocation_endpoint"), {
        method: "POST",
        body: form({ token, token_type_hint: "refresh_token" }),
      }),
  };
}

// 消费方验签后还需按事件 id 去重，重试可能在时间窗口内重复到达。
export function verifyEvent(
  secret: string,
  timestamp: string,
  body: string,
  signature: string,
  now = Date.now(),
) {
  if (
    !secret ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300 ||
    !/^v1=[0-9a-f]{64}$/.test(signature)
  )
    return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(3), "hex"));
}
