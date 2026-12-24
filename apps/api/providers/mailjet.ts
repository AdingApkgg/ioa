import { equal, type MailEvent, type Provider, record, str } from "./types";

function basic(user: string, password: string) {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

// MessageID 是可能超过 JS 安全整数的旧标识，统一取发送响应和回调中的字符串 UUID。
function messageId(value: unknown) {
  const id = str(value);
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error("Invalid Mailjet message ID");
  return id.toLowerCase();
}

function eventKind(event: Record<string, unknown>): MailEvent["kind"] | undefined {
  switch (str(event.event)) {
    case "sent":
      // Mailjet 在目标 SMTP 服务器接受后才产生 sent。
      return "delivered";
    case "spam":
      return "complaint";
    case "blocked":
      return "suppressed";
    case "bounce":
      return event.hard_bounce === true ? "bounce" : "failed";
  }
}

export const mailjet: Provider = {
  sender(need, from) {
    const authorization = basic(need("MAILJET_API_KEY"), need("MAILJET_SECRET_KEY"));
    return (mail, id) => ({
      url: "https://api.mailjet.com/v3.1/send",
      headers: { authorization },
      body: {
        Messages: [
          {
            From: { Email: from },
            To: [{ Email: mail.to }],
            Subject: mail.subject,
            TextPart: mail.text,
            ...(mail.html ? { HTMLPart: mail.html } : {}),
            CustomID: id,
            TrackOpens: "disabled",
            TrackClicks: "disabled",
          },
        ],
      },
      receipt(data) {
        try {
          const messages = record(data).Messages;
          if (!Array.isArray(messages) || messages.length !== 1) return null;
          const { Status, To } = record(messages[0]);
          if (Status === "error") return "!rejected";
          if (Status !== "success" || !Array.isArray(To) || To.length !== 1) return null;
          const recipient = record(To[0]);
          if (str(recipient.Email).toLowerCase() !== mail.to.toLowerCase()) return null;
          return messageId(recipient.MessageUUID);
        } catch {
          return null;
        }
      },
    });
  },
  receiver(need) {
    const expected = basic("ioa", need("MAILJET_WEBHOOK_SECRET"));
    return (headers, raw) => {
      if (!equal(headers.get("authorization") ?? "", expected))
        throw new Error("Invalid Mailjet auth");
      // Event API 的分组模式会将多个事件合并为数组。
      const data: unknown = JSON.parse(raw);
      const result: MailEvent[] = [];
      for (const item of Array.isArray(data) ? data : [data]) {
        const event = record(item);
        const kind = eventKind(event);
        if (!kind) continue;
        const time = event.time;
        if (typeof time !== "number" || !Number.isInteger(time) || time <= 0 || time >= 1e10)
          throw new Error("Invalid Mailjet event time");
        result.push({
          kind,
          recipient: str(event.email),
          messageId: messageId(event.Message_GUID),
          at: time * 1000,
        });
      }
      return result;
    };
  },
};
