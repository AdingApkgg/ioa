import { type MailEvent, type Need, type Provider, record, standard, str } from "./types";

function accountId(need: Need) {
  const id = need("AHASEND_ACCOUNT_ID").toLowerCase();
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))
    throw new Error("Invalid AhaSend account ID");
  return id;
}

function messageId(value: unknown) {
  const id = str(value);
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error("Invalid AhaSend message ID");
  return id;
}

const events = new Map<string, MailEvent["kind"]>([
  ["message.delivered", "delivered"],
  ["message.transient_error", "deferred"],
  ["message.bounced", "bounce"],
  ["message.failed", "failed"],
  ["message.suppressed", "suppressed"],
]);

export const ahasend: Provider = {
  sender(need, from) {
    const account = accountId(need);
    const key = need("AHASEND_API_KEY");
    return (mail, id) => ({
      url: `https://api.ahasend.com/v2/accounts/${account}/messages`,
      headers: { Authorization: `Bearer ${key}`, "Idempotency-Key": `ioa/${id}` },
      body: {
        from: { email: from },
        recipients: [{ email: mail.to }],
        subject: mail.subject,
        text_content: mail.text,
        ...(mail.html ? { html_content: mail.html } : {}),
        tracking: { open: false, click: false },
        // 仅获批账号能禁止服务商留存正文，其余账号按控制台设置处理。
        retention: { data: 0 },
      },
      receipt(data) {
        try {
          // HTTP 202 也可能有逐个收件人返回的错误。
          const messages = record(data).data;
          if (!Array.isArray(messages) || messages.length !== 1) return null;
          const result = record(messages[0]);
          if (str(record(result.recipient).email).toLowerCase() !== mail.to.toLowerCase())
            return null;
          if (result.status === "error") return "!rejected";
          if (result.status !== "queued" && result.status !== "scheduled") return null;
          return messageId(result.id);
        } catch {
          return null;
        }
      },
    });
  },
  receiver(need) {
    const account = accountId(need);
    const secret = need("AHASEND_WEBHOOK_SECRET");
    return (headers, raw) => {
      standard(headers, raw, secret, "webhook");
      const event = record(JSON.parse(raw));
      const type = str(event.type);
      let kind = events.get(type);
      if (!kind && type !== "suppression.created") return [];
      const data = record(event.data);
      const at = Date.parse(str(event.timestamp));
      if (!Number.isFinite(at) || str(data.account_id).toLowerCase() !== account)
        throw new Error("Invalid AhaSend event");
      if (data.campaign_id) return [];
      // 事务邮件投诉只产生地址级事件，reason 也允许自定义，不能据此猜测硬退信。
      if (!kind) {
        kind = str(data.reason) === "FBL Complaint Report" ? "complaint" : "suppressed";
        return [{ messageId: null, recipient: str(data.recipient), kind, at }];
      }
      return [{ messageId: messageId(data.id), recipient: str(data.recipient), kind, at }];
    };
  },
};
