import { equal, type MailEvent, type Provider, record, str } from "./types";

// API 示例在 ID 外带一对尖括号，事务邮件回调通常省略。保留内部大小写。
function messageId(value: unknown) {
  const raw = str(value);
  const id = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  if (!id || id === "!rejected" || /[<>\s]/.test(id)) throw new Error("Invalid Brevo message ID");
  return id;
}

const events = new Map<string, MailEvent["kind"]>([
  ["delivered", "delivered"],
  ["hard_bounce", "bounce"],
  ["spam", "complaint"],
  ["deferred", "deferred"],
  ["soft_bounce", "failed"],
  ["error", "failed"],
  ["invalid_email", "failed"],
  ["blocked", "suppressed"],
]);

export const brevo: Provider = {
  sender(need, from) {
    const key = need("BREVO_API_KEY");
    return (mail) => ({
      url: "https://api.brevo.com/v3/smtp/email",
      headers: { "api-key": key },
      body: {
        sender: { email: from },
        to: [{ email: mail.to }],
        subject: mail.subject,
        textContent: mail.text,
        ...(mail.html ? { htmlContent: mail.html } : {}),
      },
      receipt(data) {
        try {
          return messageId(record(data).messageId);
        } catch {
          return null;
        }
      },
    });
  },
  receiver(need) {
    const expected = `Bearer ${need("BREVO_WEBHOOK_SECRET")}`;
    return (headers, raw) => {
      if (!equal(headers.get("authorization") ?? "", expected))
        throw new Error("Invalid Brevo auth");
      const data: unknown = JSON.parse(raw);
      const result: MailEvent[] = [];
      for (const item of Array.isArray(data) ? data : [data]) {
        const event = record(item);
        const kind = events.get(str(event.event));
        // request 表示提交，不能提前记作对方邮件服务器已接收。
        if (!kind) continue;
        const time = event.ts_event ?? event.ts;
        if (typeof time !== "number" || !Number.isInteger(time) || time <= 0 || time >= 1e10)
          throw new Error("Invalid Brevo event time");
        result.push({
          kind,
          messageId: messageId(event["message-id"]),
          recipient: str(event.email),
          at: time * 1000,
        });
      }
      return result;
    };
  },
};
