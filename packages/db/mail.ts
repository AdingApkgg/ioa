import { createHash } from "node:crypto";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { CompactEncrypt, compactDecrypt } from "jose";
import { required } from "../config";
import { outbox } from "./platform";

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
export async function notify(db: Pick<NodePgDatabase, "insert">, to: string, action: string) {
  await enqueue(db, "security", {
    to,
    subject: "iOA 账号安全提醒",
    text: `你的 iOA 账号发生了以下操作\n${action}\n如非本人操作，请立即修改密码并核对设备和应用授权。`,
  });
}
