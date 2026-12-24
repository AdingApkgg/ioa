import { describe, expect, it } from "vitest";
import { appIcons } from "../../packages/auth/app-icons";
import { compareVersion } from "../../packages/auth/changes";
import { configuration, hash } from "../../packages/auth/review";

const draft = {
  environment: "production",
  kind: "public",
  scopes: ["openid", "profile"],
  callback: "https://app.example/login",
  homepage: "https://app.example/",
  privacy: "https://app.example/privacy",
  purpose: "账号登录",
};
describe("P8 应用版本", () => {
  it("旧客户端沿用积木图标，预设逐个进入版本摘要", () => {
    const base = configuration(draft, "");
    expect(base.icon).toBe("blocks");
    const digests = new Set();
    for (const icon of Object.keys(appIcons)) {
      const next = configuration({ ...draft, icon }, "");
      expect(next.icon).toBe(icon);
      expect(compareVersion(base, next).fields).toEqual(icon === base.icon ? [] : ["icon"]);
      digests.add(hash(JSON.stringify(next)));
    }
    expect(digests.size).toBe(Object.keys(appIcons).length);
  });
  it("图标必须是站内预设 ID", () => {
    for (const icon of [
      null,
      "",
      "https://app.example/a",
      "data:image/png,abc",
      "__proto__",
      "constructor",
      ["book"],
      { key: "cloud" },
    ])
      expect(() => configuration({ ...draft, icon }, "")).toThrow("invalid_icon");
  });
  it("权限变化与图标变化分别列出", () => {
    const base = configuration(draft, "");
    const next = configuration({ ...draft, icon: "cloud", scopes: ["openid", "account:read"] }, "");
    expect(compareVersion(base, next)).toEqual({
      fields: ["icon"],
      added: ["account:read"],
      removed: ["profile"],
    });
  });
});
