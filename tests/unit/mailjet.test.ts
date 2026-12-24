import { describe, expect, it } from "vitest";
import { mailjet } from "../../apps/api/providers/mailjet";

const from = "ioa@example.test";
const mail = { to: "abc@example.test", subject: "验证", text: "测试正文" };
const id = "1ab23cd4-e567-4901-8345-6789f0af1234";
const env: Record<string, string> = {
  MAILJET_API_KEY: "public",
  MAILJET_SECRET_KEY: "private",
  MAILJET_WEBHOOK_SECRET: "hook-test",
};
function need(name: string) {
  const value = env[name];
  if (!value) throw new Error(name);
  return value;
}
const request = mailjet.sender(need, from);
const receive = mailjet.receiver(need);
const headers = new Headers({ Authorization: `Basic ${btoa("ioa:hook-test")}` });
const event = { event: "sent", email: mail.to, Message_GUID: id, time: 1433333949 };

describe("Mailjet Send API v3.1", () => {
  it("使用独立的 Basic 凭据并关闭点击和打开追踪", () => {
    const req = request(mail, "job");
    expect(req.url).toBe("https://api.mailjet.com/v3.1/send");
    expect(req.headers.authorization).toBe(`Basic ${btoa("public:private")}`);
    expect(req.body).toEqual({
      Messages: [
        {
          From: { Email: from },
          To: [{ Email: mail.to }],
          Subject: mail.subject,
          TextPart: mail.text,
          CustomID: "job",
          TrackOpens: "disabled",
          TrackClicks: "disabled",
        },
      ],
    });
  });

  it("匹配 MessageUUID 和 Message_GUID，不读取可能丢失精度的数字 ID", () => {
    const { receipt } = request(mail, "job");
    const recipient = { Email: mail.to, MessageUUID: id };
    expect(receipt({ Messages: [{ Status: "success", To: [recipient] }] })).toBe(id);
    const raw = JSON.stringify(event).replace("{", '{"MessageID":19421777835146490,');
    expect(receive(headers, raw)).toEqual([
      { messageId: id, recipient: mail.to, kind: "delivered", at: 1433333949000 },
    ]);
  });

  it("区分明确拒绝、字段缺失及收件人不匹配", () => {
    const { receipt } = request(mail, "job");
    expect(receipt({ Messages: [{ Status: "error", Errors: [{ StatusCode: 400 }] }] })).toBe(
      "!rejected",
    );
    const ok = { Status: "success" };
    for (const data of [
      null,
      { Messages: [ok, ok] },
      { Messages: [{ ...ok, To: [{ Email: mail.to, MessageID: 42 }] }] },
      { Messages: [{ ...ok, To: [{ Email: "other@example.test", MessageUUID: id }] }] },
    ])
      expect(receipt(data)).toBeNull();
  });

  it("兼容批量回调，临时退信和服务商拦截不记作硬退信", () => {
    const batch = [
      { ...event, event: "bounce", hard_bounce: true },
      { ...event, event: "bounce", hard_bounce: false, blocked: true },
      { ...event, event: "blocked" },
      { ...event, event: "spam" },
      { ...event, event: "open" },
    ];
    const events = receive(headers, JSON.stringify(batch));
    expect(events.map((e) => e.kind)).toEqual(["bounce", "failed", "suppressed", "complaint"]);
  });

  it("禁止用发送凭据调用回调，拒绝缺少时间或 GUID 的有效事件", () => {
    const raw = JSON.stringify(event);
    expect(() => receive(new Headers(), raw)).toThrow();
    expect(() => receive(new Headers(request(mail, "job").headers), raw)).toThrow();
    expect(() => receive(headers, JSON.stringify({ ...event, time: null }))).toThrow();
    expect(() => receive(headers, JSON.stringify({ ...event, Message_GUID: null }))).toThrow();
  });
});
