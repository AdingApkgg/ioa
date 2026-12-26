import { randomInt, timingSafeEqual } from "node:crypto";
import type { RedisClient } from "bun";
import { and, eq, gt, inArray, like } from "drizzle-orm";
import { auth, db } from "../../packages/auth/auth";
import { changeKey, mailBinding, mailProof } from "../../packages/auth/email-change";
import { email, field, hash, Problem } from "../../packages/auth/review";
import { required } from "../../packages/config";
import { record, revokeIdentity } from "../../packages/db/identity";
import { enqueue, notify, notifyAddress } from "../../packages/db/mail";
import { challenges, emailAddresses, holds } from "../../packages/db/platform";
import { account, session, user, verification } from "../../packages/db/schema";

type Current = typeof auth.$Infer.Session;
type Input = Record<string, unknown>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Purpose = "email" | "alias";
const fresh = 600_000;
const code = () => String(randomInt(10_000_000, 100_000_000));
const secondary = (uid: string) =>
  and(eq(emailAddresses.userId, uid), eq(emailAddresses.primary, false));

// 共用请求槽和撤销逻辑，保留已有换绑请求的格式。用途参与校验，不能通过切换接口换绑。
function bindingFor(s: Current, id: string, to: string, purpose: Purpose) {
  const binding = mailBinding(s.user.id, s.session.id, id, s.user.email, to);
  return purpose === "alias" ? hash(`ioa:alias:${binding}`) : binding;
}

async function aliasLimitReached(source: Pick<Tx, "$count">, uid: string) {
  return (await source.$count(emailAddresses, secondary(uid))) >= 5;
}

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

async function start(tx: Tx, s: Current, to: string, purpose: Purpose, requestId?: string) {
  const uid = s.user.id;
  const address = changeKey(uid);
  const id = crypto.randomUUID();
  const oldCode = code();
  let newCode = code();
  while (newCode === oldCode) newCode = code();
  const binding = bindingFor(s, id, to, purpose);
  const digest = `${binding}.${mailProof(required("IOA_MAIL_KEY"), binding, oldCode, newCode)}`;
  const row = { address, digest, expires: new Date(Date.now() + fresh) };
  await tx
    .insert(challenges)
    .values(row)
    .onConflictDoUpdate({ target: challenges.address, set: row });
  const alias = purpose === "alias";
  const subject = alias ? "添加备用邮箱" : "换绑验证";
  const intro = alias ? "你正在添加 iOA 备用邮箱，主邮箱保持不变。" : "你正在更改 iOA 登录邮箱。";
  for (const [kind, recipient, title, otp] of [
    ["email-old", s.user.email, alias ? "主邮箱" : "原邮箱", oldCode],
    ["email-new", to, alias ? "备用邮箱" : "新邮箱", newCode],
  ] as const) {
    await enqueue(
      tx,
      kind,
      {
        to: recipient,
        subject: `iOA ${subject} · ${title}`,
        text: `${intro}${title}验证码为 ${otp}，10 分钟内有效。请勿转发，若非本人操作请忽略。`,
      },
      600,
    );
  }
  await record(tx, `${purpose}.start`, uid, undefined, "ok", requestId);
  return { id };
}

async function confirm(
  tx: Tx,
  s: Current,
  to: string,
  purpose: Purpose,
  data: Input,
  requestId?: string,
) {
  const uid = s.user.id;
  const address = changeKey(uid);
  const binding = bindingFor(s, field(data.id), to, purpose);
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
    await record(tx, `${purpose}.confirm`, uid, undefined, "denied", requestId);
    return null;
  }
  // 已持有用户锁。双码校验通过后才检查占用，添加和换绑都不允许覆盖已有地址。
  if (purpose === "alias" && (await aliasLimitReached(tx, uid)))
    return new Problem("alias_limit", 409);
  const [taken] = await tx
    .select({ email: emailAddresses.email })
    .from(emailAddresses)
    .where(eq(emailAddresses.email, to));
  if (taken) return new Problem("email_unavailable", 409);
  // 保存点让并发注册导致的唯一冲突只回滚写入，外层仍提交本次验证码的消费。
  try {
    await tx.transaction(async (write) => {
      if (purpose === "alias")
        await write.insert(emailAddresses).values({ email: to, userId: uid, primary: false });
      else await write.update(user).set({ email: to, emailVerified: true }).where(eq(user.id, uid));
    });
  } catch (error) {
    if (error instanceof Error && (error.cause as { code?: string } | undefined)?.code === "23505")
      return new Problem("email_unavailable", 409);
    throw error;
  }
  if (purpose === "alias") {
    await tx.delete(challenges).where(eq(challenges.address, `ioa:mail:${hash(to)}`));
    await record(tx, "alias.add", uid, undefined, "ok", requestId);
    await notify(tx, uid, "已添加备用邮箱，主邮箱保持不变。");
    return { ok: true };
  }
  await tx.delete(challenges).where(
    inArray(
      challenges.address,
      [s.user.email, to].map((a) => `ioa:mail:${hash(a)}`),
    ),
  );
  await revokeIdentity(tx, uid);
  await record(tx, "email.change", uid, undefined, "ok", requestId);
  await notifyAddress(tx, s.user.email, "登录邮箱已更改，原邮箱已解绑。所有会话和应用授权已撤销。");
  await notifyAddress(tx, to, "已将此邮箱设为新的登录邮箱。请使用新邮箱重新登录。");
  return { ok: true };
}

async function expireResetLinks(tx: Tx, uid: string) {
  await tx
    .delete(verification)
    .where(and(eq(verification.value, uid), like(verification.identifier, "reset-password:%")));
}

async function mailPreferences(tx: Tx, s: Current, data: Input, requestId?: string) {
  const uid = s.user.id;
  const primary = s.user.email;
  const recovery = email(data.recoveryEmail);
  const notifications = email(data.notificationEmail);
  // lockCurrent 串行化同一账号的添加、移除和设置，禁止把收件人指向未验证地址。
  const aliases = await tx.select().from(emailAddresses).where(secondary(uid));
  const allowed = new Set([primary, ...aliases.map((a) => a.email)]);
  if (!allowed.has(recovery) || !allowed.has(notifications))
    throw new Problem("alias_not_found", 404);
  const oldRecovery = aliases.find((a) => a.recovery)?.email ?? primary;
  const oldNotify = aliases.find((a) => a.notifications)?.email ?? primary;
  if (recovery === oldRecovery && notifications === oldNotify) return { ok: true };
  await tx
    .update(emailAddresses)
    .set({ recovery: false, notifications: false })
    .where(secondary(uid));
  for (const address of new Set([recovery, notifications])) {
    if (address === primary) continue;
    await tx
      .update(emailAddresses)
      .set({ recovery: address === recovery, notifications: address === notifications })
      .where(and(secondary(uid), eq(emailAddresses.email, address)));
  }
  if (recovery !== oldRecovery) await expireResetLinks(tx, uid);
  await record(tx, "alias.settings", uid, undefined, "ok", requestId);
  for (const address of new Set([primary, oldNotify, notifications]))
    await notifyAddress(tx, address, "已更新找回密码或安全通知的收件邮箱，请在安全设置核对。");
  return { ok: true };
}

async function removeAlias(tx: Tx, s: Current, to: string, requestId?: string) {
  const uid = s.user.id;
  const [removed] = await tx
    .delete(emailAddresses)
    .where(and(secondary(uid), eq(emailAddresses.email, to)))
    .returning({ email: emailAddresses.email });
  if (!removed) throw new Problem("alias_not_found", 404);
  await tx
    .delete(challenges)
    .where(inArray(challenges.address, [changeKey(uid), `ioa:mail:${hash(to)}`]));
  await record(tx, "alias.remove", uid, undefined, "ok", requestId);
  await expireResetLinks(tx, uid);
  await notify(tx, uid, "已移除备用邮箱，该地址的收件设置已恢复到主邮箱。");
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
  const to = action === "password" || action === "alias-settings" ? null : email(data.email);
  if (to === s.user.email) throw new Problem("same_email");
  const purpose = action.startsWith("alias-") ? "alias" : "email";
  const confirming = action === "email-confirm" || action === "alias-confirm";
  const credential = confirming ? null : await verifyCurrent(s, data, action === "password");
  if (to && credential && action !== "alias-remove") {
    if (purpose === "alias" && (await aliasLimitReached(db, uid)))
      throw new Problem("alias_limit", 409);
    await reserveMail(cache, uid, to);
  }
  const result = await db.transaction(async (tx) => {
    await lockCurrent(tx, s);
    if (!credential && to) return confirm(tx, s, to, purpose, data, requestId);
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
    if (action === "alias-settings") return mailPreferences(tx, s, data, requestId);
    if (to && action === "alias-remove") return removeAlias(tx, s, to, requestId);
    if (to) return start(tx, s, to, purpose, requestId);
    if (!credential.replacement) throw new Problem("invalid_password");
    await tx
      .update(account)
      .set({ password: credential.replacement })
      .where(eq(account.id, credential.id));
    await revokeIdentity(tx, uid);
    await record(tx, "password.change", uid, undefined, "ok", requestId);
    await notify(tx, uid, "已修改密码，所有会话和应用授权已撤销。");
    return { ok: true };
  });
  if (!result) throw new Problem("invalid_code");
  if (result instanceof Problem) throw result;
  return result;
}
