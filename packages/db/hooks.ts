import { createHmac } from "node:crypto";
import { and, eq, lt, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { production, required } from "../config";
import { deliveries, subscriptions } from "./platform";

type Database = NodePgDatabase;
export function allowedEndpoint(value: string, site?: string) {
  if (!production) return process.env.IOA_P3_PEER === "1" && value === "http://peer:3100/events";
  const trusted = process.env.IOA_WEBHOOK_ENDPOINTS?.split(",").map((s) => s.trim()) ?? [];
  if (!trusted.includes(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.href === value &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash &&
    (!site || url.origin === new URL(site).origin)
  );
}
export function signingKey(id: string) {
  const key = required("IOA_WEBHOOK_KEY");
  if (key.length < 32) throw new Error("invalid webhook key");
  return createHmac("sha256", key).update(`ioa-hook:${id}`).digest("base64url");
}
export async function publish(
  tx: Pick<Database, "select" | "insert">,
  appId: string,
  event: string,
) {
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.appId, appId));
  if (sub) await tx.insert(deliveries).values({ subscription: sub.id, event });
}
export async function sendEvent(db: Database) {
  const job = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ msg: deliveries, sub: subscriptions })
      .from(deliveries)
      .innerJoin(subscriptions, eq(subscriptions.id, deliveries.subscription))
      .where(and(eq(deliveries.state, "pending"), lte(deliveries.due, new Date())))
      .orderBy(deliveries.due)
      .limit(1)
      .for("update", { of: deliveries, skipLocked: true });
    if (!row) return;
    await tx
      .update(deliveries)
      .set({ attempts: row.msg.attempts + 1, due: new Date(Date.now() + 60000) })
      .where(eq(deliveries.id, row.msg.id));
    return row;
  });
  if (!job) return false;
  const { msg, sub } = job;
  let status = 0;
  try {
    if (!allowedEndpoint(sub.endpoint)) throw new Error("destination disabled");
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      id: msg.id,
      type: msg.event,
      app_id: sub.appId,
      created_at: msg.createdAt.toISOString(),
    });
    const signature = createHmac("sha256", signingKey(sub.id))
      .update(`${timestamp}.${body}`)
      .digest("hex");
    const res = await fetch(sub.endpoint, {
      method: "POST",
      body,
      headers: {
        "Content-Type": "application/json",
        "X-IOA-Timestamp": timestamp,
        "X-IOA-Signature": `v1=${signature}`,
        "Idempotency-Key": msg.id,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
    });
    status = res.status;
    await res.body?.cancel();
  } catch {
    status = 0;
  }
  const ok = status >= 200 && status < 300;
  await db
    .update(deliveries)
    .set({
      status,
      state: ok ? "sent" : msg.attempts >= 4 ? "failed" : "pending",
      due: new Date(Date.now() + 5000 * 2 ** msg.attempts),
    })
    .where(and(eq(deliveries.id, msg.id), eq(deliveries.attempts, msg.attempts + 1)));
  return true;
}
export async function trimEvents(db: Database) {
  await db.delete(deliveries).where(lt(deliveries.createdAt, sql`now()-interval '30 days'`));
}
