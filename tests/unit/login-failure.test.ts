import { describe, expect, it, vi } from "vitest";
import {
  auditLoginFailure,
  describeFailure,
  failureCounts,
  noteLogin,
} from "../../apps/api/login-failure";
import { gateFailure } from "../../packages/auth/launch";
import { failureActions, readLoginFailure } from "../../packages/auth/login-failure";

const start = "/api/v1/social/start";
const request = (path = start, method = "POST") =>
  new Request(`https://ioa.example${path}`, {
    method,
    headers: { cookie: "session=private", "x-request-id": "from-client" },
  });
const denied = (error: string, status = 403) => Response.json({ error }, { status });
const callback = () => request("/api/auth/callback/github?code=private&state=secret", "GET");
const redirect = () => new Response(null, { status: 303 });
const id = crypto.randomUUID();

describe("登录失败审计", () => {
  it("验证拒绝只保留有限原因，过期和重复不强行区分", () => {
    const check = (body: unknown) => gateFailure(body, "login", "ioa.example");
    const ok = { success: true, hostname: "ioa.example", action: "login" };
    expect(check(ok)).toBeNull();
    expect(check({ ...ok, action: "register" })).toBe("challenge_action");
    expect(check({ ...ok, hostname: "elsewhere" })).toBe("challenge_hostname");
    for (const [error, reason] of [
      ["timeout-or-duplicate", "challenge_expired_or_used"],
      ["invalid-input-response", "challenge_invalid"],
      ["internal-error", "challenge_unavailable"],
      ["invalid-input-secret", "challenge_configuration"],
      ["sensitive-response", "challenge_rejected"],
    ])
      expect(check({ "error-codes": [error] })).toBe(reason);
    expect(check(null)).toBe("challenge_rejected");
  });
  it("拒绝、限流和服务错误可区分，未知错误不会进入审计", async () => {
    for (const [status, code, reason] of [
      [400, "invalid_input", "invalid_input"],
      [403, "invalid_origin", "invalid_origin"],
      [403, "link_disabled", "link_disabled"],
      [409, "already_signed_in", "already_signed_in"],
      [429, "secret", "rate_limited"],
      [503, "secret", "unavailable"],
      [403, "secret", "rejected"],
    ] as const) {
      const res = denied(code, status);
      const event = await describeFailure(request(), res);
      expect(event?.failure).toMatchObject({ step: "start", reason, status });
      expect(event?.actor).toBeUndefined();
      expect(await res.json()).toEqual({ error: code });
    }
    const passkey = await describeFailure(
      request("/api/auth/passkey/generate-authenticate-options", "GET"),
      denied("invalid_origin"),
    );
    expect(passkey?.failure.reason).toBe("invalid_intent");
    expect(
      (await describeFailure(request("/api/auth/sign-in/email"), denied("secret", 401)))?.failure
        .reason,
    ).toBe("credential_rejected");
  });
  it("303 只有明确失败时入库，无法确定绑定或登录时只记回调", async () => {
    const req = callback();
    expect(await describeFailure(req, redirect())).toBeUndefined();
    noteLogin(req, { reason: "issuer" });
    expect(await describeFailure(req, redirect())).toMatchObject({
      action: failureActions.callback,
      failure: { step: "callback", provider: "github", reason: "issuer", status: 303 },
    });
    noteLogin(req, { intent: "link", actor: "verified-user", reason: "binding" });
    expect(await describeFailure(req, redirect())).toMatchObject({
      action: failureActions.link,
      actor: "verified-user",
    });
    expect(await describeFailure(callback(), redirect())).toBeUndefined();
    expect(
      await describeFailure(request("/api/auth/callback/unknown", "GET"), denied("invalid_input")),
    ).toBeUndefined();
    expect(
      await describeFailure(request("/api/v1/register/send"), denied("challenge_required")),
    ).toBeUndefined();
    expect(await describeFailure(request(), new Response(null))).toBeUndefined();
  });
  it("拒绝的二次验证不能单凭请求 Cookie 归属登录，更不能算作成功", async () => {
    const factor = request("/api/auth/two-factor/verify-totp");
    noteLogin(factor, { challengeId: "digest" });
    const response = (code: string) => Response.json({ code }, { status: 401 });
    for (const code of ["INVALID_TWO_FACTOR_COOKIE", "INVALID_BACKUP_CODE", "UNKNOWN"]) {
      expect((await describeFailure(factor, response(code)))?.challengeId).toBeUndefined();
    }
    expect((await describeFailure(factor, response("INVALID_CODE")))?.challengeId).toBe("digest");
    noteLogin(factor, { stepUp: true });
    expect(await describeFailure(factor, response("INVALID_CODE"))).toBeUndefined();
  });
  it("匿名失败使用服务端请求 ID，不保存凭据、原始错误或来路不明的提供方", async () => {
    const req = request();
    noteLogin(req, { provider: "github", reason: "challenge_missing" });
    const values = vi.fn();
    const store = { insert: () => ({ values }) } as unknown as Parameters<
      typeof auditLoginFailure
    >[0];
    await auditLoginFailure(store, async () => true, req, denied("sensitive-response"), id);
    expect(values).toHaveBeenCalledTimes(1);
    const saved = values.mock.calls[0]?.[0];
    const detail = { step: "start", reason: "challenge_missing", status: 403, provider: "github" };
    expect(saved).toEqual({
      action: failureActions.login,
      actor: undefined,
      requestId: id,
      result: "denied",
      target: expect.any(String),
    });
    expect(JSON.parse(saved.target)).toEqual(detail);
    expect(readLoginFailure(saved.action, saved.target)).toEqual(detail);
    expect(readLoginFailure("identity.login", saved.target)).toBeUndefined();
    expect(readLoginFailure(saved.action, "not-json")).toBeUndefined();
    expect(
      readLoginFailure(
        saved.action,
        JSON.stringify({ ...detail, provider: "private", callback: "secret" }),
      ),
    ).toEqual({ ...detail, provider: undefined });
    expect(
      readLoginFailure(saved.action, JSON.stringify({ ...detail, reason: "constructor" })),
    ).toBeUndefined();
    const before = { ...failureCounts };
    await auditLoginFailure(store, async () => false, request(), denied("rate_limited", 429), id);
    expect(values).toHaveBeenCalledTimes(1);
    values.mockRejectedValueOnce(new Error("private"));
    await auditLoginFailure(store, async () => true, request(), denied("invalid_origin"), id);
    expect(failureCounts.suppressed).toBe(before.suppressed + 1);
    expect(failureCounts.dropped).toBe(before.dropped + 1);
  });
});
