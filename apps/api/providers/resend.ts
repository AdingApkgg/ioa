import { type MailEvent, type Provider, record, standard, str } from "./types";

function messageId(value: unknown) {
  const id = str(value);
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error("Invalid Resend message ID");
  return id;
}

const events = new Map<string, MailEvent["kind"]>([
  ["email.delivered", "delivered"],
  ["email.delivery_delayed", "deferred"],
  ["email.failed", "failed"],
  ["email.complained", "complaint"],
  ["email.suppressed", "suppressed"],
]);

export const resend: Provider = {
  sender(need, from) {
    const key = need("RESEND_API_KEY");
    return (mail, id) => ({
      url: "https://api.resend.com/emails",
      headers: { Authorization: `Bearer ${key}`, "Idempotency-Key": `ioa/${id}` },
      body: {
        from,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
      },
      receipt(data) {
        try {
          return messageId(record(data).id);
        } catch {
          return null;
        }
      },
    });
  },
  receiver(need) {
    const secret = need("RESEND_WEBHOOK_SECRET");
    // Buffer 的解码会忽略部分非法字符，启动时回编码校验，兼容省略末尾填充的密钥。
    const encoded = secret.slice(6);
    const canonical = Buffer.from(encoded, "base64").toString("base64");
    if (
      !secret.startsWith("whsec_") ||
      secret.length < 24 ||
      (encoded !== canonical && encoded !== canonical.replace(/=+$/, ""))
    )
      throw new Error("Invalid Resend webhook secret");
    return (headers, raw) => {
      standard(headers, raw, secret, "svix");
      const event = record(JSON.parse(raw));
      const type = str(event.type);
      let kind = events.get(type);
      if (!kind && type !== "email.bounced") return [];
      const data = record(event.data);
      if (!kind) {
        // 仅明确的永久退信才能进入全局退信名单。
        kind = record(data.bounce).type === "Permanent" ? "bounce" : "failed";
      }
      const at = Date.parse(str(event.created_at));
      if (!Number.isFinite(at) || !Array.isArray(data.to) || data.to.length !== 1)
        throw new Error("Invalid Resend event");
      // email_id 是发信回执 ID。message_id 是另一个可选的 RFC 邮件头。
      return [{ messageId: messageId(data.email_id), recipient: str(data.to[0]), kind, at }];
    };
  },
};
