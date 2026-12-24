import { describe, expect, it } from "vitest";
import { avatarPath, avatars } from "../../packages/auth/avatars";
import { changeKey, mailBinding, mailProof } from "../../packages/auth/email-change";

describe("P7", () => {
  it("头像只引用已打包的站内预设", async () => {
    for (const item of avatars) {
      const path = avatarPath(item.id);
      expect(path).toBe(`/avatars/${item.id}.svg`);
      const svg = await import("node:fs/promises").then((fs) =>
        fs.readFile(`apps/web/public${path}`, "utf8"),
      );
      expect(svg).toContain("<svg");
      expect(svg).not.toMatch(/script|href|foreignObject/i);
    }
    for (const value of ["https://other.test/a", "../pine", "constructor", ["pine"], null])
      expect(avatarPath(value)).toBeNull();
  });
  it("换绑与用户、会话、请求和两个邮箱绑定", () => {
    const params: [string, string, string, string, string] = [
      "u",
      "sid",
      "id",
      "a@old.test",
      "b@new.test",
    ];
    expect(changeKey("uid")).not.toBe(changeKey("other"));
    const binding = mailBinding(...params);
    params.forEach((_value, i) => {
      const changed: typeof params = [...params];
      changed[i] += "x";
      expect(mailBinding(...changed)).not.toBe(binding);
    });
    const proof = mailProof("test", binding, "12345678", "87654321");
    expect(proof).not.toBe(mailProof("test", binding, "87654321", "12345678"));
    expect(proof).not.toBe(mailProof("test", binding, "12345678", ""));
    expect(proof).not.toBe(mailProof("test", `${binding}x`, "12345678", "87654321"));
  });
});
