import { describe, expect, it } from "vitest";
import { configuration, validRequest } from "../../packages/auth/review";
import { createClient, verifyEvent } from "../../packages/sdk/index";

const form = {
  environment: "production",
  kind: "native",
  homepage: "https://native.example",
  privacy: "https://native.example/privacy",
  callback: "https://native.example/mobile",
  purpose: "同步应用资料",
  scopes: ["openid", "grant:read"],
};

describe("P3 凭据边界", () => {
  it("原生应用限制回调来源和协议", () => {
    const config = configuration(form, "");
    const q = new URLSearchParams({
      client_id: "test",
      scope: "openid grant:read",
      response_type: "code",
      resource: "api",
      redirect_uri: form.callback,
      code_challenge_method: "S256",
      code_challenge: "a".repeat(43),
    });
    expect(validRequest(q, config, "api")).toBe(true);
    q.set("redirect_uri", `${form.callback}/`);
    expect(validRequest(q, config, "api")).toBe(false);
    for (const callback of [
      "ioa://login",
      "https://foreign.example/",
      "http://127.0.0.1:9999/return",
    ])
      expect(() => configuration({ ...form, callback }, "")).toThrow();
  });
  it("机器权限和用户权限不能混发", () => {
    const machine = { ...form, kind: "machine", scopes: ["app:read", "usage:read"] };
    expect(configuration(machine, "").scopes).toEqual(machine.scopes);
    for (const kind of ["device", "web", "public", "native"])
      expect(() =>
        configuration({ ...machine, kind, scopes: ["openid", "app:read"] }, ""),
      ).toThrow();
    for (const scopes of [
      [],
      ["openid"],
      ["app:read", "account:read"],
      ["usage:read", "usage:read"],
    ])
      expect(() => configuration({ ...machine, scopes }, "")).toThrow();
    expect(() =>
      configuration({ ...form, kind: "device", scopes: ["openid", "offline_access"] }, ""),
    ).toThrow();
  });
  it("SDK 对不可信的 http 签发者和空签名拒绝处理", async () => {
    await expect(
      createClient({ issuer: "http://example.test/api/auth", clientId: "test" }),
    ).rejects.toThrow("invalid_issuer");
    expect(verifyEvent("secret", String(Math.floor(Date.now() / 1000)), "{}", "")).toBe(false);
  });
});
