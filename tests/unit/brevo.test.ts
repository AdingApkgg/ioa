import { describe, expect, it } from "vitest";
import { brevo } from "../../apps/api/providers/brevo";

const from = "ioa@example.test";
const mail = { to: "abc@example.test", subject: "验证", text: "测试正文" };
const id = "201798300811.5787683@relay.domain.com";
const event = { event: "delivered", "message-id": id, email: mail.to, ts_event: 1604933654 };
const headers = new Headers({ Authorization: "Bearer hook-test" });
function need(name: string) {
  if (name === "BREVO_API_KEY") return "brevo-test";
  if (name === "BREVO_WEBHOOK_SECRET") return "hook-test";
  throw new Error(name);
}
const request = brevo.sender(need, from);
const receive = brevo.receiver(need);

describe("Brevo 事务邮件", () => {
  it("构造单收件人请求，回执与送达回调使用同一 ID", () => {
    const req = request(mail, "job");
    expect(req.url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(req.headers).toEqual({ "api-key": "brevo-test" });
    expect(req.body).toEqual({
      sender: { email: from },
      to: [{ email: mail.to }],
      subject: mail.subject,
      textContent: mail.text,
    });
    expect(req.receipt({ messageId: `<${id}>` })).toBe(id);
    expect(receive(headers, JSON.stringify(event))).toEqual([
      { messageId: id, recipient: mail.to, kind: "delivered", at: 1604933654000 },
    ]);
  });

  it("不明确的 2xx 响应不判成功或拒绝", () => {
    const { receipt } = request(mail, "job");
    for (const value of [null, { messageIds: [id] }, { messageId: "<>" }, { messageId: 120 }])
      expect(receipt(value)).toBeNull();
    expect(receipt({ messageId: "!rejected" })).toBeNull();
  });

  it("提交、点击不算送达，只有硬退信和投诉进入对应类别", () => {
    const batch = [
      "request",
      "click",
      "hard_bounce",
      "soft_bounce",
      "spam",
      "blocked",
      "deferred",
      "invalid_email",
      "error",
    ].map((name) => ({ ...event, event: name, "message-id": `<${id}>` }));
    const result = receive(headers, JSON.stringify(batch));
    expect(result.map((e) => e.kind)).toEqual([
      "bounce",
      "failed",
      "complaint",
      "suppressed",
      "deferred",
      "failed",
      "failed",
    ]);
    expect(result.every((e) => e.messageId === id)).toBe(true);
  });

  it("缺失或错误的凭据、错误时间、无效 ID 全部拒绝", () => {
    const raw = JSON.stringify(event);
    expect(() => receive(new Headers(), raw)).toThrow();
    expect(() => receive(new Headers({ authorization: "Bearer brevo-test" }), raw)).toThrow();
    expect(() => receive(headers, JSON.stringify({ ...event, ts_event: -1 }))).toThrow();
    expect(() => receive(headers, JSON.stringify({ ...event, "message-id": "<abc" }))).toThrow();
  });
});
