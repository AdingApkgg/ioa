import { createHash } from "node:crypto";
import { and, eq, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { CompactEncrypt, compactDecrypt } from "jose";
import { required } from "../config";
import { emailAddresses, outbox } from "./platform";

const key = () =>
  createHash("sha256")
    .update(`ioa:outbox:${required("IOA_MAIL_KEY")}`)
    .digest();
export type Mail = { to: string; subject: string; text: string; html?: string };
export async function enqueue(
  db: Pick<NodePgDatabase, "insert">,
  kind: string,
  mail: Mail,
  ttl = 3600,
) {
  const id = crypto.randomUUID();
  const envelope = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(mail)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: id })
    .encrypt(key());
  await db
    .insert(outbox)
    .values({ id, kind, envelope, expires: new Date(Date.now() + ttl * 1000) });
  return id;
}
export async function letter(envelope: string, id: string) {
  const { plaintext, protectedHeader } = await compactDecrypt(envelope, key(), {
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  if (protectedHeader.kid !== id) throw new Error("wrong message");
  return JSON.parse(new TextDecoder().decode(plaintext)) as Mail;
}
// 收件策略按账号读取。验证码、旧主邮箱和安全设置变更确认必须直达指定地址。
export async function recipient(
  db: Pick<NodePgDatabase, "select">,
  uid: string,
  purpose: "notifications" | "recovery",
) {
  const rows = await db
    .select({ email: emailAddresses.email, primary: emailAddresses.primary })
    .from(emailAddresses)
    .where(
      and(
        eq(emailAddresses.userId, uid),
        or(eq(emailAddresses.primary, true), eq(emailAddresses[purpose], true)),
      ),
    );
  const owner = rows.find((row) => row.primary);
  if (!owner) throw new Error("missing primary email");
  return rows.find((row) => !row.primary)?.email ?? owner.email;
}
export async function notify(
  db: Pick<NodePgDatabase, "insert" | "select">,
  uid: string,
  action: string,
) {
  await notifyAddress(db, await recipient(db, uid, "notifications"), action);
}
export async function notifyAddress(
  db: Pick<NodePgDatabase, "insert">,
  to: string,
  action: string,
) {
  await enqueue(db, "security", {
    to,
    subject: "iOA 账号安全提醒",
    text: `你的 iOA 账号发生了以下操作\n${action}\n如非本人操作，请立即修改密码并核对设备和应用授权。`,
  });
}
