import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { MailEvent } from "./providers/types";

type Executor = Pick<NodePgDatabase, "execute">;
export function mailDigest(key: string, kind: "recipient" | "receipt", value: string) {
  return createHmac("sha256", key)
    .update(`ioa:mail:${kind}:`)
    .update(kind === "recipient" ? value.trim().toLowerCase() : value)
    .digest("hex");
}
export function mailLock(tx: Executor, provider: string) {
  return tx.execute(sql`SELECT pg_advisory_xact_lock(198525, hashtext(${provider}))`);
}
// 回调可能先于发送响应到达，两个写入路径在同一通道锁下都做一次关联。
// 仅明确的硬退信和投诉进入全局停发名单，地址级事件只匹配该通道实际交过的信。
export async function suppress(tx: Executor, provider: string, recipients: string[]) {
  await tx.execute(sql`insert into ioa_mail_suppression(recipient,reason)
    select f.recipient,case when bool_or(f.kind='complaint') then 'complaint' else 'bounce' end
    from ioa_mail_feedback f
    where f.route=${provider} and f.recipient in (${sql.join(
      recipients.map((x) => sql`${x}`),
      sql`,`,
    )})
      and f.kind in ('complaint','bounce') and exists(
        select 1 from ioa_mail_attempt a where a.route=f.route and a.recipient=f.recipient and a.transport='http'
        and a.outcome='sent' and (a.receipt=f.receipt or f.receipt='') and a.created_at <= f.event_at+interval '5 minutes')
    group by f.recipient order by f.recipient on conflict(recipient) do nothing`);
}

export function prepareEvents(
  key: string,
  provider: string,
  events: MailEvent[],
  now = Date.now(),
) {
  if (events.length > 1000) throw new Error("batch too large");
  return events.map((event) => {
    if (
      !Number.isFinite(event.at) ||
      event.at > now + 300000 ||
      event.at < now - 32 * 86400000 ||
      !event.recipient.includes("@") ||
      event.recipient.length > 320 ||
      (event.messageId === null
        ? !(provider === "ahasend" && ["complaint", "suppressed"].includes(event.kind))
        : !event.messageId || event.messageId.length > 512)
    )
      throw new Error("invalid mail event");
    return {
      receipt: event.messageId === null ? "" : mailDigest(key, "receipt", event.messageId),
      recipient: mailDigest(key, "recipient", event.recipient),
      kind: event.kind,
      at: new Date(event.at).toISOString(),
    };
  });
}
export async function receiveEvents(
  db: NodePgDatabase,
  provider: string,
  events: ReturnType<typeof prepareEvents>,
) {
  if (!events.length) return;
  const recipients = [...new Set(events.map((e) => e.recipient))];
  await db.transaction(async (tx) => {
    await mailLock(tx, provider);
    // 同一封信只记录最高优先级的状态。相同事件取最早时间，乱序延迟通知不能覆盖送达或投诉。
    await tx.execute(sql`with batch as (
      select distinct on (recipient, receipt) recipient,receipt,kind,at
        from jsonb_to_recordset(${JSON.stringify(events)}::jsonb) as v(recipient text,receipt text,kind text,at timestamptz)
        order by recipient,receipt,array_position(array['deferred','failed','suppressed','delivered','bounce','complaint'],kind) desc,at
    )
    insert into ioa_mail_feedback as f(route,recipient,receipt,kind,event_at)
    select ${provider},b.recipient,b.receipt,b.kind,b.at from batch b where exists (
      select 1 from ioa_mail_attempt a where a.route=${provider} and a.recipient=b.recipient and a.transport='http'
      and a.created_at <= b.at+interval '5 minutes' and
      ((a.outcome='sent' and (a.receipt=b.receipt or b.receipt='')) or
       (a.outcome='reserved' and a.created_at>now()-interval '90 seconds')))
    on conflict(route,receipt,recipient) do update set kind=excluded.kind,event_at=excluded.event_at
    where (f.kind=excluded.kind and excluded.event_at<f.event_at) or
      array_position(array['deferred','failed','suppressed','delivered','bounce','complaint'],excluded.kind)>
      array_position(array['deferred','failed','suppressed','delivered','bounce','complaint'],f.kind)`);
    await suppress(tx, provider, recipients);
  });
}
