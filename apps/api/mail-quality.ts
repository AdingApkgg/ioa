import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Channel } from "./mail-routes";

export function domainGroup(address: string) {
  const domain = address.toLowerCase().split("@").pop();
  if (domain === "qq.com" || domain === "foxmail.com") return "qq";
  if (domain === "163.com") return "163";
  if (domain === "gmail.com" || domain === "googlemail.com") return "gmail";
  if (["outlook.com", "hotmail.com", "live.com", "msn.com"].includes(domain ?? ""))
    return "outlook";
  return "other";
}
type Sample = {
  provider: string;
  group: string;
  transport: string;
  attempts: number;
  accepted: number;
  delivered: number;
  fast: number;
  bounced: number;
  complaints: number;
  failed: number;
  deferred: number;
  suppressed: number;
  uncertain: number;
  unavailable: number;
  verified: number;
  verifiedFast: number;
  signups: number;
  mature: number;
  coolingSeconds: number;
  p95Seconds: number | null;
  matureFast: number;
  bad: number;
};
// 不用主观评论伪造观测数据。近一分钟未回调不扣分；P95 只统计已确认接收的邮件。
export function score(
  s: Pick<
    Sample,
    "mature" | "matureFast" | "transport" | "bad" | "attempts" | "accepted" | "p95Seconds"
  >,
) {
  if (s.transport !== "http" || s.mature < 5) return null;
  const speed = s.p95Seconds === null ? 0 : Math.max(0, 1 - s.p95Seconds / 60);
  return Math.round(
    (100 *
      ((35 * s.matureFast) / s.mature +
        20 * speed +
        15 * (1 - s.bad / s.mature) +
        (15 * s.accepted) / s.attempts)) /
      85,
  );
}
export async function quality(db: NodePgDatabase, group?: string) {
  const { rows } = await db.execute<Sample>(sql`with samples as (
    select a.route, a.domain_group, a.transport, a.outcome, a.created_at, f.kind,
      (a.outcome='sent' and a.created_at<=now()-interval '60 seconds') as mature,
      (a.outcome='sent' and o.kind='verify') as signup,o.verified_at,o.created_at as queued,
      case when f.kind='delivered' then greatest(0,extract(epoch from f.event_at-coalesce(o.created_at,a.created_at))) end as delay
    from ioa_mail_attempt a left join ioa_outbox o on o.id=a.job_id
    left join ioa_mail_feedback f on f.route=a.route and f.receipt=a.receipt and f.recipient=a.recipient
    where a.created_at>now()-interval '24 hours' and a.domain_group is not null
    ${group ? sql`and a.domain_group=${group} and a.transport='http'` : sql``}
  )
  select route as provider,domain_group as "group",transport,count(*)::int attempts,
    count(*) filter(where outcome='sent')::int accepted,
    count(*) filter(where kind='delivered')::int delivered,
    count(*) filter(where delay<=60)::int fast,
    count(*) filter(where mature)::int mature,
    count(*) filter(where mature and delay<=60)::int "matureFast",
    count(*) filter(where mature and kind in ('bounce','complaint','failed','suppressed'))::int bad,
    count(*) filter(where kind='bounce')::int bounced,
    count(*) filter(where kind='complaint')::int complaints,
    count(*) filter(where outcome in ('rejected','retry') or kind='failed')::int failed,
    count(*) filter(where kind='deferred')::int deferred,
    count(*) filter(where kind='suppressed')::int suppressed,
    count(*) filter(where outcome='uncertain')::int uncertain,
    count(*) filter(where outcome='unavailable')::int unavailable,
    count(*) filter(where signup)::int signups,
    count(*) filter(where signup and verified_at is not null)::int verified,
    count(*) filter(where signup and verified_at<=queued+interval '60 seconds')::int "verifiedFast",
    ceil(percentile_cont(0.95) within group(order by delay))::int "p95Seconds",
    (select greatest(0,ceil(extract(epoch from max(b.blocked_until)-now())))::int from ioa_mail_attempt b
      where b.route=samples.route and b.blocked_until>now()) as "coolingSeconds"
  from samples group by route,domain_group,transport order by domain_group,route,transport`);
  return rows.map((row) => ({ ...row, score: score(row) }));
}
type Estimate = {
  provider: string;
  score: number | null;
  day: number;
  month: number;
  hour: number;
};
export function rank(routes: Channel[], samples: Estimate[]) {
  return routes
    .map((channel, index) => {
      const stat = samples.find((s) => s.provider === channel.name);
      const left = Math.min(
        1,
        ...(["hour", "day", "month"] as const).map((k) =>
          channel[k] ? Math.max(0, 1 - (stat?.[k] ?? 0) / channel[k]) : 1,
        ),
      );
      // 未积累足够样本的通道使用相同基线。配置顺序是人工偏好，配额检查仍以事务预留为准。
      const value = (stat?.score ?? 80) * 0.85 + 10 * (1 - index / routes.length) + 5 * left;
      return { channel, value };
    })
    .sort((a, b) => b.value - a.value)
    .map((r) => r.channel);
}
export async function orderedRoutes(db: NodePgDatabase, routes: Channel[], to: string) {
  if (routes.length < 2 || routes[0]?.transport !== "http") return routes;
  const stats = await quality(db, domainGroup(to));
  const { rows } = await db.execute<{
    provider: string;
    day: number;
    month: number;
    hour: number;
  }>(sql`
    select route as provider,count(*) filter(where created_at>now()-interval '1 hour')::int as hour,
      count(*) filter(where created_at>now()-interval '24 hours')::int as day,count(*)::int as month
    from ioa_mail_attempt where created_at>now()-interval '31 days' group by route`);
  return rank(
    routes,
    rows.map((r) => ({ ...r, score: stats.find((s) => s.provider === r.provider)?.score ?? null })),
  );
}

import { presets } from "./mail-routes";
// 本地额度不包含其他应用，按实际发送尝试计费。仅统计同一任务确实切换过的服务商。
export async function budgets(db: NodePgDatabase) {
  const { rows } = await db.execute<{
    route: string;
    day: number;
    month: number;
    switched: number;
    cooling: number;
  }>(sql`
 with attempts as (
 select *,lag(route) over(partition by job_id order by created_at,id) as prev from ioa_mail_attempt where created_at>now()-interval '31 days'
 )
 select route,count(*) filter(where created_at>now()-interval '24 hours')::int as day,count(*)::int as month,
 count(*) filter(where job_id is not null and prev is not null and prev<>route and created_at>now()-interval '24 hours')::int as switched,
 greatest(0,ceil(extract(epoch from max(blocked_until)-now())))::int as cooling
 from attempts group by route`);
  return (process.env.IOA_HTTP_PROVIDERS || "")
    .split(",")
    .map((v) => v.trim())
    .filter((k) => Object.hasOwn(presets, k))
    .map((name) => {
      const { day, month } = presets[name as keyof typeof presets];
      const a = rows.find((row) => row.route === name);
      return {
        name,
        day: day === null ? null : Math.max(0, day - (a?.day ?? 0)),
        month: month === null ? null : Math.max(0, month - (a?.month ?? 0)),
        switched: a?.switched ?? 0,
        cooling: a?.cooling ?? 0,
      };
    });
}
