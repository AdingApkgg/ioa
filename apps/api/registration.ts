import { createHmac, randomInt } from "node:crypto";
import type { RedisClient } from "bun";
import { and, eq, sql } from "drizzle-orm";
import { auth, db } from "../../packages/auth/auth";
import { defaultPolicy, disposable, quotaHit } from "../../packages/auth/launch";
import { email, field, hash, Problem } from "../../packages/auth/review";
import { required } from "../../packages/config";
import { enqueue } from "../../packages/db/mail";
import { challenges, emailAddresses, launchPolicy, outbox } from "../../packages/db/platform";
import { user } from "../../packages/db/schema";
import { policy, temporaryPause, challenge as verifyHuman } from "./launch";

// 仅显式配置 public 后开放，仍须证明邮箱控制权。
const invitations = new Set(
  (process.env.IOA_INVITE_EMAILS ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean),
);
export async function registrationFlags(cache: RedisClient) {
  const active = !(await policy()).paused && !(await temporaryPause(cache));
  const mode = process.env.IOA_REGISTRATION === "public" ? "public" : "invite";
  return {
    mode,
    paused: !active,
    open: active && mode === "public",
    invitations: active && invitations.size > 0,
  };
}
export async function registration(
  cache: RedisClient,
  body: Record<string, unknown>,
  send: boolean,
) {
  const address = email(body.email);
  if (process.env.IOA_REGISTRATION !== "public" && !invitations.has(address))
    throw new Problem("invite_required", 403);
  if ((await policy()).paused || (send && (await temporaryPause(cache))))
    throw new Problem("registration_paused", 403);
  if (disposable(address, process.env.IOA_DISPOSABLE_DOMAINS))
    throw new Problem("disposable_email", 403);
  const key = `ioa:mail:${hash(address)}`;
  const digest = (code: string) =>
    createHmac("sha256", required("IOA_MAIL_KEY")).update(`verify:${key}:${code}`).digest("hex");
  if (send) {
    await verifyHuman(body.challenge, "register");
    const code = String(randomInt(10000000, 100000000));
    if (!(await cache.send("SET", [`${key}:cooldown`, "1", "EX", "60", "NX"])))
      throw new Problem("rate_limited", 429);
    await db.transaction(async (tx) => {
      // 先串行预留公开注册预算。找回和安全通知不消耗这一额度。
      await tx.execute(sql`select pg_advisory_xact_lock(198527,1)`);
      const [setting] = await tx.select().from(launchPolicy).limit(1);
      const limits = setting ?? defaultPolicy;
      if (limits.paused) throw new Problem("registration_paused", 403);
      const { rows } = await tx.execute<{ hour: number; day: number }>(
        sql`select count(*) filter(where created_at>now()-interval '1 hour')::int as hour,count(*)::int as day from ioa_outbox where kind='verify' and created_at>now()-interval '24 hours'`,
      );
      if (!rows[0] || quotaHit(limits, rows[0].hour, rows[0].day)) {
        await cache.send("SET", ["ioa:signup:pause", "1", "EX", "900", "NX"]);
        throw new Problem("signup_budget", 429);
      }
      // 在同一事务里替换挑战、作废尚未发送的旧码。worker 认领任务时只锁队列行。
      const [previous] = await tx
        .select({ mailId: challenges.mailId, expires: challenges.expires })
        .from(challenges)
        .where(eq(challenges.address, key))
        .for("update");
      if (previous?.mailId) {
        const [job] = await tx
          .select({ state: outbox.state, due: outbox.due })
          .from(outbox)
          .where(and(eq(outbox.id, previous.mailId), eq(outbox.kind, "verify")))
          .for("update");
        // 正在交信时合并重复请求，保留用户即将收到的验证码。
        const now = new Date();
        if (job?.state === "sending" && job.due > now && previous.expires > now) return;
        if (job?.state === "pending" || job?.state === "failed")
          await tx
            .update(outbox)
            .set({ state: "expired", envelope: null })
            .where(eq(outbox.id, previous.mailId));
      }
      const mailId = await enqueue(
        tx,
        "verify",
        {
          to: address,
          subject: "iOA 注册验证码",
          text: `你的验证码为 ${code}，10 分钟内有效。请勿转发。`,
        },
        600,
      );
      const challenge = {
        address: key,
        mailId,
        digest: digest(code),
        expires: new Date(Date.now() + 600000),
      };
      await tx
        .insert(challenges)
        .values(challenge)
        .onConflictDoUpdate({ target: challenges.address, set: challenge });
    });
    return { sent: true };
  }
  const name = field(body.name, 40);
  const password = body.password;
  if (typeof password !== "string" || password.length < 12 || password.length > 128)
    throw new Problem("invalid_password");
  // 错误时消费本次挑战，避免并发重放或无限猜测。注册前先证明邮箱控制权。
  const code = field(body.code, 8);
  const [challenge] = await db.delete(challenges).where(eq(challenges.address, key)).returning();
  if (!challenge || challenge.expires <= new Date() || challenge.digest !== digest(code))
    throw new Problem("invalid_code");
  const [existing] = await db
    .select({ id: emailAddresses.userId })
    .from(emailAddresses)
    .where(eq(emailAddresses.email, address));
  if (existing) throw new Problem("already_registered", 409);
  const signup = await auth.api.signUpEmail({ body: { email: address, password, name } });
  await db.transaction(async (tx) => {
    await tx.update(user).set({ emailVerified: true }).where(eq(user.id, signup.user.id));
    if (challenge.mailId)
      await tx
        .update(outbox)
        .set({ verifiedAt: new Date() })
        .where(eq(outbox.id, challenge.mailId));
  });
  return { registered: true };
}
