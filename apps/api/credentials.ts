import { randomInt, timingSafeEqual } from "node:crypto";
import type { RedisClient } from "bun";
import { and, eq, gt, inArray } from "drizzle-orm";
import { auth, db } from "../../packages/auth/auth";
import { changeKey, mailBinding, mailProof } from "../../packages/auth/email-change";
import { email, field, hash, Problem } from "../../packages/auth/review";
import { required } from "../../packages/config";
import { record, revokeIdentity } from "../../packages/db/identity";
import { enqueue, notify } from "../../packages/db/mail";
import { challenges, holds } from "../../packages/db/platform";
import { account, session, user } from "../../packages/db/schema";

type Current = typeof auth.$Infer.Session;
type Input = Record<string, unknown>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const fresh = 600_000;
const code = () => String(randomInt(10_000_000, 100_000_000));

async function verifyCurrent(s: Current, data: Input, changePassword: boolean) {
  if (Date.now() - s.session.createdAt.getTime() > fresh) throw new Problem("reauth_required", 403);
  const { password, newPassword } = data;
  if (typeof password !== "string" || !password || password.length > 128)
    throw new Problem("invalid_password");
  const [row] = await db
    .select({ id: account.id, stored: account.password })
    .from(account)
    .where(and(eq(account.userId, s.user.id), eq(account.providerId, "credential")));
  const { password: provider } = await auth.$context;
  if (!row?.stored || !(await provider.verify({ hash: row.stored, password })))
    throw new Problem("wrong_password", 403);
  if (!changePassword) return { ...row, replacement: null };
  if (typeof newPassword !== "string" || newPassword.length < 12 || newPassword.length > 128)
    throw new Problem("invalid_password");
  if (newPassword.normalize("NFKC") === password.normalize("NFKC"))
    throw new Problem("same_password");
  return { ...row, replacement: await provider.hash(newPassword) };
}

// 耗时的口令计算放在事务外。拿到用户锁后，重新检查凭据版本与发起操作的会话。
async function lockCurrent(tx: Tx, s: Current) {
  const uid = s.user.id;
  const [owner] = await tx.select().from(user).where(eq(user.id, uid)).for("update");
  const [active] = await tx
    .select({ id: session.id })
    .from(session)
    .where(
      and(eq(session.userId, uid), eq(session.id, s.session.id), gt(session.expiresAt, new Date())),
    )
    .for("update");
  const [blocked] = await tx.select({ id: holds.userId }).from(holds).where(eq(holds.userId, uid));
  if (
    !owner?.emailVerified ||
    owner.email !== s.user.email ||
    !!owner.twoFactorEnabled !== !!s.user.twoFactorEnabled ||
    !active ||
    blocked
  )
    throw new Problem("reauth_required", 403);
}

// 同时取得两项发送额度，避免目标限流时误扣发起人的额度。等待 Valkey 时不占用数据库锁。
async function reserveMail(cache: RedisClient, uid: string, to: string) {
  const script = `
    if redis.call('EXISTS', KEYS[1], KEYS[2]) > 0 then return 0 end
    for _, key in ipairs(KEYS) do redis.call('SET', key, '1', 'EX', 60) end
    return 1`;
  const result = await Promise.race([
    cache.send("EVAL", [
      script,
      "2",
      `${changeKey(uid)}:cooldown`,
      `ioa:change:to:${hash(to)}:cooldown`,
    ]),
    Bun.sleep(1500).then(() => undefined),
  ]);
  if (result === undefined || result === null) throw new Error("mail rate service unavailable");
  if (Number(result) !== 1) throw new Problem("rate_limited", 429);
}

async function start(tx: Tx, s: Current, to: string, requestId?: string) {
  const uid = s.user.id;
  const address = changeKey(uid);
  const id = crypto.randomUUID();
  const oldCode = code();
  let newCode = code();
  while (newCode === oldCode) newCode = code();
  const binding = mailBinding(uid, s.session.id, id, s.user.email, to);
  const digest = `${binding}.${mailProof(required("IOA_MAIL_KEY"), binding, oldCode, newCode)}`;
  const row = { address, digest, expires: new Date(Date.now() + fresh) };
  await tx
    .insert(challenges)
    .values(row)
    .onConflictDoUpdate({ target: challenges.address, set: row });
  for (const [kind, recipient, title, otp] of [
    ["email-old", s.user.email, "原邮箱", oldCode],
    ["email-new", to, "新邮箱", newCode],
  ] as const) {
    await enqueue(
      tx,
      kind,
      {
        to: recipient,
        subject: `iOA 换绑验证 · ${title}`,
        text: `你正在更改 iOA 登录邮箱。${title}验证码为 ${otp}，10 分钟内有效。请勿转发，若非本人操作请忽略。`,
      },
      600,
    );
  }
  await record(tx, "email.start", uid, undefined, "ok", requestId);
  return { id };
}

async function confirm(tx: Tx, s: Current, to: string, data: Input, requestId?: string) {
  const uid = s.user.id;
  const address = changeKey(uid);
  const binding = mailBinding(uid, s.session.id, field(data.id), s.user.email, to);
  const [row] = await tx
    .select()
    .from(challenges)
    .where(eq(challenges.address, address))
    .for("update");
  if (!row?.digest.startsWith(`${binding}.`)) return null;
  // 其他会话和已替换的请求不能消费当前挑战。同一请求只允许一次校验，包括输错验证码。
  await tx.delete(challenges).where(eq(challenges.address, address));
  const { oldCode, newCode } = data;
  const expected = Buffer.from(row.digest.slice(binding.length + 1), "hex");
  if (
    row.expires <= new Date() ||
    typeof oldCode !== "string" ||
    typeof newCode !== "string" ||
    !/^\d{8}$/.test(oldCode) ||
    !/^\d{8}$/.test(newCode) ||
    expected.length !== 32 ||
    !timingSafeEqual(
      expected,
      Buffer.from(mailProof(required("IOA_MAIL_KEY"), binding, oldCode, newCode), "hex"),
    )
  ) {
    await record(tx, "email.confirm", uid, undefined, "denied", requestId);
    return null;
  }
  // 证明两个邮箱的控制权后再报告地址占用，唯一约束负责处理并发注册。
  const [taken] = await tx.select({ id: user.id }).from(user).where(eq(user.email, to));
  if (taken) return { conflict: true };
  await tx.update(user).set({ email: to, emailVerified: true }).where(eq(user.id, uid));
  await tx.delete(challenges).where(
    inArray(
      challenges.address,
      [s.user.email, to].map((a) => `ioa:mail:${hash(a)}`),
    ),
  );
  await revokeIdentity(tx, uid);
  await record(tx, "email.change", uid, undefined, "ok", requestId);
  await notify(tx, s.user.email, "登录邮箱已更改，原邮箱已解绑。所有会话和应用授权已撤销。");
  await notify(tx, to, "已将此邮箱设为新的登录邮箱。请使用新邮箱重新登录。");
  return { ok: true };
}

export async function changeCredentials(
  cache: RedisClient,
  s: Current,
  action: string,
  data: Input,
  requestId?: string,
) {
  const uid = s.user.id;
  const to = action === "password" ? null : email(data.email);
  if (to === s.user.email) throw new Problem("same_email");
  const credential =
    action === "email-confirm" ? null : await verifyCurrent(s, data, action === "password");
  if (to && credential) await reserveMail(cache, uid, to);
  const result = await db
    .transaction(async (tx) => {
      await lockCurrent(tx, s);
      if (!credential && to) return confirm(tx, s, to, data, requestId);
      if (!credential?.stored) throw new Problem("invalid_input");
      const [current] = await tx
        .select({ stored: account.password })
        .from(account)
        .where(
          and(
            eq(account.id, credential.id),
            eq(account.userId, uid),
            eq(account.providerId, "credential"),
          ),
        )
        .for("update");
      if (current?.stored !== credential.stored) throw new Problem("reauth_required", 403);
      if (to) return start(tx, s, to, requestId);
      if (!credential.replacement) throw new Problem("invalid_password");
      await tx
        .update(account)
        .set({ password: credential.replacement })
        .where(eq(account.id, credential.id));
      await revokeIdentity(tx, uid);
      await record(tx, "password.change", uid, undefined, "ok", requestId);
      await notify(tx, s.user.email, "已修改密码，所有会话和应用授权已撤销。");
      return { ok: true };
    })
    .catch((error: unknown) => {
      if (
        action === "email-confirm" &&
        error instanceof Error &&
        (error.cause as { code?: string } | undefined)?.code === "23505"
      )
        throw new Problem("email_unavailable", 409);
      throw error;
    });
  if (!result) throw new Problem("invalid_code");
  if ("conflict" in result) throw new Problem("email_unavailable", 409);
  return result;
}
