import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../../packages/auth/auth";
import { quotaDefaults, reportKinds, validLimit } from "../../packages/auth/catalog";
import { field, Problem } from "../../packages/auth/review";
import { publish } from "../../packages/db/hooks";
import { record } from "../../packages/db/identity";
import { apps, events, quotas, reports, revisions } from "../../packages/db/platform";
import { oauthConsent } from "../../packages/db/schema";

type Input = Record<string, unknown>;
const stale = (): never => {
  throw new Problem("stale_request", 409);
};
export async function setQuota(uid: string, data: Input, requestId?: string) {
  const reason = field(data.reason, 150);
  const perMinute = data.perMinute;
  if (!validLimit(perMinute)) throw new Problem("invalid_quota");
  return db.transaction(async (tx) => {
    const [app] = await tx
      .select()
      .from(apps)
      .where(and(eq(apps.id, field(data.appId)), ne(apps.userId, uid)))
      .for("update");
    if (!app) throw new Problem("not_found", 404);
    const [revision] = await tx
      .select()
      .from(revisions)
      .where(
        and(
          eq(revisions.appId, app.id),
          eq(revisions.id, field(data.id)),
          eq(revisions.status, "active"),
        ),
      );
    if (!revision || app.paused || data.environment !== revision.environment) return stale();
    const { environment } = revision;
    const [prior] = await tx
      .select()
      .from(quotas)
      .where(
        and(
          eq(quotas.appId, app.id),
          eq(quotas.environment, environment),
          eq(quotas.userId, app.userId),
        ),
      );
    if (data.version !== (prior?.version ?? 0) || perMinute === (prior?.perMinute ?? null))
      return stale();
    const version = (prior?.version ?? 0) + 1;
    const values = { perMinute, userId: app.userId, version };
    await tx
      .insert(quotas)
      .values({ ...values, appId: app.id, environment })
      .onConflictDoUpdate({ target: [quotas.appId, quotas.environment], set: values });
    const action = perMinute === null ? "quota.reset" : "quota.change";
    const before = prior?.perMinute ?? quotaDefaults[environment];
    const after = perMinute ?? quotaDefaults[environment];
    const summary = `${environment} · ${before} → ${after} · ${reason}`;
    await tx.insert(events).values({ userId: uid, target: revision.id, action, reason: summary });
    await record(tx, action, uid, revision.id, "ok", requestId);
    return { version, perMinute: after };
  });
}

export async function submitReport(uid: string, data: Input, requestId?: string) {
  const category = field(data.category);
  if (!Object.hasOwn(reportKinds, category)) throw new Problem("invalid_input");
  return db.transaction(async (tx) => {
    // 从本人的授权查找版本。客户端不能指定举报对象、状态或提交者。
    const [grant] = await tx
      .select({ revisionId: revisions.id })
      .from(oauthConsent)
      .innerJoin(revisions, eq(revisions.clientId, oauthConsent.clientId))
      .innerJoin(apps, eq(apps.id, revisions.appId))
      .where(
        and(
          eq(oauthConsent.id, field(data.grantId)),
          eq(oauthConsent.userId, uid),
          ne(apps.userId, uid),
          eq(revisions.status, "active"),
        ),
      )
      .for("share", { of: oauthConsent });
    if (!grant) throw new Problem("not_found", 404);
    const [r] = await tx
      .insert(reports)
      .values({
        userId: uid,
        revisionId: grant.revisionId,
        category: category as keyof typeof reportKinds,
      })
      .onConflictDoNothing()
      .returning({ id: reports.id });
    if (!r) return stale();
    await record(tx, "report.submit", uid, r.id, "ok", requestId);
    return r;
  });
}
const summary = {
  id: reports.id,
  name: apps.name,
  revisionId: reports.revisionId,
  environment: revisions.environment,
  category: reports.category,
  status: reports.status,
  createdAt: reports.createdAt,
  updatedAt: reports.updatedAt,
};
export function myReports(uid: string, limit?: number) {
  const query = db
    .select(summary)
    .from(reports)
    .innerJoin(revisions, eq(revisions.id, reports.revisionId))
    .innerJoin(apps, eq(apps.id, revisions.appId))
    .where(eq(reports.userId, uid))
    .orderBy(desc(reports.updatedAt), desc(reports.id));
  return limit ? query.limit(limit) : query;
}
const open = () => inArray(reports.status, ["pending", "investigating"]);
export function reportQueue(uid: string) {
  return db
    .select({
      ...summary,
      appId: apps.id,
      paused: apps.paused,
      versionStatus: revisions.status,
      digest: revisions.digest,
    })
    .from(reports)
    .innerJoin(revisions, eq(reports.revisionId, revisions.id))
    .innerJoin(apps, eq(revisions.appId, apps.id))
    .where(and(open(), ne(apps.userId, uid), ne(reports.userId, uid)))
    .orderBy(asc(reports.createdAt), asc(reports.id))
    .limit(50);
}
export async function decideReport(uid: string, data: Input, requestId?: string) {
  const reason = field(data.reason, 150);
  const action = data.action;
  if (action !== "investigate" && action !== "pause" && action !== "dismiss")
    throw new Problem("invalid_input");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        appId: apps.id,
        revisionId: revisions.id,
        versionStatus: revisions.status,
        paused: apps.paused,
        status: reports.status,
        id: reports.id,
      })
      .from(reports)
      .innerJoin(revisions, eq(reports.revisionId, revisions.id))
      .innerJoin(apps, eq(revisions.appId, apps.id))
      .where(
        and(eq(reports.id, field(data.id)), ne(apps.userId, uid), ne(reports.userId, uid), open()),
      )
      .for("update");
    if (
      !row ||
      row.status !== data.expected ||
      (action === "investigate" && row.status !== "pending")
    )
      return stale();
    if (action === "pause") {
      // 转交或换版后不能用历史举报停掉新客户端。
      if (row.versionStatus !== "active" || row.paused) return stale();
      await tx
        .update(apps)
        .set({ paused: true, reason: "平台复核后暂停，请联系管理员。" })
        .where(eq(apps.id, row.appId));
      await publish(tx, row.appId, "app.paused");
      await record(tx, "pause", uid, row.appId, "ok", requestId);
    }
    const status =
      action === "investigate" ? "investigating" : action === "pause" ? "paused" : "dismissed";
    await tx.update(reports).set({ status, updatedAt: sql`now()` }).where(eq(reports.id, row.id));
    await tx
      .insert(events)
      .values({ userId: uid, target: row.id, action: `report.${action}`, reason });
    await record(tx, `report.${action}`, uid, row.id, "ok", requestId);
    return { status };
  });
}
