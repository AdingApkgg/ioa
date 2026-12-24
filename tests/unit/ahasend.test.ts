import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ahasend } from "../../apps/api/providers/ahasend";

const account = "4cdd7bdd-294e-4762-892f-83d40abf5a87";
const from = "noreply@example.test";
const mail = { to: "verify@example.test", subject: "iOA", text: "测试" };
const id = "019a0c3e-7c3e-7b2a-9d4e-5f6a7b8c9d0e";
const time = "2024-05-06T09:50:16.687031577Z";
const data = { account_id: account, recipient: mail.to, id, message_id_header: "<x@example.test>" };
const secret = "aha-whsec-test-only";

const receive = ahasend.receiver((name) => {
  if (name === "AHASEND_ACCOUNT_ID") return account;
  expect(name).toBe("AHASEND_WEBHOOK_SECRET");
  return secret;
});

function signed(raw: string, key = secret, offset = 0) {
  const ts = Math.floor(Date.now() / 1000) + offset;
  const signature = createHmac("sha256", key).update(`delivery.${ts}.${raw}`).digest("base64");
  return new Headers({
    "webhook-id": "delivery",
    "webhook-timestamp": String(ts),
    "webhook-signature": `v1,${signature}`,
  });
}

function dispatch(type: string, fields: unknown = data) {
  const raw = JSON.stringify({ type, data: fields, timestamp: time });
  return receive(signed(raw), raw);
}

describe("AhaSend HTTP", () => {
  it("使用账号 v2 端点，关闭追踪并按收件人检查 202 响应", () => {
    const send = ahasend.sender((name) => {
      if (name === "AHASEND_ACCOUNT_ID") return account;
      expect(name).toBe("AHASEND_API_KEY");
      return "test-only";
    }, from);
    const req = send(mail, "job");
    expect(req.url).toBe(`https://api.ahasend.com/v2/accounts/${account}/messages`);
    expect(req.headers.Authorization).toBe("Bearer test-only");
    expect(req.headers["Idempotency-Key"]).toBe("ioa/job");
    expect(req.body).toMatchObject({
      from: { email: from },
      recipients: [{ email: mail.to }],
      subject: mail.subject,
      text_content: mail.text,
      tracking: { open: false, click: false },
    });
    const message = { recipient: { email: mail.to }, id, status: "queued" };
    expect(req.receipt({ data: [message] })).toBe(id);
    const failure = { ...message, status: "error", id: null };
    expect(req.receipt({ data: [failure] })).toBe("!rejected");
    expect(req.receipt({ data: [{ ...message, recipient: { email: from } }] })).toBeNull();
    expect(req.receipt({ data: [message, failure] })).toBeNull();
    expect(req.receipt({ data: [{ ...message, id: null }] })).toBeNull();
    expect(req.receipt({ data: [{ ...message, status: "other" }] })).toBeNull();
    expect(req.receipt({})).toBeNull();
    expect(() => ahasend.sender(() => "../elsewhere", from)).toThrow();
  });

  it("签名使用带前缀的完整密钥，拒绝篡改、超时和跨账号回调", () => {
    const raw = JSON.stringify({ type: "message.reception" });
    expect(receive(signed(raw), raw)).toEqual([]);
    expect(() => receive(signed(raw, "test-only"), raw)).toThrow();
    expect(() => receive(signed(raw), `${raw} `)).toThrow();
    expect(() => receive(signed(raw, secret, -310), raw)).toThrow();
    expect(() => dispatch("message.delivered", { ...data, account_id: id })).toThrow();
    expect(() => dispatch("message.delivered", { ...data, id: null })).toThrow();
  });

  it("使用 data.id 关联回执，区分临时延迟、失败和硬退信", () => {
    for (const [type, kind] of Object.entries({
      "message.delivered": "delivered",
      "message.transient_error": "deferred",
      "message.failed": "failed",
      "message.bounced": "bounce",
      "message.suppressed": "suppressed",
    })) {
      expect(dispatch(type)).toEqual([
        { kind, messageId: id, recipient: mail.to, at: Date.parse(time) },
      ]);
    }
    expect(dispatch("message.delivered", { ...data, campaign_id: "marketing" })).toEqual([]);
  });

  it("只按官方约定的地址级投诉标识识别投诉，其他原因不判为硬退信", () => {
    const address = { recipient: mail.to, account_id: account };
    const reason = "FBL Complaint Report";
    expect(dispatch("suppression.created", { ...address, reason })).toEqual([
      { kind: "complaint", messageId: null, recipient: mail.to, at: Date.parse(time) },
    ]);
    const result = dispatch("suppression.created", { ...address, reason: "Invalid Recipient" });
    expect(result[0]?.kind).toBe("suppressed");
    expect(dispatch("suppression.deleted", address)).toEqual([]);
  });
});
