import { describe, expect, it } from "vitest";
import { diagnose, issueFor } from "../../packages/auth/diagnostics";

const site = "https://id.example";
const app = {
  kind: "native",
  scopes: ["openid", "account:read"],
  callback: "https://app.example/auth",
};
const valid = {
  issuer: `${site}/api/auth`,
  resource: `${site}/open/v1`,
  scope: "openid",
  callback: app.callback,
  pkce: "S256",
};
describe("调试台", () => {
  it("严格匹配签发者、资源和回调，权限仅允许缩小", () => {
    expect(diagnose(app, site, valid)).toEqual([]);
    for (const bad of [
      { issuer: site },
      { resource: `${site}/open/v1/` },
      { scope: "openid openid" },
      { scope: "account:read" },
      { scope: "openid usage:read" },
      { pkce: "plain" },
      { callback: `${app.callback}/` },
    ])
      expect(diagnose(app, site, { ...valid, ...bad }).length).toBeGreaterThan(0);
  });
  it("设备和机器版本不要求回调，机器权限独立", () => {
    const form = { ...valid, callback: "", pkce: "" };
    expect(diagnose({ ...app, kind: "device" }, site, form)).toEqual([]);
    expect(
      diagnose({ ...app, kind: "machine", scopes: ["usage:read"] }, site, {
        ...form,
        scope: "usage:read",
      }),
    ).toEqual([]);
  });
  it("不回显任意错误内容", () => {
    for (const message of ["code=test", "constructor", "__proto__", ["invalid_scope"], null])
      expect(issueFor(400, message)).toBe("rejected");
    expect(issueFor(400, "invalid_scope")).toBe("invalid_scope");
    expect(issueFor(429, "anything")).toBe("rate_limited");
    expect(issueFor(503, "anything")).toBe("unavailable");
    expect(issueFor(200, "anything")).toBeNull();
  });
});
