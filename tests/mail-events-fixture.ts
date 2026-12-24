// 与演练收件器使用同一批模拟 ID。只允许回放到宿主机回环地址上的隔离 Caddy。
import { strict as assert } from "node:assert";
import { createHmac, randomUUID } from "node:crypto";
import { request } from "node:http";

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error(`Missing fixture variable ${key}`);
  return value;
}

const [provider, kind, email, mode = "normal"] = process.argv.slice(2);
assert(provider);
assert(kind === "delivered" || kind === "bounce" || kind === "complaint" || kind === "deferred");
assert(email && /^[a-z0-9._+-]+@example\.test$/.test(email));
assert(["normal", "invalid", "wrongid", "stale", "early"].includes(mode));
const port = Number(required("IOA_PORT"));
assert(Number.isInteger(port) && port > 0 && port <= 65535);

const id =
  mode === "wrongid"
    ? "00000000-0000-4000-8000-000000000002"
    : "00000000-0000-4000-8000-000000000001";
const now = Math.floor(Date.now() / 1000);
// 事件可能晚到或重复投递。签名时间总是当前时刻，独立测试事件发生时间的边界。
const time = now - (mode === "stale" ? 45 * 86400 : mode === "early" ? 75 : 0);
const iso = new Date(time * 1000).toISOString();
const headers: Record<string, string> = { Host: "ioa.saop.cc", "Content-Type": "application/json" };

function standard(prefix: "svix" | "webhook", key: Buffer, payload: unknown) {
  const raw = JSON.stringify(payload);
  const event = randomUUID();
  const sig = createHmac("sha256", key).update(`${event}.${now}.${raw}`).digest("base64");
  headers[`${prefix}-id`] = event;
  headers[`${prefix}-timestamp`] = String(now);
  headers[`${prefix}-signature`] = `v1,${sig}`;
  return raw;
}

const payload = () => {
  switch (provider) {
    case "brevo": {
      headers.Authorization = `Bearer ${required("BREVO_WEBHOOK_SECRET")}`;
      const event = kind === "bounce" ? "hard_bounce" : kind === "complaint" ? "spam" : kind;
      return JSON.stringify({ event, email, "message-id": id, ts_event: time });
    }
    case "mailjet": {
      headers.Authorization = `Basic ${btoa(`ioa:${required("MAILJET_WEBHOOK_SECRET")}`)}`;
      const event = kind === "delivered" ? "sent" : kind === "complaint" ? "spam" : "bounce";
      return JSON.stringify([
        { event, email, Message_GUID: id, time, hard_bounce: kind === "bounce" },
      ]);
    }
    case "smtp2go": {
      headers.Authorization = `Bearer ${required("SMTP2GO_WEBHOOK_TOKEN")}`;
      const event = kind === "delivered" ? "delivered" : kind === "complaint" ? "spam" : "bounce";
      const bounce = event === "bounce" ? (kind === "bounce" ? "hard" : "soft") : undefined;
      return JSON.stringify({ event, rcpt: email, email_id: id, time: iso, bounce });
    }
    case "resend": {
      const types = {
        delivered: "email.delivered",
        bounce: "email.bounced",
        complaint: "email.complained",
        deferred: "email.delivery_delayed",
      };
      const secret = required("RESEND_WEBHOOK_SECRET");
      assert(secret.startsWith("whsec_"));
      const bounce = kind === "bounce" ? { type: "Permanent" } : undefined;
      return standard("svix", Buffer.from(secret.slice(6), "base64"), {
        type: types[kind],
        created_at: iso,
        data: { to: [email], email_id: id, bounce },
      });
    }
    case "ahasend": {
      const types = {
        delivered: "message.delivered",
        bounce: "message.bounced",
        complaint: "suppression.created",
        deferred: "message.transient_error",
      };
      const data = { recipient: email, account_id: required("AHASEND_ACCOUNT_ID") };
      const extra = kind === "complaint" ? { reason: "FBL Complaint Report" } : { id };
      return standard("webhook", Buffer.from(required("AHASEND_WEBHOOK_SECRET")), {
        type: types[kind],
        timestamp: iso,
        data: { ...data, ...extra },
      });
    }
    case "mailtrap": {
      const types = {
        delivered: "delivery",
        bounce: "bounce",
        complaint: "spam",
        deferred: "soft bounce",
      };
      const raw = JSON.stringify({
        events: [
          {
            event: types[kind],
            event_id: randomUUID(),
            bounce_category: kind === "bounce" ? "badrecipient" : undefined,
            sending_stream: "transactional",
            message_id: id,
            email,
            timestamp: time,
          },
        ],
      });
      headers["Mailtrap-Signature"] = createHmac("sha256", required("MAILTRAP_WEBHOOK_SECRET"))
        .update(raw)
        .digest("hex");
      return raw;
    }
    default:
      throw new Error("Unknown fixture provider");
  }
};

const body = payload();
if (mode === "invalid") {
  if (headers.Authorization) headers.Authorization = "Bearer invalid";
  else if (provider === "mailtrap") headers["Mailtrap-Signature"] = "0".repeat(64);
  else headers[provider === "resend" ? "svix-signature" : "webhook-signature"] = "v1,invalid";
}
headers["Content-Length"] = String(Buffer.byteLength(body));
const status = await new Promise<number>((resolve, reject) => {
  const req = request(
    {
      hostname: "127.0.0.1",
      port,
      method: "POST",
      path: `/api/mail/events/${provider}`,
      headers,
      signal: AbortSignal.timeout(8000),
    },
    (response) => {
      response.resume();
      if (response.statusCode) resolve(response.statusCode);
      else reject(new Error("Missing fixture response status"));
    },
  );
  req.on("error", reject);
  req.end(body);
});
console.log(status);
