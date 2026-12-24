import { describe, expect, it } from "vitest";
import { configuration, validRequest } from "../../packages/auth/review";

const demo = "http://127.0.0.1:28671";
const form = {
  environment: "test",
  kind: "public",
  scopes: ["openid", "account:read"],
  callback: `${demo}/test/callback`,
  homepage: demo,
  privacy: `${demo}/privacy`,
  purpose: "核对昵称",
};
describe("审核快照", () => {
  it("按环境和客户端类型限制回环地址", () => {
    expect(configuration(form, demo).callback).toBe(form.callback);
    for (const change of [
      { kind: "web" },
      { environment: "production" },
      { scopes: ["openid", "admin"] },
      { scopes: ["openid", "openid"] },
      { callback: `${demo}/test/callback#token` },
      { callback: `${demo}/test/callback?next=x` },
      { callback: "http://127.0.0.1:7777/test/callback" },
      { callback: `${demo}/../test/callback` },
      { homepage: "https://other.example" },
    ]) {
      expect(() => configuration({ ...form, ...change }, demo)).toThrow();
    }
  });
  it("规范 HTTPS 机密客户端配置，拒绝凭据、通配及跨域声明", () => {
    const web = {
      ...form,
      kind: "web",
      homepage: "https://sample.example",
      callback: "https://sample.example/return",
      privacy: "https://sample.example/policy",
    };
    expect(configuration(web, demo).kind).toBe("web");
    for (const callback of [
      "https://sample.example/*",
      "https://x@sample.example/return",
      "https://sample.example:8888/return",
      "javascript:alert(1)",
    ]) {
      expect(() => configuration({ ...web, callback }, demo)).toThrow();
    }
  });
  it("绑定资源、回调、PKCE S256 和审批范围", () => {
    const resource = "https://issuer.example/open/v1";
    const p = new URLSearchParams({
      client_id: "a",
      redirect_uri: form.callback,
      response_type: "code",
      resource,
      scope: "openid",
      code_challenge_method: "S256",
      code_challenge: "a".repeat(43),
    });
    expect(validRequest(p, form, resource)).toBe(true);
    for (const [k, v] of Object.entries({
      resource: "other",
      scope: "openid email",
      redirect_uri: demo,
      code_challenge_method: "plain",
      code_challenge: "x",
      claims: "{}",
      response_type: "token",
    })) {
      const changed = new URLSearchParams(p);
      changed.set(k, v);
      expect(validRequest(changed, form, resource)).toBe(false);
    }
    p.append("client_id", "a");
    expect(validRequest(p, form, resource)).toBe(false);
  });
});
