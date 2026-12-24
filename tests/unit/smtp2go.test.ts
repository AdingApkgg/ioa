import { describe, expect, it } from "vitest";
import { smtp2go } from "../../apps/api/providers/smtp2go";

const from = "sender@example.test";
const mail = { to: "user@example.test", subject: "注册", text: "仅用于隔离测试" };
const send = smtp2go.sender((name) => name, from);
const receive = smtp2go.receiver((name) => name);
const auth = new Headers({ authorization: "Bearer SMTP2GO_WEBHOOK_TOKEN" });
const id = "1er8bV-6Tw0Mi-7h";
const accepted = { succeeded: 1, failed: 0, failures: [], email_id: id };
const event = {
  event: "delivered",
  id: "hook-id",
  "message-id": "sender-id",
  email_id: id,
  rcpt: mail.to,
  time: "2025-07-21 05:00:00",
};

describe("SMTP2GO 事务邮件", () => {
  it("用独立 API 密钥提交，回执和通知以 email_id 关联", () => {
    const request = send(mail, "job");
    expect(request.url).toBe("https://api.smtp2go.com/v3/email/send");
    expect(request.headers["X-Smtp2go-Api-Key"]).toBe("SMTP2GO_API_KEY");
    expect(request.body).toEqual({
      sender: from,
      to: [mail.to],
      subject: mail.subject,
      text_body: mail.text,
      fastaccept: false,
    });
    expect(request.receipt({ data: accepted })).toBe(id);
    expect(receive(auth, JSON.stringify(event))).toEqual([
      { messageId: id, recipient: mail.to, kind: "delivered", at: Date.UTC(2025, 6, 21, 5) },
    ]);
  });

  it("区分 HTTP 200 内的拒绝、缺失和矛盾回执", () => {
    const { receipt } = send(mail, "job");
    expect(receipt({ data: { succeeded: 0, failed: 1, failures: ["blocked"] } })).toBe("!rejected");
    for (const data of [
      undefined,
      { email_id: id },
      { ...accepted, email_id: "!rejected" },
      { ...accepted, failed: 1 },
      { ...accepted, failures: ["blocked"] },
    ])
      expect(receipt({ data })).toBeNull();
  });

  it("只将硬退信和投诉列为跨通道阻止原因", () => {
    const parse = (type: string, bounce?: string) =>
      receive(auth, JSON.stringify({ ...event, event: type, bounce }))[0]?.kind;
    expect(parse("bounce", "hard")).toBe("bounce");
    expect(parse("bounce", "soft")).toBe("failed");
    expect(parse("bounce")).toBe("failed");
    expect(parse("spam")).toBe("complaint");
    expect(parse("reject")).toBe("suppressed");
    expect(parse("processed")).toBeUndefined();
    expect(parse("click")).toBeUndefined();
  });

  it("接受 UTC 秒数或带时区的时间，拒绝认证错误、无邮件 ID 和伪造时间", () => {
    const raw = JSON.stringify(event);
    expect(() => receive(new Headers(), raw)).toThrow();
    expect(() => receive(new Headers({ Authorization: "Bearer SMTP2GO_API_KEY" }), raw)).toThrow();
    const ms = Date.UTC(2025, 6, 21, 5);
    for (const time of [ms / 1000, new Date(ms).toISOString(), "2025-07-21 13:00:00 +0800"])
      expect(receive(auth, JSON.stringify({ ...event, time }))[0]?.at).toBe(ms);
    for (const fields of [
      { email_id: null },
      { time: "invalid" },
      { time: "2099-01-01T00:00:00Z" },
    ])
      expect(() => receive(auth, JSON.stringify({ ...event, ...fields }))).toThrow();
  });
});
