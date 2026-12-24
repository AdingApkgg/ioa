import { and, desc, eq, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db } from "../../packages/auth/auth";
import { Problem } from "../../packages/auth/review";
import { interval, series } from "../../packages/auth/usage";
import { apps, quotas, revisions, usage } from "../../packages/db/platform";

// 负责人、当前版本和调用量必须在同一条 SQL 中读取，避免转交或换版期间混用两次快照。
function owned(uid: string) {
  return and(
    eq(apps.userId, uid),
    eq(apps.paused, false),
    isNull(apps.archivedAt),
    eq(revisions.status, "active"),
    isNotNull(revisions.clientId),
  );
}
function hours(start: number, now: number) {
  return and(
    eq(usage.clientId, revisions.clientId),
    gte(usage.hour, new Date(start)),
    lte(usage.hour, new Date(now)),
  );
}

// 保留 P8 已打开页面的返回格式。新版概览和趋势独立汇总，不使用这 500 组作为样本。
export async function statistics(uid: string) {
  const now = Date.now();
  return db
    .select({
      name: apps.name,
      environment: revisions.environment,
      hour: usage.hour,
      action: usage.action,
      status: usage.status,
      calls: usage.calls,
    })
    .from(revisions)
    .innerJoin(apps, eq(apps.id, revisions.appId))
    .innerJoin(usage, hours(now - 7 * 86400000, now))
    .where(owned(uid))
    .orderBy(desc(usage.hour))
    .limit(500);
}

export async function usageSummary(uid: string) {
  const now = Date.now();
  const { start } = interval("7d", now);
  return db
    .select({
      name: apps.name,
      environment: revisions.environment,
      icon: revisions.icon,
      clientId: sql<string>`${revisions.clientId}`,
      calls: sql<number>`coalesce(sum(${usage.calls}),0)`.mapWith(Number),
      errors:
        sql<number>`coalesce(sum(${usage.calls}) filter (where ${usage.status} >= 400 and ${usage.status} <> 429),0)`.mapWith(
          Number,
        ),
      limited:
        sql<number>`coalesce(sum(${usage.calls}) filter (where ${usage.status} = 429),0)`.mapWith(
          Number,
        ),
      quota: quotas.perMinute,
    })
    .from(revisions)
    .innerJoin(apps, eq(apps.id, revisions.appId))
    .leftJoin(
      quotas,
      and(
        eq(quotas.appId, apps.id),
        eq(quotas.environment, revisions.environment),
        eq(quotas.userId, apps.userId),
      ),
    )
    .leftJoin(usage, hours(start, now))
    .where(owned(uid))
    .groupBy(apps.id, revisions.id, quotas.perMinute)
    .orderBy(desc(sql`coalesce(sum(${usage.calls}),0)`), apps.name, revisions.clientId);
}

export async function usageTrend(uid: string, query: URLSearchParams) {
  const clientId = query.get("client_id");
  const window = query.get("window") ?? "7d";
  if (
    !clientId ||
    clientId.length > 128 ||
    query.getAll("client_id").length !== 1 ||
    query.getAll("window").length > 1 ||
    (window !== "24h" && window !== "7d") ||
    [...query.keys()].some((k) => k !== "window" && k !== "client_id")
  )
    throw new Problem("invalid_input");
  const now = Date.now();
  const { start } = interval(window, now);
  const rows = await db
    .select({ count: usage })
    .from(revisions)
    .innerJoin(apps, eq(apps.id, revisions.appId))
    .leftJoin(usage, hours(start, now))
    .where(and(owned(uid), eq(revisions.clientId, clientId)))
    .orderBy(usage.hour, usage.action, usage.status);
  if (!rows.length) throw new Problem("not_found", 404);
  const points = series(
    window,
    now,
    rows.flatMap((r) => (r.count ? [r.count] : [])),
  );
  return { window, now, points } as const;
}
