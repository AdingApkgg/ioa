import { equal, type MailEvent, type Provider, record, str } from "./types";

function messageId(value: unknown) {
  const id = str(value);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid SMTP2GO message ID");
  return id;
}

function receipt(payload: unknown) {
  // 该接口处理失败也可能返回 200。单收件人必须有唯一成功记录和邮件 ID。
  try {
    const { succeeded, failed, failures, email_id: id } = record(record(payload).data);
    if (succeeded === 0 && failed === 1) return "!rejected";
    if (succeeded !== 1 || failed !== 0 || !Array.isArray(failures) || failures.length) return null;
    return messageId(id);
  } catch {
    return null;
  }
}

function timestamp(value: unknown) {
  // Webhook 文档给出 UTC，未带时区的日期时间按 UTC 解释，避免依赖 worker 的时区。
  const time = typeof value === "number" ? String(value) : str(value);
  if (/^\d{10}$/.test(time)) return Number(time) * 1000;
  const parts = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d(?:\.\d+)?) ?(Z|[+-]\d\d:?\d\d)?$/.exec(time);
  if (!parts) throw new Error("invalid SMTP2GO timestamp");
  return Date.parse(`${parts[1]}T${parts[2]}${parts[3] ?? "Z"}`);
}

export const smtp2go: Provider = {
  sender(need, from) {
    const token = need("SMTP2GO_API_KEY");
    return (mail) => ({
      url: "https://api.smtp2go.com/v3/email/send",
      headers: { "X-Smtp2go-Api-Key": token },
      body: {
        sender: from,
        to: [mail.to],
        subject: mail.subject,
        text_body: mail.text,
        ...(mail.html ? { html_body: mail.html } : {}),
        fastaccept: false,
      },
      receipt,
    });
  },
  receiver(need) {
    const auth = `Bearer ${need("SMTP2GO_WEBHOOK_TOKEN")}`;
    return (headers, raw) => {
      if (!equal(str(headers.get("authorization")), auth)) throw new Error("invalid SMTP2GO token");
      const event = record(JSON.parse(raw));
      let kind: MailEvent["kind"];
      switch (str(event.event)) {
        case "delivered":
          kind = "delivered";
          break;
        case "spam":
          kind = "complaint";
          break;
        case "bounce":
          kind = event.bounce === "hard" ? "bounce" : "failed";
          break;
        case "reject":
          // 未验证的发件人、沙盒账号等也可能导致 reject，不能标记收件地址无效。
          kind = "suppressed";
          break;
        default:
          return [];
      }
      const at = timestamp(event.time);
      if (!Number.isFinite(at) || at <= 0 || at > Date.now() + 300000)
        throw new Error("Invalid SMTP2GO time");
      return [{ messageId: messageId(event.email_id), recipient: str(event.rcpt), kind, at }];
    };
  },
};
