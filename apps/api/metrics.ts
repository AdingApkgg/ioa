import type { RedisClient } from "bun";
import { sql } from "drizzle-orm";
import { db, pool } from "../../packages/auth/auth";
import { socialProviders } from "../../packages/auth/social";
import { auditLoginFailure, failureCounts } from "./login-failure";
import { quality } from "./mail-quality";
import { saveTrace } from "./traces";

let traceDrops = 0;
// 只用固定标签区分绑定和登录。回调的 303 也可能来自拒绝授权，不当作登录成功。
const identityRoutes = new Map<string, string>([
  ["POST /api/v1/external/start", "linkstart"],
  ["POST /api/v1/social/start", "socialstart"],
  ["POST /api/auth/two-factor/verify-totp", "totp"],
  ["POST /api/auth/two-factor/verify-backup-code", "backupcode"],
  ...socialProviders.map(
    (provider) => [`GET /api/auth/callback/${provider}`, `${provider}callback`] as const,
  ),
]);
const stats = new Map<string, { total: number; ms: number; buckets: number[] }>();
const bounds = [10, 25, 50, 100, 200, 500, 1000, 2500, 5000, Infinity];
let dropped = 0;
export async function count(client: string, action: string, status: number) {
  if (!client || client.length > 128) return;
  try {
    await db.execute(sql`INSERT INTO ioa_usage_hourly (client_id,hour,action,status,calls)
    SELECT r.client_id,date_trunc('hour',now()),${action},${status},1 FROM ioa_revision r
    JOIN ioa_app a ON a.id=r.app_id WHERE r.client_id=${client} AND r.status='active' AND NOT a.paused
    ON CONFLICT(client_id,hour,action,status) DO UPDATE SET calls=ioa_usage_hourly.calls+1`);
  } catch {
    dropped++;
  }
}
export function observe(
  cache: RedisClient,
  fetcher: (r: Request) => Promise<Response> | Response,
  allow: (ip: string, path: string, perMinute: number) => Promise<boolean>,
) {
  return async (r: Request) => {
    const start = performance.now();
    const requestId = crypto.randomUUID();
    r.headers.set("X-Request-Id", requestId);
    const url = new URL(r.url);
    const path = url.pathname;
    const action =
      path === "/api/auth/oauth2/token"
        ? "token"
        : path === "/api/auth/oauth2/authorize"
          ? "authorize"
          : path === "/open/v1/me"
            ? "account"
            : path === "/api/auth/get-session"
              ? "session"
              : path === "/api/auth/sign-in/email"
                ? "login"
                : path === "/api/auth/oauth2/consent"
                  ? "consent"
                  : (identityRoutes.get(`${r.method} ${path}`) ?? "other");
    const payload =
      action === "token" && r.method === "POST"
        ? await r
            .clone()
            .text()
            .catch(() => "")
        : "";
    const res = await fetcher(r);
    res.headers.set("X-Request-Id", requestId);
    if (!res.ok) await auditLoginFailure(db, allow, r, res, requestId);
    const body = new URLSearchParams(payload);
    const label =
      action === "token" && body.get("grant_type") === "refresh_token" ? "refresh" : action;
    if (action === "token" || action === "authorize")
      await count(
        (action === "token" ? body : url.searchParams).get("client_id") ?? "",
        label,
        res.status,
      );
    const key = `action="${label}",status="${res.status}"`;
    const stat = stats.get(key) ?? { total: 0, ms: 0, buckets: bounds.map(() => 0) };
    const duration = performance.now() - start;
    try {
      await saveTrace(cache, r, res, requestId, duration);
    } catch {
      traceDrops++;
    }
    stat.total++;
    stat.ms += duration;
    bounds.forEach((v, i) => {
      if (duration <= v) stat.buckets[i] = (stat.buckets[i] ?? 0) + 1;
    });
    stats.set(key, stat);
    return res;
  };
}
export async function metrics(cache: RedisClient) {
  const lines = [
    `ioa_login_audit_dropped_total ${failureCounts.dropped}`,
    `ioa_login_audit_suppressed_total ${failureCounts.suppressed}`,
    `ioa_trace_dropped_total ${traceDrops}`,
    `ioa_pool_active ${pool.totalCount - pool.idleCount}`,
    `ioa_pool_waiting ${pool.waitingCount}`,
    `ioa_usage_dropped_total ${dropped}`,
  ];
  for (const [key, s] of stats) {
    lines.push(
      `ioa_request_ms_count{${key}} ${s.total}`,
      `ioa_request_ms_sum{${key}} ${s.ms.toFixed(2)}`,
    );
    bounds.forEach(
      (v, i) =>
        void lines.push(
          `ioa_request_ms_bucket{${key},le="${v === Infinity ? "+Inf" : v}"} ${s.buckets[i]}`,
        ),
    );
  }
  const counts = await pool.query("select state,count(*) as n from ioa_outbox group by state");
  for (const row of counts.rows) lines.push(`ioa_outbox{state="${row.state}"} ${row.n}`);
  const mail = await pool.query(`select route, outcome, count(*) as n from ioa_mail_attempt
    where created_at > now() - interval '24 hours' group by route,outcome`);
  for (const row of mail.rows)
    lines.push(`ioa_mail_attempts_24h{provider="${row.route}",outcome="${row.outcome}"} ${row.n}`);
  // 仅带地址的投诉不应摊到该地址的每封邮件上。
  const addressEvents = await pool.query(`select route,kind,count(*) as n from ioa_mail_feedback
    where receipt='' and created_at > now() - interval '24 hours' group by route,kind`);
  for (const row of addressEvents.rows)
    lines.push(
      `ioa_mail_address_feedback_24h{provider="${row.route}",result="${row.kind}"} ${row.n}`,
    );
  for (const row of await quality(db)) {
    const labels = `provider="${row.provider}",mailbox="${row.group}",transport="${row.transport}"`;
    for (const key of [
      "accepted",
      "delivered",
      "fast",
      "signups",
      "verified",
      "verifiedFast",
      "bounced",
      "complaints",
      "deferred",
      "suppressed",
      "failed",
      "uncertain",
      "unavailable",
    ] as const) {
      lines.push(`ioa_mail_quality_24h{${labels},result="${key}"} ${row[key]}`);
    }
    if (row.score !== null) lines.push(`ioa_mail_quality_score{${labels}} ${row.score}`);
    if (row.p95Seconds !== null)
      lines.push(`ioa_mail_delivery_p95_seconds{${labels}} ${row.p95Seconds}`);
  }
  const hooks = await pool.query("select state,count(*) as n from ioa_delivery group by state");
  for (const row of hooks.rows) lines.push(`ioa_webhook{state="${row.state}"} ${row.n}`);
  const info = String(await cache.send("INFO", ["memory"]));
  lines.push(`ioa_valkey_bytes ${info.match(/used_memory:(\d+)/)?.[1] ?? 0}`);
  return `${lines.join("\n")}\n`;
}
