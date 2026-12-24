import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mailtrap } from "../../apps/api/providers/mailtrap";

const from = "sender@example.test";
const mail = { to: "user@example.test", subject: "注册", text: "仅用于隔离测试" };
const key = "0123456789abcdef0123456789abcdef";
const send = mailtrap.sender((name) => name, from);
const receive = mailtrap.receiver((name) => (name === "MAILTRAP_WEBHOOK_SECRET" ? key : ""));
const id = "1df37d17-0286-4d8b-8edf-bc4ec5be86e6";
const event = {
  event: "delivery",
  timestamp: 1728669700,
  sending_stream: "transactional",
  message_id: id,
  event_id: "bede7236-2284-43d6-a953-1fdcafd0fdbc",
  email: mail.to,
};

function signed(raw: string) {
  return new Headers({ "Mailtrap-Signature": createHmac("sha256", key).update(raw).digest("hex") });
}

describe("Mailtrap 事务邮件", () => {
  it("使用正式事务流，只接受单收件人成功回执", () => {
    const request = send(mail, "job");
    expect(request.url).toBe("https://send.api.mailtrap.io/api/send");
    expect(request.headers.Authorization).toBe("Bearer MAILTRAP_API_TOKEN");
    expect(request.body).toEqual({
      from: { email: from },
      to: [{ email: mail.to }],
      subject: mail.subject,
      text: mail.text,
    });
    expect(request.receipt({ success: true, message_ids: [id] })).toBe(id);
    expect(request.receipt({ success: false, errors: ["denied"] })).toBe("!rejected");
    for (const ids of [null, [], [id, id], [123], ["!rejected"]])
      expect(request.receipt({ success: true, message_ids: ids })).toBeNull();
  });

  it("按原始字节校验批量回调，拒绝内容改动和错误密钥格式", () => {
    const raw = JSON.stringify({ events: [event] }, null, 2);
    const headers = signed(raw);
    expect(receive(headers, raw)).toEqual([
      { kind: "delivered", recipient: mail.to, messageId: id, at: event.timestamp * 1000 },
    ]);
    expect(() => receive(headers, JSON.stringify({ events: [event] }))).toThrow();
    expect(() => receive(new Headers(), raw)).toThrow();
    expect(() => mailtrap.receiver(() => "short")).toThrow();
  });

  it("区分永久、临时、策略拒收与真实投诉，过滤非事务流和打开事件", () => {
    const raw = JSON.stringify({
      events: [
        { ...event, event: "bounce", bounce_category: "badrecipient" },
        { ...event, event: "soft bounce" },
        { ...event, event: "bounce", bounce_category: "spam" },
        { ...event, event: "bounce", bounce_category: "overquota" },
        { ...event, event: "bounce" },
        { ...event, event: "spam" },
        { ...event, event: "reject" },
        { ...event, event: "suspension" },
        { ...event, event: "spam", sending_stream: "bulk" },
        { event: "open" },
      ],
    });
    expect(receive(signed(raw), raw).map((row) => row.kind)).toEqual([
      "bounce",
      "deferred",
      "failed",
      "failed",
      "failed",
      "complaint",
      "suppressed",
      "deferred",
    ]);
  });

  it("拒绝非数组、缺失邮件 ID 和异常时间的整批事件", () => {
    for (const events of [
      event,
      [event, { ...event, message_id: null }],
      [{ ...event, timestamp: event.timestamp * 1000 }],
      [{ ...event, timestamp: null }],
    ]) {
      const raw = JSON.stringify({ events });
      expect(() => receive(signed(raw), raw)).toThrow();
    }
  });
});
