import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { resend } from "../../apps/api/providers/resend";

const from = "noreply@example.test";
const mail = { to: "verify@example.test", subject: "iOA", text: "测试" };
const id = "56761188-7520-42d8-8898-ff6fc54ce618";
const time = "2026-02-22T23:41:12.126Z";
const data = { email_id: id, message_id: "<other@example.test>", to: [mail.to] };
const key = Buffer.from("test-only-resend-webhook-key");
const receive = resend.receiver((name) => {
  expect(name).toBe("RESEND_WEBHOOK_SECRET");
  return `whsec_${key.toString("base64")}`;
});

function signed(raw: string, offset = 0) {
  const ts = Math.floor(Date.now() / 1000) + offset;
  const signature = createHmac("sha256", key).update(`msg_test.${ts}.${raw}`).digest("base64");
  return new Headers({
    "svix-id": "msg_test",
    "svix-timestamp": String(ts),
    "svix-signature": `v1,old v1,${signature}`,
  });
}

function dispatch(type: string, fields: unknown = data) {
  const raw = JSON.stringify({ type, data: fields, created_at: time });
  return receive(signed(raw), raw);
}

describe("Resend HTTP", () => {
  it("单封纯文本携带稳定的幂等键，只接受有效的发送回执", () => {
    const send = resend.sender((name) => {
      expect(name).toBe("RESEND_API_KEY");
      return "test-only";
    }, from);
    const req = send(mail, "job");
    expect(req.url).toBe("https://api.resend.com/emails");
    expect(req.headers.Authorization).toBe("Bearer test-only");
    expect(req.headers["Idempotency-Key"]).toBe("ioa/job");
    expect(req.body).toEqual({ from, to: [mail.to], subject: mail.subject, text: mail.text });
    expect(req.receipt({ id })).toBe(id);
    for (const bad of [null, { id: "" }, { id: "!rejected" }, { data: { id } }])
      expect(req.receipt(bad)).toBeNull();
  });

  it("按原始正文和签发时间验签，轮换期间接受任一合法签名", () => {
    const raw = JSON.stringify({ type: "email.sent" }, null, 2);
    expect(receive(signed(raw), raw)).toEqual([]);
    expect(() => receive(signed(raw), `${raw} `)).toThrow();
    expect(() => receive(signed(raw, -310), raw)).toThrow();
    expect(() => receive(signed(raw, 310), raw)).toThrow();
    expect(() => receive(new Headers(), raw)).toThrow();
  });

  it("用 email_id 对应回执，忽略 RFC 邮件头和非投递事件", () => {
    for (const [type, kind] of Object.entries({
      "email.delivered": "delivered",
      "email.failed": "failed",
      "email.delivery_delayed": "deferred",
      "email.suppressed": "suppressed",
      "email.complained": "complaint",
    })) {
      expect(dispatch(type)).toEqual([
        { kind, messageId: id, recipient: mail.to, at: Date.parse(time) },
      ]);
    }
    expect(dispatch("email.opened")).toEqual([]);
    expect(() => dispatch("email.delivered", { ...data, to: [mail.to, from] })).toThrow();
    expect(() => dispatch("email.delivered", { ...data, email_id: null })).toThrow();
  });

  it("只认 Permanent 为硬退信", () => {
    for (const type of ["Permanent", "Temporary", "Undetermined"]) {
      const result = dispatch("email.bounced", { ...data, bounce: { type } });
      expect(result[0]?.kind).toBe(type === "Permanent" ? "bounce" : "failed");
    }
  });
});
