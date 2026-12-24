// 独立编译后仅挂载到一次性的 worker 容器。不会启动常驻队列或开放注册接口。
// 标准输入为已授权的收件人、发件人、单家发信配置，不接受自定内容或 URL。
import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { mailBudget } from "../apps/api/mail-budget";
import { mailDigest } from "../apps/api/mail-feedback";
import { httpProviders } from "../apps/api/mail-http";
import { channels, sendWithFailover } from "../apps/api/mail-routes";

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("mail probe precondition");
}
async function run() {
  const [action, provider, batch, ...extra] = process.argv.slice(2);
  check((action === "status" || action === "send-once") && provider && !extra.length);
  check(batch && /^[a-f0-9]{32}$/.test(batch));
  const env = process.env;
  check(
    env.IOA_ENV === "production" &&
      env.IOA_MAIL_MODE === "disabled" &&
      env.IOA_REGISTRATION === "invite",
  );
  check(!env.IOA_INVITE_EMAILS && env.IOA_ORIGIN === "https://ioa.saop.cc");
  const key = env.IOA_MAIL_KEY;
  check(key && key.length >= 32 && env.DATABASE_URL);
  const input: Record<string, string> = Object.create(null);
  for (const line of (await Bun.stdin.text()).split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const pair = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    check(pair?.[1] && pair[2] !== undefined && !Object.hasOwn(input, pair[1]));
    input[pair[1]] = pair[2];
  }
  const settings = { ...input, IOA_MAIL_MODE: "http", IOA_HTTP_PROVIDERS: provider };
  const [name] = httpProviders(settings);
  check(name === provider);
  const to = input.IOA_PROBE_TO?.toLowerCase();
  check(to && to.length <= 254 && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(to));
  const recipient = mailDigest(key, "recipient", to);
  // 批次和通道唯一确定一次任务。不同批次代表重新授权的一次实发。
  const raw = createHash("sha256").update(`ioa/probe/${batch}/${name}`).digest("hex");
  const job = [
    raw.slice(0, 8),
    raw.slice(8, 12),
    `4${raw.slice(13, 16)}`,
    `8${raw.slice(17, 20)}`,
    raw.slice(20, 32),
  ].join("-");
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 2,
    connectionTimeoutMillis: 4000,
    statement_timeout: 10000,
  });
  try {
    const client = await pool.connect();
    try {
      const db = drizzle(pool);
      const rows = async () =>
        (
          await client.query(
            `select a.route, a.recipient,a.outcome,a.receipt is not null as accepted,f.kind, a.created_at,f.event_at
         from ioa_mail_attempt a left join ioa_mail_feedback f on
           f.route=a.route and f.receipt=a.receipt and f.recipient=a.recipient where a.job_id=$1`,
            [job],
          )
        ).rows;
      if (action === "send-once") {
        const {
          rows: [lock],
        } = await client.query(`select pg_try_advisory_lock(198526, hashtext($1)) as acquired`, [
          job,
        ]);
        check(lock.acquired);
        const existing = await rows();
        if (!existing.length) {
          check(input.SMTP_FROM && input.SMTP_FROM !== to);
          const result = await sendWithFailover(
            channels(settings),
            {
              id: job,
              retryRoute: null,
              expires: new Date(Date.now() + 30000),
            },
            {
              to,
              subject: `iOA 邮件投递测试 · ${name}`,
              text: `这是一封 iOA 邮件投递测试，发信服务为 ${name}。无需回复。请在当前对话确认收到的邮件和所在文件夹。`,
            },
            mailBudget(db, job, to, key),
          );
          if (!result.attempted) {
            console.log(JSON.stringify({ provider: name, attempts: 0, state: result.state }));
            process.exitCode = 2;
            return;
          }
        }
      }
      const attempts = await rows();
      const row = attempts[0];
      check(attempts.length <= 1 && (!row || (row.recipient === recipient && row.route === name)));
      console.log(
        JSON.stringify({
          provider: name,
          attempts: attempts.length,
          outcome: row?.outcome ?? "none",
          receipt: row?.accepted ?? false,
          event: row?.kind ?? null,
          submittedAt: row?.created_at ?? null,
          eventAt: row?.event_at ?? null,
        }),
      );
      if (action === "send-once" && row?.outcome !== "sent") process.exitCode = 2;
    } finally {
      client.release(true);
    }
  } finally {
    await pool.end();
  }
}
run().catch(() => {
  // 供应商错误或数据库错误可能包含地址、凭据和完整请求。错误后先查状态，禁止盲目补发。
  console.error("Mail probe stopped. Check batch status before any further action.");
  process.exitCode = 1;
});
