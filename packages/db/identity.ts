import { and, eq, like, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { changeKey } from "../auth/email-change";
import { audit, challenges } from "./platform";
import {
  deviceCode,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  session,
  verification,
} from "./schema";

export async function revokeIdentity(tx: Pick<NodePgDatabase, "delete" | "update">, uid: string) {
  // Better Auth 的待验证登录、重设链接都以 user.id 为值。
  await tx
    .delete(verification)
    .where(
      and(
        eq(verification.value, uid),
        or(
          like(verification.identifier, "reset-password:%"),
          like(verification.identifier, "2fa-%"),
        ),
      ),
    );
  await tx.delete(challenges).where(eq(challenges.address, changeKey(uid)));
  await tx.delete(deviceCode).where(eq(deviceCode.userId, uid));
  await tx.delete(session).where(eq(session.userId, uid));
  for (const table of [oauthRefreshToken, oauthAccessToken])
    await tx.update(table).set({ revoked: new Date() }).where(eq(table.userId, uid));
  await tx.delete(oauthConsent).where(eq(oauthConsent.userId, uid));
}
export function record(
  tx: Pick<NodePgDatabase, "insert">,
  action: string,
  actor?: string,
  target?: string,
  result = "ok",
  requestId: string = crypto.randomUUID(),
) {
  return tx.insert(audit).values({ actor, target, action, result, requestId });
}
