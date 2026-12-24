import { createHmac } from "node:crypto";
import { equal, type MailEvent, type Provider, record, str } from "./types";

function messageId(value: unknown) {
  const id = str(value);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid Mailtrap message ID");
  return id;
}

const events = new Map<string, MailEvent["kind"]>([
  ["delivery", "delivered"],
  ["bounce", "bounce"],
  ["soft bounce", "deferred"],
  ["spam", "complaint"],
  ["suspension", "deferred"],
  ["reject", "suppressed"],
]);

export const mailtrap: Provider = {
  sender(need, from) {
    const token = need("MAILTRAP_API_TOKEN");
    return (mail) => ({
      url: "https://send.api.mailtrap.io/api/send",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        from: { email: from },
        to: [{ email: mail.to }],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
      },
      receipt(data) {
        try {
          const { success, message_ids: ids } = record(data);
          if (success === false) return "!rejected";
          if (success !== true || !Array.isArray(ids) || ids.length !== 1) return null;
          return messageId(ids[0]);
        } catch {
          return null;
        }
      },
    });
  },
  receiver(need) {
    // 签名密钥按面板给出的 32 位十六进制文本原样使用，不能先解码。
    const secret = need("MAILTRAP_WEBHOOK_SECRET");
    if (!/^[a-f0-9]{32}$/i.test(secret)) throw new Error("Invalid Mailtrap signing secret");
    return (headers, raw) => {
      const expected = createHmac("sha256", secret).update(raw).digest("hex");
      if (!equal(str(headers.get("Mailtrap-Signature")), expected))
        throw new Error("Invalid Mailtrap signature");
      const batch = record(JSON.parse(raw)).events;
      if (!Array.isArray(batch)) throw new Error("Invalid Mailtrap batch");
      const result: MailEvent[] = [];
      for (const item of batch) {
        const event = record(item);
        const kind = events.get(str(event.event));
        if (!kind || event.sending_stream === "bulk") continue;
        // 只有事件时间，没有独立签名时间。服务商会重试旧事件，由数据库做幂等去重。
        const time = event.timestamp;
        if (
          typeof time !== "number" ||
          !Number.isInteger(time) ||
          time <= 0 ||
          time * 1000 > Date.now() + 300000
        )
          throw new Error("Invalid Mailtrap event time");
        result.push({
          messageId: messageId(event.message_id),
          recipient: str(event.email),
          // bounce 也可能是策略、超时或邮箱已满。仅明确无效的收件地址进入全局停发名单。
          kind: kind === "bounce" && event.bounce_category !== "badrecipient" ? "failed" : kind,
          at: time * 1000,
        });
      }
      return result;
    };
  },
};
