import { parseCookies } from "better-auth/cookies";
import { and, eq } from "drizzle-orm";
import type { db } from "../../packages/auth/auth";
import { hash } from "../../packages/auth/review";
import { record } from "../../packages/db/identity";
import { audit, externalLinks } from "../../packages/db/platform";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

// 只做审计关联。签名、过期、重试限制和原子消费仍全部交给 Better Auth。
// 两次请求使用同一枚随机挑战。审计主键只保存带用途前缀的摘要，不保存 Cookie。
export function factorAuditId(cookie: string, name: string) {
  const pairs = cookie.split(";").filter((part) => part.split("=", 1)[0]?.trim() === name);
  if (pairs.length > 1) throw new Error("ambiguous factor cookie");
  const value = pairs[0] && parseCookies(pairs[0]).get(name);
  if (!value) return;
  const separator = value.lastIndexOf(".");
  if (separator <= 4 || separator === value.length - 1 || !value.startsWith("2fa-")) return;
  const identifier = value.slice(0, separator);
  return hash(`ioa:identity.challenge:${identifier}`);
}

export async function recordLinkedLogin(
  tx: Transaction,
  uid: string,
  challengeId: string,
  requestId: string,
) {
  const [challenge] = await tx
    .select({ target: audit.target, actor: audit.actor, requestId: audit.requestId })
    .from(audit)
    .where(
      and(
        eq(audit.id, challengeId),
        eq(audit.action, "identity.challenge"),
        eq(audit.result, "ok"),
      ),
    );
  // 密码登录也会进入两步验证，不能按账号或最近时间猜测登录来源。
  if (!challenge) return;
  if (challenge.actor !== uid || !challenge.target) throw new Error("factor owner mismatch");
  const [link] = await tx
    .select({ id: externalLinks.id })
    .from(externalLinks)
    .where(and(eq(externalLinks.id, challenge.target), eq(externalLinks.userId, uid)))
    .for("share");
  if (!link) throw new Error("identity no longer linked");
  await record(tx, "identity.login", uid, link.id, "ok", requestId);
  return challenge.requestId;
}
