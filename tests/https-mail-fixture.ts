// 仅挂入演练容器，由内部网络别名指向本机。只返回模拟回执，不转发、不保存邮件。
import { strict as assert } from "node:assert";

assert.equal(process.env.IOA_HTTPS_FIXTURE, "isolated");
const account = "11111111-1111-4111-8111-111111111111";
const id = "00000000-0000-4000-8000-000000000001";
const from = "noreply@example.test";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function verify(sender: unknown, email: unknown, subject: unknown, body: unknown) {
  assert.equal(sender, from);
  assert(typeof email === "string" && /^[a-z0-9._+-]+@example\.test$/.test(email));
  assert.equal(subject, "iOA 注册验证码");
  assert(
    typeof body === "string" && /^你的验证码为 [1-9]\d{7}，10 分钟内有效。请勿转发。$/.test(body),
  );
  return email;
}

function result(email: string, data: unknown, status = 200) {
  if (email === "ambiguous@example.test") return new Response(null, { status: 502 });
  return Response.json(data, { status });
}

Bun.serve({
  port: 443,
  hostname: "0.0.0.0",
  tls: { key: Bun.file("/cert/test.key"), cert: Bun.file("/cert/test.crt") },
  maxRequestBodySize: 16384,
  async fetch(request) {
    try {
      const { headers } = request;
      assert.equal(request.method, "POST");
      assert.equal(headers.get("content-type"), "application/json");
      const auth = headers.get("authorization");
      const checkIdempotency = () => {
        const key = headers.get("idempotency-key");
        assert(key?.startsWith("ioa/") && uuid.test(key.slice(4)));
      };
      const data = JSON.parse(await request.text());
      assert(!data.cc && !data.bcc);
      switch (new URL(request.url).href) {
        case "https://api.brevo.com/v3/smtp/email": {
          assert.equal(headers.get("api-key"), "fixture-BREVO_API_KEY");
          assert.equal(data.to.length, 1);
          const email = verify(data.sender.email, data.to[0].email, data.subject, data.textContent);
          if (email === "throttle@example.test")
            return new Response(null, { status: 429, headers: { "Retry-After": "120" } });
          return result(email, { messageId: `<${id}>` }, 201);
        }
        case "https://api.mailjet.com/v3.1/send": {
          assert.equal(auth, `Basic ${btoa("fixture-MAILJET_API_KEY:fixture-MAILJET_SECRET_KEY")}`);
          assert.equal(data.Messages.length, 1);
          const msg = data.Messages[0];
          assert(!msg.Cc && !msg.Bcc && uuid.test(msg.CustomID));
          assert.equal(msg.To.length, 1);
          assert.equal(msg.TrackOpens, "disabled");
          assert.equal(msg.TrackClicks, "disabled");
          const email = verify(msg.From.Email, msg.To[0].Email, msg.Subject, msg.TextPart);
          const to = [{ Email: email, MessageUUID: id }];
          return result(email, { Messages: [{ Status: "success", To: to }] });
        }
        case "https://api.resend.com/emails": {
          assert.equal(auth, "Bearer fixture-RESEND_API_KEY");
          checkIdempotency();
          assert.equal(data.to.length, 1);
          const email = verify(data.from, data.to[0], data.subject, data.text);
          return result(email, { id });
        }
        case "https://api.smtp2go.com/v3/email/send": {
          assert.equal(headers.get("X-Smtp2go-Api-Key"), "fixture-SMTP2GO_API_KEY");
          assert.equal(data.to.length, 1);
          assert.equal(data.fastaccept, false);
          const email = verify(data.sender, data.to[0], data.subject, data.text_body);
          return result(email, { data: { succeeded: 1, failed: 0, failures: [], email_id: id } });
        }
        case "https://send.api.mailtrap.io/api/send": {
          assert.equal(auth, "Bearer fixture-MAILTRAP_API_TOKEN");
          assert.equal(data.to.length, 1);
          const email = verify(data.from.email, data.to[0].email, data.subject, data.text);
          return result(email, { success: true, message_ids: [id] });
        }
        case `https://api.ahasend.com/v2/accounts/${account}/messages`: {
          assert.equal(auth, "Bearer fixture-AHASEND_API_KEY");
          checkIdempotency();
          assert.equal(data.recipients.length, 1);
          assert.deepEqual(data.tracking, { open: false, click: false });
          const email = verify(
            data.from.email,
            data.recipients[0].email,
            data.subject,
            data.text_content,
          );
          return result(email, { data: [{ recipient: { email }, id, status: "queued" }] }, 202);
        }
        default:
          return new Response(null, { status: 404 });
      }
    } catch {
      // 断言失败可能包含凭据或验证码，不向日志或响应输出错误对象。
      return new Response(null, { status: 400 });
    }
  },
});
