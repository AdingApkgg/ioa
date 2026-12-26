import { and, eq } from "drizzle-orm";
import type { db } from "../../packages/auth/auth";
import { failureActions, type LoginFailure } from "../../packages/auth/login-failure";
import {
  isSocialProvider,
  type SocialProvider,
  socialProviderForIssuer,
} from "../../packages/auth/social";
import { record } from "../../packages/db/identity";
import { audit, externalLinks } from "../../packages/db/platform";

type Evidence = {
  provider?: SocialProvider;
  reason?: LoginFailure["reason"];
  intent?: keyof typeof failureActions;
  challengeId?: string;
  stepUp?: boolean;
  actor?: string;
};
// 只在当前请求内传递已筛选的诊断信息。入口提前拒绝、回调 303、插件拒绝共用一次落库。
const evidence = new WeakMap<Request, Evidence>();
export function noteLogin(req: Request, fields: Evidence) {
  evidence.set(req, { ...evidence.get(req), ...fields });
}

const paths = new Map<string, LoginFailure["step"]>([
  ["POST /api/v1/social/start", "start"],
  ["POST /api/auth/sign-in/email", "password"],
  ["GET /api/auth/passkey/generate-authenticate-options", "passkey_options"],
  ["POST /api/auth/passkey/verify-authentication", "passkey"],
  ["POST /api/auth/two-factor/verify-totp", "totp"],
  ["POST /api/auth/two-factor/verify-backup-code", "backup_code"],
]);

export async function describeFailure(req: Request, res: Response) {
  if (res.ok) return;
  const path = new URL(req.url).pathname;
  const provider = req.method === "GET" && /^\/api\/auth\/callback\/([^/]+)$/.exec(path);
  const callback = provider && isSocialProvider(provider[1]) ? provider[1] : undefined;
  const step = callback ? "callback" : paths.get(`${req.method} ${path}`);
  if (!step) return;
  const hint = evidence.get(req);
  // 已登录用户在安全页的身份确认沿用原事件。成功跳转到 /mfa 或 /account 不能算失败。
  if (hint?.stepUp || (res.status < 400 && !(callback && hint?.reason))) return;
  const status = res.status;
  const body =
    status >= 400 && res.headers.get("content-type")?.includes("application/json")
      ? await res
          .clone()
          .json()
          .catch(() => null)
      : null;
  const invalidCode =
    status === 401 &&
    ((step === "totp" && body?.code === "INVALID_CODE") ||
      (step === "backup_code" && body?.code === "INVALID_BACKUP_CODE"));
  function reason(): LoginFailure["reason"] {
    if (hint?.reason) return hint.reason;
    if (status >= 500) return "unavailable";
    if (status === 429) return "rate_limited";
    if (body?.error === "invalid_origin")
      return step === "passkey_options" ? "invalid_intent" : "invalid_origin";
    if (body?.error === "already_signed_in") return "already_signed_in";
    if (body?.error === "link_disabled") return "link_disabled";
    if (body?.error === "invalid_input" || body?.error === "invalid_request" || status === 413)
      return "invalid_input";
    if (invalidCode) return "factor_invalid";
    if (body?.code === "INVALID_TWO_FACTOR_COOKIE") return "factor_session";
    if (step === "password" || step === "passkey") return "credential_rejected";
    return "rejected";
  }
  const failure: LoginFailure = {
    step,
    status,
    reason: reason(),
    provider: callback ?? hint?.provider,
  };
  return {
    action: failureActions[hint?.intent ?? (callback ? "callback" : "login")],
    failure,
    actor: hint?.actor,
    // Better Auth 只有在已核实签名、有效挑战和账号后，才会返回这两个错误码。
    challengeId: invalidCode ? hint?.challengeId : undefined,
  };
}

export const failureCounts = { dropped: 0, suppressed: 0 };

export async function auditLoginFailure(
  store: typeof db,
  allow: (ip: string, path: string, perMinute: number) => Promise<boolean>,
  req: Request,
  res: Response,
  requestId: string,
) {
  try {
    const event = await describeFailure(req, res);
    if (!event) return;
    const { action, failure, challengeId } = event;
    // 限制提前拒绝和超限请求的写入量，避免它们耗尽已通过入口限流的正常登录审计。
    const early =
      failure.status === 429 ||
      failure.status === 413 ||
      ["invalid_origin", "invalid_intent", "invalid_input"].includes(failure.reason);
    if (early && !(await allow(req.headers.get("X-Ioa-Peer") ?? "local", "login-audit", 90))) {
      failureCounts.suppressed++;
      return;
    }
    let actor = event.actor;
    if (challengeId) {
      const [source] = await store
        .select({ uid: audit.actor, issuer: externalLinks.issuer, callback: audit.requestId })
        .from(audit)
        .innerJoin(
          externalLinks,
          and(eq(externalLinks.id, audit.target), eq(externalLinks.userId, audit.actor)),
        )
        .where(
          and(
            eq(audit.id, challengeId),
            eq(audit.action, "identity.challenge"),
            eq(audit.result, "ok"),
          ),
        );
      if (source?.uid) {
        actor = source.uid;
        failure.provider = socialProviderForIssuer(source.issuer);
        failure.callback = source.callback;
      }
    }
    await record(store, action, actor, JSON.stringify(failure), "denied", requestId);
  } catch {
    // 写入失败仍返回原拒绝。调用方可通过内部指标发现审计缺口。
    failureCounts.dropped++;
  }
}
