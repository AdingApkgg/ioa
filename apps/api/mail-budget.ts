import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { mailAttempts } from "../../packages/db/platform";
import { mailDigest, mailLock, suppress } from "./mail-feedback";
import { domainGroup } from "./mail-quality";
import type { Budget } from "./mail-routes";

// 在投递前持久化占用量。按 24 小时和 31 天保守计算，不依赖服务商结算时区。
export function mailBudget(
  db: NodePgDatabase,
  jobId: string,
  address: string,
  key: string,
  registration = false,
): Budget {
  const recipient = mailDigest(key, "recipient", address);
  const group = domainGroup(address);
  return {
    reserve(route) {
      return db.transaction(async (tx) => {
        await mailLock(tx, route.name);
        const blocked = await tx.execute(
          sql`select 1 from ioa_mail_suppression where recipient=${recipient}`,
        );
        if (blocked.rows.length) return { suppressed: true };
        // 在每条 HTTP 线路留出至少 20% 日、月额度给恢复和安全通知。
        const limit = (n: number | null) =>
          registration && n !== null ? Math.max(1, Math.floor(n * 0.8)) : n;
        const { rows } = await tx.execute<{ wait: number }>(sql`
          SELECT ceil(extract(epoch FROM (greatest(
            max(blocked_until),
            CASE WHEN count(*) FILTER (WHERE created_at > now()-interval '1 hour') >= ${route.hour ?? null}::int
              THEN min(created_at) FILTER (WHERE created_at > now()-interval '1 hour') + interval '1 hour' END,
            CASE WHEN count(*) FILTER (WHERE created_at > now()-interval '24 hours') >= ${limit(route.day)}::int
              THEN min(created_at) FILTER (WHERE created_at > now()-interval '24 hours') + interval '24 hours' END,
            CASE WHEN count(*) >= ${limit(route.month)}::int
              THEN min(created_at) + interval '31 days' END,
            now()
          ) - now())) * 1000)::bigint AS wait
          FROM ioa_mail_attempt
          WHERE route = ${route.name} AND created_at > now()-interval '31 days'`);
        const wait = Number(rows[0]?.wait);
        if (!Number.isFinite(wait)) throw new Error("mail budget unavailable");
        if (wait > 0) return { wait };
        const id = crypto.randomUUID();
        await tx.insert(mailAttempts).values({
          id,
          route: route.name,
          outcome: "reserved",
          jobId,
          recipient,
          domainGroup: group,
          transport: route.transport ?? "smtp",
        });
        return { id };
      });
    },
    async finish(id, outcome, detail) {
      await db.transaction(async (tx) => {
        const [a] = await tx
          .select({ route: mailAttempts.route })
          .from(mailAttempts)
          .where(eq(mailAttempts.id, id));
        if (!a) throw new Error("missing mail reservation");
        await mailLock(tx, a.route);
        const seconds =
          detail?.cooldown ?? (outcome === "unavailable" && a.route !== "smtp" ? 60 : 0);
        await tx
          .update(mailAttempts)
          .set({
            outcome,
            receipt: detail?.receipt ? mailDigest(key, "receipt", detail.receipt) : null,
            blockedUntil: seconds ? sql`now()+${seconds}::int * interval '1 second'` : null,
          })
          .where(eq(mailAttempts.id, id));
        if (detail?.receipt) await suppress(tx, a.route, [recipient]);
      });
    },
  };
}
