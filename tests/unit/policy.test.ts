import { describe, expect, it } from "vitest";
import { applicationPermission, signedParameters, validConsent } from "../../packages/auth/policy";

describe("客户端权限", () => {
  it("管理员仅获得维护操作", () => {
    for (const action of ["create", "read", "update", "list"]) {
      expect(applicationPermission(action, false)).toBe(false);
      expect(applicationPermission(action, true)).toBe(true);
    }
    expect(applicationPermission("configure-client-credentials-scopes", true)).toBe(false);
    expect(applicationPermission("anything", true)).toBe(false);
  });
  it("丢弃不在签名范围内的字段", () => {
    expect(
      signedParameters(
        new URLSearchParams("ba_param=scope&scope=openid&display=raw&sig=x"),
      ).toString(),
    ).toBe("ba_param=scope&scope=openid&sig=x");
  });
  it("拒绝重复的回调和超出范围的权限", () => {
    const url = "http://127.0.0.1:28671/callback";
    const p = new URLSearchParams({
      client_id: "example",
      scope: "openid profile",
      redirect_uri: url,
    });
    expect(validConsent(p, url)).toBe(true);
    p.append("redirect_uri", url);
    expect(validConsent(p, url)).toBe(false);
    p.set("redirect_uri", url);
    p.set("scope", "openid email");
    expect(validConsent(p, url)).toBe(false);
  });
});
