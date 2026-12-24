// 只挂入一次性容器。TLS 连接只接受固定的 .test 收件人，丢弃邮件内容。

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createServer } from "node:tls";

assert.equal(process.env.IOA_SMTP_FIXTURE, "isolated");
createServer(
  { cert: readFileSync("/cert/test.crt"), key: readFileSync("/cert/test.key") },
  (socket) => {
    let input = "";
    let authenticated = "";
    let addressed = "";
    let idempotencyKey = false;
    let reading = false;
    const send = (line: string) => socket.write(`${line}\r\n`);
    send("220 smtp-fixture ESMTP");
    socket.setEncoding("utf8");
    socket.setTimeout(15000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      input += chunk;
      while (input.includes("\r\n")) {
        const end = input.indexOf("\r\n");
        const line = input.slice(0, end);
        input = input.slice(end + 2);
        if (reading) {
          if (/^Resend-Idempotency-Key: ioa\/[0-9a-f-]{36}$/i.test(line)) idempotencyKey = true;
          if (line === ".") {
            reading = false;
            if (addressed === "lost") {
              socket.destroy();
              return;
            }
            if (authenticated === "resend" && !idempotencyKey) send("554 missing idempotency key");
            else send("250 captured");
          }
          continue;
        }
        if (line.startsWith("EHLO ")) send("250-smtp-fixture\r\n250 AUTH PLAIN");
        else if (line.startsWith("AUTH PLAIN ")) {
          const [, login, password] = Buffer.from(line.slice(11), "base64").toString().split("\0");
          if (password !== "local-only" || !login) send("535 denied");
          else if (login === "brevo") send("454 4.3.0 service unavailable");
          else {
            authenticated = login;
            send("235 authenticated");
          }
        } else if (line === "MAIL FROM:<noreply@example.test>" && authenticated) send("250 sender");
        else if (line.startsWith("RCPT TO:")) {
          const recipient = line.match(/^RCPT TO:<([a-z]+)@example\.test>$/)?.[1];
          const expected: Record<string, string> = {
            check: "fixture",
            replace: "fixture",
            backup: "mailjet",
            quota: "resend",
            last: "smtp2go",
            lost: "smtp2go",
          };
          if (recipient && expected[recipient] === authenticated) {
            addressed = recipient;
            send("250 recipient");
          } else send("550 5.1.1 recipient rejected");
        } else if (line === "DATA" && addressed) {
          reading = true;
          send("354 continue");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else send("550 rejected");
      }
    });
  },
).listen(465, "0.0.0.0");
