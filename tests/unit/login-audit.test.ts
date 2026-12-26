import { describe, expect, it } from "vitest";
import { factorAuditId } from "../../apps/api/login-audit";
import { socialProviderForIssuer } from "../../packages/auth/social";

describe("外部登录审计", () => {
  const name = "__Secure-better-auth.two_factor";
  const pair = `${name}=2fa-example.test%2Bvalue%3D`;

  it("关联同一次挑战的 Set-Cookie 和 Cookie，不保留原始值", () => {
    const id = factorAuditId(`${pair}; Path=/; Secure; HttpOnly; SameSite=Lax`, name);
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect(factorAuditId(`foo=bar; ${pair}; theme=dark`, name)).toBe(id);
    expect(factorAuditId(`${name}=2fa-different.test%3D`, name)).not.toBe(id);
  });

  it("拒绝歧义，不把其他 Cookie 当作验证凭据", () => {
    expect(() => factorAuditId(`${pair}; ${pair}`, name)).toThrow("ambiguous");
    for (const cookie of [
      "",
      `x${pair}`,
      `${name}=`,
      `${name}=2fa-abc`,
      `${name}=2fa-abc.`,
      `${name}=other.signed`,
    ]) {
      expect(factorAuditId(cookie, name)).toBeUndefined();
    }
  });

  it("提供方以当前绑定的账号签发者为准，未知或已解绑时不猜测", () => {
    expect(socialProviderForIssuer("https://github.com")).toBe("github");
    expect(socialProviderForIssuer("https://github.com/login/oauth")).toBeUndefined();
    expect(socialProviderForIssuer(null)).toBeUndefined();
  });
});
