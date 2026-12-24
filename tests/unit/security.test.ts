import { describe, expect, it, vi } from "vitest";
import { email } from "../../packages/auth/review";
import { enqueue, letter } from "../../packages/db/mail";

describe("邮件队列", () => {
  it("拒绝混入地址列表、换行、显示名", () => {
    expect(email(" Dev+apps@Example.COM ")).toBe("dev+apps@example.com");
    for (const value of [
      "a,b@example.com",
      "first;second@example.com",
      "<test@example.com>",
      "a@b.com\r\nBcc:x@example.com",
      "dev..a@example.com",
    ])
      expect(() => email(value)).toThrow();
  });
  it("只有对应的任务和服务密钥可以读出邮件", async () => {
    vi.stubEnv("IOA_MAIL_KEY", crypto.randomUUID());
    try {
      const msg = { to: "person@example.com", subject: "验证", text: "private content" };
      const values = vi.fn();
      await enqueue(
        { insert: () => ({ values }) } as unknown as Parameters<typeof enqueue>[0],
        "verify",
        msg,
        600,
      );
      const job = values.mock.calls[0]?.[0];
      expect(job.envelope).not.toContain(msg.to);
      expect(job.envelope).not.toContain(msg.text);
      expect(await letter(job.envelope, job.id)).toEqual(msg);
      await expect(letter(job.envelope, "other")).rejects.toThrow();
      vi.stubEnv("IOA_MAIL_KEY", crypto.randomUUID());
      await expect(letter(job.envelope, job.id)).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
