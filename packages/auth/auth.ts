import { AsyncLocalStorage } from "node:async_hooks";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { oauthDeviceAuthorization, oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { jwt, twoFactor } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { origin, required, resource } from "../config";
import { record, revokeIdentity } from "../db/identity";
import { enqueue, notify, recipient } from "../db/mail";
import { holds, operators, revisions, staffRoles } from "../db/platform";
import * as schema from "../db/schema";
import { clientSecretDigest } from "./credentials";
import { allowedScopes, applicationPermission, machineScopes } from "./policy";
import { permissions, type StaffRole } from "./staff";

if (
  required("IOA_MAIL_KEY").length < 32 ||
  required("IOA_MAIL_KEY") === required("BETTER_AUTH_SECRET") ||
  required("BETTER_AUTH_SECRET").length < 32
)
  throw new Error("invalid or reused service keys");
export const pool = new Pool({
  connectionString: required("DATABASE_URL"),
  max: 8,
  connectionTimeoutMillis: 5000,
});
export const db = drizzle(pool);
export async function staffRole(
  userId?: string,
  source: Pick<typeof db, "select"> = db,
): Promise<StaffRole | null> {
  if (!userId) return null;
  const [admin] = await source.select().from(operators).where(eq(operators.userId, userId));
  if (admin) return "admin";
  const [row] = await source.select().from(staffRoles).where(eq(staffRoles.userId, userId));
  return row?.role ?? null;
}
export const operator = async (userId?: string) => !!(await staffRole(userId));
const reviewer = async (userId?: string) => permissions(await staffRole(userId)).review;
// 仅当前审核事务可向 Provider 申请机器权限，异步调用之间互相隔离。
export const machineReview = new AsyncLocalStorage<string | null>();
// 只接受已在同一次服务器调用中核验过的绑定。HTTP 网关不开放内部入口。
export const linkedLogin = new AsyncLocalStorage<string>();
const linkedPath = "/ioa-linked-login";
const secondFactor = twoFactor({
  issuer: "iOA",
  backupCodeOptions: { storeBackupCodes: "encrypted" },
});
// Better Auth 默认只匹配自身的登录端点。将绑定登录交给同一个二次验证处理器。
for (const hook of secondFactor.hooks.after) {
  const matches = hook.matcher;
  hook.matcher = (ctx) =>
    matches(ctx) || (ctx.path === linkedPath && matches({ ...ctx, path: "/sign-in/email" }));
}
export const auth = betterAuth({
  appName: "iOA",
  baseURL: origin,
  basePath: "/api/auth",
  secret: required("BETTER_AUTH_SECRET"),
  database: drizzleAdapter(db, { provider: "pg", schema }),
  trustedOrigins: [origin],
  logger: { disabled: true },
  advanced: { ipAddress: { ipAddressHeaders: ["x-ioa-peer"] } },
  databaseHooks: {
    session: {
      create: {
        before: async (data) => {
          const [blocked] = await db
            .select({ id: holds.userId })
            .from(holds)
            .where(eq(holds.userId, data.userId));
          return blocked ? false : undefined;
        },
      },
    },
  },
  rateLimit: {
    enabled: process.env.IOA_BENCH !== "1",
    window: 60,
    max: 180,
    customRules: {
      "/sign-in/email": { window: 60, max: 12 },
      "/two-factor/verify-totp": { window: 60, max: 12 },
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    autoSignIn: false,
    requireEmailVerification: true,
    resetPasswordTokenExpiresIn: 900,
    revokeSessionsOnPasswordReset: true,
    async sendResetPassword({ user, token }) {
      await db.transaction(async (tx) => {
        const [owner] = await tx
          .select({ email: schema.user.email })
          .from(schema.user)
          .where(eq(schema.user.id, user.id))
          .for("update");
        if (owner?.email !== user.email) {
          await tx
            .delete(schema.verification)
            .where(eq(schema.verification.identifier, `reset-password:${token}`));
          return;
        }
        await enqueue(
          tx,
          "recover",
          {
            to: await recipient(tx, user.id, "recovery"),
            subject: "重设 iOA 密码",
            text: `请在 15 分钟内打开以下链接，若非本人操作请忽略。\n${origin}/recover#${encodeURIComponent(token)}`,
          },
          900,
        );
      });
    },
    async onPasswordReset({ user }) {
      await db.transaction(async (tx) => {
        await revokeIdentity(tx, user.id);
        await record(tx, "password.reset", user.id);
        await notify(tx, user.id, "已重设密码，并撤销原有会话和应用授权。");
      });
    },
  },
  disabledPaths: ["/token"],
  telemetry: { enabled: false },
  session: { storeSessionInDatabase: true, cookieCache: { enabled: false } },
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    secondFactor,
    {
      id: "ioa-linked-login",
      endpoints: {
        signInLinked: createAuthEndpoint(linkedPath, { method: "POST" }, async (ctx) => {
          const uid = linkedLogin.getStore();
          if (!uid) throw new APIError("UNAUTHORIZED");
          const adapter = ctx.context.internalAdapter;
          const user = await adapter.findUserById(uid);
          if (!user?.emailVerified) throw new APIError("UNAUTHORIZED");
          const session = await adapter.createSession(uid);
          if (!session) throw new APIError("FORBIDDEN");
          await setSessionCookie(ctx, { user, session });
          return ctx.json({ ok: true });
        }),
      },
    },
    passkey({
      rpID: new URL(origin).hostname,
      rpName: "iOA",
      origin,
      authenticatorSelection: { userVerification: "required", residentKey: "required" },
    }),
    oauthProvider({
      storeClientSecret: { hash: clientSecretDigest },
      loginPage: "/login",
      consentPage: "/consent",
      scopes: [...allowedScopes, ...machineScopes],
      resources: [resource],
      codeExpiresIn: 60,
      // 把授权记录 ID 签入 JWT，重新同意后也不会复活旧令牌。
      async customAccessTokenClaims({ user, metadata }) {
        if (!user || typeof metadata?.ioa_revision !== "string") return {};
        const [grant] = await db
          .select({ id: schema.oauthConsent.id })
          .from(revisions)
          .innerJoin(schema.oauthConsent, eq(schema.oauthConsent.clientId, revisions.clientId))
          .where(
            and(eq(revisions.id, metadata.ioa_revision), eq(schema.oauthConsent.userId, user.id)),
          )
          .limit(1);
        return grant ? { ioa_grant: grant.id } : {};
      },
      accessTokenExpiresIn: 600,
      refreshTokenExpiresIn: 30 * 86400,
      allowDynamicClientRegistration: false,
      clientReference: async ({ user }) =>
        (await reviewer(user?.id)) ? "ioa-platform" : undefined,
      clientPrivileges: async ({ action, user }) =>
        action === "configure-client-credentials-scopes"
          ? !!user && machineReview.getStore() === user.id && (await reviewer(user.id))
          : applicationPermission(action, await reviewer(user?.id)),
      resourcePrivileges: async ({ action, resourceId, user }) =>
        action === "link" && resourceId === resource && (await reviewer(user?.id)),
    }),
    oauthDeviceAuthorization({
      verificationUri: `${origin}/device`,
      expiresIn: "10m",
      interval: "5s",
    }),
  ],
});
