import { createHmac } from "node:crypto";
import { and, eq, lt, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { mailHtml } from "../../packages/auth/launch";
import { hash } from "../../packages/auth/review";
import { mailDisabled, production, required } from "../../packages/config";
import { sendEvent, trimEvents } from "../../packages/db/hooks";
import { letter, type Mail } from "../../packages/db/mail";
import {
  audit,
  challenges,
  collaborators,
  developers,
  externalLinks,
  holds,
  launchPolicy,
  outbox,
  servicePulse,
  testers,
  transfers,
} from "../../packages/db/platform";
import { account, deviceCode, passkey, session, twoFactor, user } from "../../packages/db/schema";
import { mailBudget } from "./mail-budget";
import { orderedRoutes } from "./mail-quality";
import { channels, type SendResult, sendWithFailover } from "./mail-routes";

if (required("IOA_MAIL_KEY").length < 32) throw new Error("invalid mail key");
const pool = new Pool({
  connectionString: required("DATABASE_URL"),
  max: 2,
  connectionTimeoutMillis: 3000,
});
const db = drizzle(pool);
const routes =
  !mailDisabled &&
  (production || process.env.IOA_MAIL_MODE === "smtp" || process.env.IOA_MAIL_MODE === "http")
    ? channels(process.env)
    : [];

async function currentVerification(id: string, mail: Mail) {
  const address = `ioa:mail:${hash(mail.to)}`;
  const [challenge] = await db.select().from(challenges).where(eq(challenges.address, address));
  if (!challenge || challenge.expires <= new Date()) return false;
  if (challenge.mailId !== null) return challenge.mailId === id;
  // 迁移前的挑战没有 mail_id。按旧版验证码摘要核对，不能放行同地址的全部旧任务。
  const code = mail.text.match(/\b\d{8}\b/)?.[0];
  if (!code) return false;
  return (
    createHmac("sha256", required("IOA_MAIL_KEY"))
      .update(`verify:${address}:${code}`)
      .digest("hex") === challenge.digest
  );
}

async function deliver() {
  if (mailDisabled) return false;
  const job = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.state, "pending"), lte(outbox.due, new Date())))
      .orderBy(outbox.due)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return;
    await tx
      .update(outbox)
      .set({ state: "sending", due: new Date(Date.now() + 90000) })
      .where(eq(outbox.id, row.id));
    return row;
  });
  if (!job) return false;
  let result: SendResult = { state: "expired", attempted: false };
  if (job.expires > new Date() && job.envelope) {
    const msg = await letter(job.envelope, job.id);
    // 认领事务已提交，再读挑战，避免与重发时的行锁顺序相反。
    if (job.kind === "verify" && !(await currentVerification(job.id, msg))) {
      result = { state: "expired", attempted: false };
    } else if (routes.length) {
      if (msg.subject.includes("iOA")) {
        const [template] = await db
          .select({ footer: launchPolicy.footer })
          .from(launchPolicy)
          .limit(1);
        msg.html = mailHtml(msg, template?.footer);
      }
      const budget = mailBudget(
        db,
        job.id,
        msg.to,
        required("IOA_MAIL_KEY"),
        job.kind === "verify" && routes[0]?.transport === "http",
      );
      result = await sendWithFailover(await orderedRoutes(db, routes, msg.to), job, msg, budget);
    } else {
      const path = `/tmp/letter-${hash(msg.to)}-${job.kind}`;
      await Bun.write(path, msg.text, { mode: 0o600 });
      result = { state: "sent", attempted: true };
    }
  }
  const attempts = job.attempts + Number(result.attempted);
  const state = result.state === "pending" && attempts >= 5 ? "failed" : result.state;
  const wait = result.wait ?? Math.min(300000, 5000 * 2 ** job.attempts);
  await db
    .update(outbox)
    .set({
      state,
      attempts,
      retryRoute: result.retryRoute ?? null,
      envelope: state === "pending" || state === "failed" ? job.envelope : null,
      due: new Date(Math.min(job.expires.getTime(), Date.now() + wait)),
    })
    .where(and(eq(outbox.id, job.id), eq(outbox.state, "sending")));
  return true;
}
async function cleanup() {
  const now = new Date();
  // 发送中崩溃可能已经被对方接收。不可重新排队或切到另一家。
  await db
    .update(outbox)
    .set({ state: "uncertain", envelope: null })
    .where(and(eq(outbox.state, "sending"), lt(outbox.due, now)));
  await db.execute(sql`DELETE FROM ioa_mail_attempt WHERE created_at < now()-interval '32 days'`);
  await db.execute(sql`DELETE FROM ioa_mail_feedback WHERE created_at < now()-interval '32 days'`);
  await trimEvents(db);
  await db.delete(deviceCode).where(lt(deviceCode.expiresAt, now));
  await db.delete(transfers).where(lt(transfers.expires, now));
  await db.delete(challenges).where(lt(challenges.expires, now));
  await db
    .update(outbox)
    .set({ state: "expired", envelope: null })
    .where(and(eq(outbox.state, "failed"), lt(outbox.expires, now)));
  await db.delete(outbox).where(lt(outbox.createdAt, new Date(Date.now() - 30 * 86400000)));
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(holds)
      .where(and(eq(holds.kind, "closing"), lte(holds.eraseAt, now)))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return;
    const uid = row.userId;
    for (const table of [
      passkey,
      twoFactor,
      session,
      account,
      testers,
      collaborators,
      transfers,
      externalLinks,
      developers,
    ])
      await tx.delete(table).where(eq(table.userId, uid));
    await tx
      .update(user)
      .set({
        name: "已注销",
        email: `${crypto.randomUUID()}@deleted.invalid`,
        image: null,
        emailVerified: false,
        twoFactorEnabled: false,
      })
      .where(eq(user.id, uid));
    await tx.update(holds).set({ kind: "erased", eraseAt: null }).where(eq(holds.userId, uid));
    await tx.insert(audit).values({
      target: uid,
      action: "account.erased",
      result: "ok",
      requestId: crypto.randomUUID(),
    });
  });
  await db.execute(sql`DELETE FROM ioa_audit WHERE created_at < now()-interval '90 days'`);
}
let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
let next = 0;
let nextPulse = 0;
while (!stopping) {
  try {
    if (Date.now() > next) {
      await cleanup();
      next = Date.now() + 60000;
    }
    const worked = await deliver();
    const sent = await sendEvent(db);
    if (Date.now() >= nextPulse) {
      const seenAt = sql`now()`;
      await db
        .insert(servicePulse)
        .values({ name: "worker", seenAt })
        .onConflictDoUpdate({ target: servicePulse.name, set: { seenAt } });
      nextPulse = Date.now() + 10000;
    }
    await Bun.write("/tmp/heartbeat", String(Date.now()));
    if (!worked && !sent) await Bun.sleep(production ? 1500 : 250);
  } catch {
    console.error("worker iteration failed");
    await Bun.sleep(3000);
  }
}
await pool.end();
