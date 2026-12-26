import { createHash } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { DEVICE_CODE_GRANT_TYPE } from "@better-auth/oauth-provider";
import { and, desc, eq, getTableColumns, inArray, ne, notInArray, sql } from "drizzle-orm";
import { CompactEncrypt, compactDecrypt } from "jose";
import { auth, db, machineReview, staffRole } from "../../packages/auth/auth";
import { avatarPath } from "../../packages/auth/avatars";
import { clientSecretDigest, newClientSecret } from "../../packages/auth/credentials";
import { configuration, email, field, hash, Problem, proof } from "../../packages/auth/review";
import { allowedAdmin, developerPublisher, permissions } from "../../packages/auth/staff";
import { demo, origin, required, resource } from "../../packages/config";
import { publish } from "../../packages/db/hooks";
import { record } from "../../packages/db/identity";
import { notify } from "../../packages/db/mail";
import {
  apps,
  collaborators,
  developers,
  events,
  quotas,
  revisions,
  subscriptions,
  testers,
  transfers,
} from "../../packages/db/platform";
import {
  deviceCode,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  session,
  user,
} from "../../packages/db/schema";
import { effectiveDevelopers, ordinaryApplicant } from "./developers";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Account = typeof auth.$Infer.Session;
type Input = Record<string, unknown>;
function missing(): never {
  throw new Problem("not_found", 404);
}
function conflict(): never {
  throw new Problem("stale_request", 409);
}
function denied(): never {
  throw new Problem("forbidden", 403);
}
const log = (tx: Tx, userId: string, target: string, action: string, reason?: string) =>
  tx.insert(events).values({ userId, target, action, reason });
const { envelope: _envelope, secretUntil: _until, ...visible } = getTableColumns(revisions);
const key = createHash("sha256")
  .update(`ioa:delivery:${required("BETTER_AUTH_SECRET")}`)
  .digest();
const challenge = (id: string, callback: string) => {
  const { hostname, origin } = new URL(callback);
  return origin === demo ? null : { record: `_ioa.${hostname}`, value: proof(id, hostname) };
};

// 协作者起草后即便退出团队、再获审核权限，也不能审核自己编写的版本。
function independentRevision(uid: string) {
  return notInArray(
    revisions.id,
    db
      .select({ id: events.target })
      .from(events)
      .where(and(eq(events.userId, uid), eq(events.action, "revision.draft"))),
  );
}

// 整体快照保留给导出和既有 API。页面只查实际展示的数据。
export async function snapshot(
  account: Account,
  admin = false,
  view: "full" | "account" | "apps" | "header" = "full",
) {
  const personal = view === "full" || view === "account";
  const catalog = view === "full" || view === "apps";
  const uid = account.user.id;
  const role = await staffRole(uid);
  const staff = !!role;
  if (admin && !permissions(role).review) denied();
  const own = admin ? ne(apps.userId, uid) : eq(apps.userId, uid);
  const [profiles, applications, versions, members, grants, devices] = await Promise.all([
    catalog
      ? db
          .select()
          .from(developers)
          .where(
            admin ? and(ne(developers.userId, uid), ordinaryApplicant) : eq(developers.userId, uid),
          )
      : [],
    catalog
      ? db
          .select({ ...getTableColumns(apps), publisher: effectiveDevelopers.publisher })
          .from(apps)
          .leftJoin(effectiveDevelopers, eq(effectiveDevelopers.userId, apps.userId))
          .where(own)
          .orderBy(desc(apps.createdAt))
      : [],
    catalog
      ? db
          .select({ ...visible, perMinute: quotas.perMinute, quotaVersion: quotas.version })
          .from(revisions)
          .innerJoin(apps, eq(apps.id, revisions.appId))
          .leftJoin(
            quotas,
            and(
              eq(quotas.appId, apps.id),
              eq(quotas.environment, revisions.environment),
              eq(quotas.userId, apps.userId),
            ),
          )
          .where(admin ? and(own, independentRevision(uid)) : own)
          .orderBy(desc(revisions.createdAt))
      : [],
    catalog && (!admin || view === "full")
      ? db
          .select({ appId: testers.appId, userId: testers.userId, email: user.email })
          .from(testers)
          .innerJoin(apps, eq(testers.appId, apps.id))
          .innerJoin(user, eq(testers.userId, user.id))
          .where(eq(apps.userId, uid))
      : [],
    personal
      ? db
          .select({
            id: oauthConsent.id,
            revisionId: revisions.id,
            icon: revisions.icon,
            canReport: sql<boolean>`${apps.userId} <> ${uid} and ${revisions.status}='active'`,
            name: apps.name,
            environment: revisions.environment,
            scopes: oauthConsent.scopes,
            paused: apps.paused,
          })
          .from(oauthConsent)
          .innerJoin(revisions, eq(revisions.clientId, oauthConsent.clientId))
          .innerJoin(apps, eq(apps.id, revisions.appId))
          .where(eq(oauthConsent.userId, uid))
      : [],
    personal
      ? db
          .select({ id: session.id, agent: session.userAgent, expires: session.expiresAt })
          .from(session)
          .where(eq(session.userId, uid))
      : [],
  ]);
  return {
    staff,
    role,
    me: { email: account.user.email, name: account.user.name, image: account.user.image ?? null },
    profiles,
    applications,
    members,
    grants,
    demo,
    devices: devices
      .filter((d) => d.expires.getTime() > Date.now())
      .map((d) => ({ id: d.id, agent: d.agent, current: d.id === account.session.id })),
    versions: versions
      .filter((v) => !admin || v.status !== "draft")
      .map((v) => ({ ...v, challenge: challenge(v.appId, v.callback) })),
  };
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>;

async function revokeTokens(tx: Tx, clientId: string, uid?: string) {
  for (const table of [oauthAccessToken, oauthRefreshToken]) {
    await tx
      .update(table)
      .set({ revoked: new Date() })
      .where(and(eq(table.clientId, clientId), uid ? eq(table.userId, uid) : undefined));
  }
}

export async function currentGrant(uid: string, clientId: string) {
  const [row] = await db
    .select()
    .from(oauthConsent)
    .where(and(eq(oauthConsent.userId, uid), eq(oauthConsent.clientId, clientId)));
  return row;
}

// Provider 更新已有同意时复用主键，缩权时必须让旧 JWT 和刷新凭据一并失效。
export async function afterConsent(
  uid: string,
  clientId: string,
  prior?: typeof oauthConsent.$inferSelect,
) {
  const grant = await currentGrant(uid, clientId);
  if (
    !grant ||
    !prior ||
    grant.id !== prior.id ||
    prior.scopes.every((s) => grant.scopes.includes(s))
  )
    return grant;
  return db.transaction(async (tx) => {
    const [renewed] = await tx
      .update(oauthConsent)
      .set({ id: crypto.randomUUID() })
      .where(eq(oauthConsent.id, grant.id))
      .returning();
    if (renewed) await revokeTokens(tx, clientId, uid);
    return renewed;
  });
}

export async function revoke(tx: Tx, clientId: string, uid?: string) {
  await revokeTokens(tx, clientId, uid);
  await tx
    .delete(deviceCode)
    .where(
      and(eq(deviceCode.oauthClientId, clientId), uid ? eq(deviceCode.userId, uid) : undefined),
    );
  await tx
    .delete(oauthConsent)
    .where(
      and(eq(oauthConsent.clientId, clientId), uid ? eq(oauthConsent.userId, uid) : undefined),
    );
}

// 调用方必须先锁定应用。转交和归档均终止两套环境的客户端、授权与协作关系。
export async function retireAccess(tx: Tx, id: string) {
  const retired = await tx
    .update(revisions)
    .set({ status: "replaced", envelope: null, secretUntil: null })
    .where(and(eq(revisions.appId, id), inArray(revisions.status, ["draft", "pending", "active"])))
    .returning();
  for (const v of retired)
    if (v.clientId) {
      await tx
        .update(oauthClient)
        .set({ disabled: true })
        .where(eq(oauthClient.clientId, v.clientId));
      await revoke(tx, v.clientId);
    }
  for (const table of [subscriptions, collaborators, testers, quotas, transfers])
    await tx.delete(table).where(eq(table.appId, id));
}

export async function personal(account: Account, path: string, data: Input, requestId?: string) {
  const uid = account.user.id;
  return db.transaction(async (tx) => {
    if (path === "profile") {
      await tx
        .update(user)
        .set({ name: field(data.name, 40) })
        .where(eq(user.id, uid));
    } else if (path === "avatar") {
      const src = avatarPath(data.avatar);
      if (!src && data.avatar !== "none") throw new Problem("invalid_input");
      await tx
        .update(user)
        .set({ image: src ? origin + src : null })
        .where(eq(user.id, uid));
      await record(tx, "avatar.change", uid, undefined, "ok", requestId);
    } else if (path === "sessions") {
      const [other] = await tx
        .delete(session)
        .where(
          and(
            eq(session.id, field(data.id)),
            eq(session.userId, uid),
            ne(session.id, account.session.id),
          ),
        )
        .returning({ id: session.id });
      if (!other) missing();
    } else if (path === "grants") {
      const [grant] = await tx
        .select()
        .from(oauthConsent)
        .where(and(eq(oauthConsent.id, field(data.id)), eq(oauthConsent.userId, uid)))
        .for("update");
      if (!grant) missing();
      await revoke(tx, grant.clientId, uid);
      await log(tx, uid, grant.clientId, "revoke");
    } else missing();
    return { ok: true };
  });
}

export async function develop(
  account: Account,
  path: string,
  data: Input,
  lookup: (name: string) => Promise<string[][]> = resolveTxt,
  requestId?: string,
) {
  const uid = account.user.id;
  return db.transaction(async (tx) => {
    if (path === "apply")
      await tx.select({ id: user.id }).from(user).where(eq(user.id, uid)).for("update");
    const role = await staffRole(uid, tx);
    if (path === "apply" && role) denied();
    const [profile] = await tx
      .select()
      .from(developers)
      .where(eq(developers.userId, uid))
      .for("update");
    if (path === "apply") {
      if (profile && profile.status !== "rejected") conflict();
      const values = {
        publisher: field(data.publisher, 60),
        contact: email(data.contact),
        submission: crypto.randomUUID(),
      };
      if (profile)
        await tx
          .update(developers)
          .set({ ...values, status: "pending", reason: null })
          .where(eq(developers.userId, uid));
      else await tx.insert(developers).values({ ...values, userId: uid });
      await log(tx, uid, uid, "apply");
      return { ok: true };
    }
    let publisher = developerPublisher(role, profile);
    if (!publisher) denied();
    if (path === "apps") {
      const [app] = await tx
        .insert(apps)
        .values({ userId: uid, name: field(data.name, 60) })
        .returning();
      return { id: app?.id };
    }
    const [app] = await tx
      .select()
      .from(apps)
      .where(eq(apps.id, field(data.appId)))
      .for("update");
    if (!app) missing();
    const owner = app.userId === uid;
    if (!owner) {
      if (path !== "revisions") missing();
      const [editor] = await tx
        .select({ publisher: effectiveDevelopers.publisher })
        .from(collaborators)
        .innerJoin(effectiveDevelopers, eq(effectiveDevelopers.userId, app.userId))
        .where(
          and(
            eq(collaborators.appId, app.id),
            eq(collaborators.userId, uid),
            eq(collaborators.role, "editor"),
          ),
        );
      if (!editor) missing();
      publisher = editor.publisher;
    }
    if (app.archivedAt) conflict();
    if (path === "archive") {
      if (!owner || data.confirm !== app.name) throw new Problem("archive_denied", 403);
      const reason = field(data.reason, 150);
      await retireAccess(tx, app.id);
      const archivedAt = new Date();
      await tx.update(apps).set({ archivedAt, paused: true, reason }).where(eq(apps.id, app.id));
      await log(tx, uid, app.id, "app.archive", reason);
      await record(tx, "app.archive", uid, app.id, "ok", requestId);
      await notify(tx, account.user.id, `应用「${app.name}」已归档。测试和正式客户端均已停用。`);
      return { archivedAt };
    }
    if (app.paused) denied();
    if (path === "testers") {
      const [member] = await tx
        .select()
        .from(user)
        .where(and(eq(user.email, email(data.email)), eq(user.emailVerified, true)));
      if (!member || member.id === uid) missing();
      if (data.remove === true) {
        await tx
          .delete(testers)
          .where(and(eq(testers.appId, app.id), eq(testers.userId, member.id)));
        const [version] = await tx
          .select()
          .from(revisions)
          .where(
            and(
              eq(revisions.appId, app.id),
              eq(revisions.environment, "test"),
              eq(revisions.status, "active"),
            ),
          );
        if (version?.clientId) await revoke(tx, version.clientId, member.id);
      } else
        await tx.insert(testers).values({ appId: app.id, userId: member.id }).onConflictDoNothing();
      await log(tx, uid, app.id, data.remove === true ? "tester.remove" : "tester.add");
      return { ok: true };
    }
    if (path === "revisions") {
      const config = configuration(data, demo);
      const digest = hash(JSON.stringify([app.id, app.name, publisher, config]));
      const [version] = await tx
        .insert(revisions)
        .values({ ...config, appId: app.id, digest })
        .returning({ id: revisions.id });
      if (version) await log(tx, uid, version.id, "revision.draft");
      return { id: version?.id, digest };
    }
    const [v] = await tx
      .select()
      .from(revisions)
      .where(and(eq(revisions.id, field(data.id)), eq(revisions.appId, app.id)))
      .for("update");
    if (!v) missing();
    if (path === "submit") {
      if (v.status !== "draft" || v.digest !== data.digest) conflict();
      const [pending] = await tx
        .select()
        .from(revisions)
        .where(
          and(
            eq(revisions.appId, app.id),
            eq(revisions.environment, v.environment),
            eq(revisions.status, "pending"),
          ),
        );
      if (pending) conflict();
      const [collision] = await tx
        .select({ id: revisions.id })
        .from(revisions)
        .where(
          and(
            eq(revisions.appId, app.id),
            ne(revisions.environment, v.environment),
            eq(revisions.callback, v.callback),
            ne(revisions.status, "draft"),
            ne(revisions.status, "rejected"),
            ne(revisions.status, "replaced"),
          ),
        );
      if (collision && v.kind !== "machine" && v.kind !== "device")
        throw new Problem("callback_conflict", 409);
      const dns = challenge(app.id, v.callback);
      if (dns) {
        const records = await lookup(dns.record).catch(() => []);
        if (!records.some((parts) => parts.join("") === dns.value))
          throw new Problem("domain_unverified");
      }
      await tx.update(revisions).set({ status: "pending" }).where(eq(revisions.id, v.id));
      await log(tx, uid, v.id, "submit");
      return { ok: true };
    }
    if (path === "rotate") {
      if (v.kind !== "web" && v.kind !== "machine") throw new Problem("invalid_client");
      if (
        v.status !== "active" ||
        !v.clientId ||
        data.clientId !== v.clientId ||
        data.digest !== v.digest ||
        data.credentialVersion !== v.credentialVersion
      )
        conflict();
      // 负责人、应用和版本均已上锁，密钥与计数一起提交。旧的领取信封也必须失效。
      const secret = newClientSecret();
      const [changed] = await tx
        .update(oauthClient)
        .set({ clientSecret: clientSecretDigest(secret), updatedAt: new Date() })
        .where(
          and(
            eq(oauthClient.clientId, v.clientId),
            eq(oauthClient.disabled, false),
            eq(oauthClient.tokenEndpointAuthMethod, "client_secret_post"),
          ),
        )
        .returning({ id: oauthClient.clientId });
      if (!changed) conflict();
      const credentialVersion = v.credentialVersion + 1;
      await tx
        .update(revisions)
        .set({ credentialVersion, envelope: null, secretUntil: null })
        .where(eq(revisions.id, v.id));
      await log(tx, uid, v.id, "credential.rotate");
      await record(tx, "credential.rotate", uid, v.id, "ok", requestId);
      await notify(
        tx,
        account.user.id,
        "已轮换应用密钥，旧密钥已失效。如非本人操作，请立即暂停应用并检查登录设备。",
      );
      return { secret, credentialVersion };
    }
    if (path === "claim") {
      if (
        v.status !== "active" ||
        !v.envelope ||
        !v.secretUntil ||
        v.secretUntil.getTime() <= Date.now()
      )
        conflict();
      const { plaintext } = await compactDecrypt(v.envelope, key);
      await tx
        .update(revisions)
        .set({ envelope: null, secretUntil: null })
        .where(eq(revisions.id, v.id));
      await log(tx, uid, v.id, "claim");
      return { secret: new TextDecoder().decode(plaintext) };
    }
    return missing();
  });
}

export async function review(account: Account, headers: Headers, path: string, data: Input) {
  // 管理接口由 adminGate 检查角色和本次登录的验证结果。
  const uid = account.user.id;
  if (!allowedAdmin(await staffRole(uid), "POST", path)) denied();
  const reason = field(data.reason, 180);
  const approve = data.decision === "approve";
  const requestId = headers.get("X-Request-Id") ?? undefined;
  return db.transaction(async (tx) => {
    if (path === "developers" || path === "reviews") {
      if (!approve && data.decision !== "reject") throw new Problem("invalid_decision");
    }
    if (path === "developers") {
      const [row] = await tx
        .update(developers)
        .set({ status: approve ? "approved" : "rejected", reason })
        .where(
          and(
            eq(developers.submission, field(data.submission)),
            eq(developers.status, "pending"),
            ne(developers.userId, uid),
            ordinaryApplicant,
          ),
        )
        .returning();
      if (!row) conflict();
      await log(tx, uid, row.userId, approve ? "developer.approve" : "developer.reject", reason);
      await record(
        tx,
        approve ? "developer.approve" : "developer.reject",
        uid,
        row.userId,
        "ok",
        requestId,
      );
      return { ok: true };
    }
    const [app] = await tx
      .select()
      .from(apps)
      .where(and(eq(apps.id, field(data.appId)), ne(apps.userId, uid)))
      .for("update");
    if (!app) missing();
    if (app.archivedAt) conflict();
    if (path === "status") {
      if (typeof data.paused !== "boolean" || data.paused === app.paused) conflict();
      await tx.update(apps).set({ paused: data.paused, reason }).where(eq(apps.id, app.id));
      await log(tx, uid, app.id, data.paused ? "pause" : "resume", reason);
      await record(tx, data.paused ? "pause" : "resume", uid, app.id, "ok", requestId);
      await publish(tx, app.id, data.paused ? "app.paused" : "app.resumed");
      return { ok: true };
    }
    if (path !== "reviews") missing();
    const [v] = await tx
      .select()
      .from(revisions)
      .where(
        and(
          eq(revisions.id, field(data.id)),
          eq(revisions.appId, app.id),
          independentRevision(uid),
        ),
      )
      .for("update");
    if (!v || v.digest !== data.digest || v.status !== "pending" || app.paused) conflict();
    if (approve) {
      const prior = await tx
        .update(revisions)
        .set({ status: "replaced", envelope: null, secretUntil: null })
        .where(
          and(
            eq(revisions.appId, app.id),
            eq(revisions.environment, v.environment),
            eq(revisions.status, "active"),
          ),
        )
        .returning();
      for (const old of prior)
        if (old.clientId) {
          await tx
            .update(oauthClient)
            .set({ disabled: true })
            .where(eq(oauthClient.clientId, old.clientId));
          await revoke(tx, old.clientId);
        }
      // Provider 单独写库。只有平台事务提交的 active 绑定可以经过公开协议网关。
      const machine = v.kind === "machine";
      const confidential = machine || v.kind === "web";
      const device = v.kind === "device";
      const issued = await machineReview
        .run(machine ? uid : null, () =>
          auth.api.adminCreateOAuthClient({
            headers,
            body: {
              client_name: app.name,
              ...(machine || device ? {} : { redirect_uris: [v.callback] }),
              token_endpoint_auth_method: confidential ? "client_secret_post" : "none",
              application_type: machine
                ? "web"
                : v.kind === "native" || device || v.callback.startsWith("http:")
                  ? "native"
                  : "web",
              require_pkce: !machine && !device,
              ...(machine ? { client_credentials_scopes: v.scopes } : {}),
              skip_consent: false,
              grant_types: machine
                ? ["client_credentials"]
                : device
                  ? [DEVICE_CODE_GRANT_TYPE]
                  : v.scopes.includes("offline_access")
                    ? ["authorization_code", "refresh_token"]
                    : ["authorization_code"],
              scope: v.scopes.join(" "),
              resources: [resource],
              metadata: { ioa_revision: v.id },
            },
          }),
        )
        .catch((err: unknown) => {
          const code = (err as { body?: { error?: string } })?.body?.error;
          if (code && /^[a-z_]{1,60}$/.test(code)) throw new Problem(code);
          throw err;
        });
      if (confidential && !issued.client_secret) throw new Error("credential_missing");
      const envelope = issued.client_secret
        ? await new CompactEncrypt(new TextEncoder().encode(issued.client_secret))
            .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
            .encrypt(key)
        : null;
      await tx
        .update(revisions)
        .set({
          status: "active",
          reason,
          clientId: issued.client_id,
          envelope,
          secretUntil: envelope ? new Date(Date.now() + 600000) : null,
        })
        .where(eq(revisions.id, v.id));
    } else
      await tx.update(revisions).set({ status: "rejected", reason }).where(eq(revisions.id, v.id));
    if (approve && v.environment === "production") {
      const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.appId, app.id));
      if (sub && new URL(sub.endpoint).origin !== new URL(v.homepage).origin)
        await tx.delete(subscriptions).where(eq(subscriptions.appId, app.id));
    }
    await publish(tx, app.id, approve ? "revision.approved" : "revision.rejected");
    await log(tx, uid, v.id, approve ? "approve" : "reject", reason);
    await record(tx, approve ? "approve" : "reject", uid, v.id, "ok", requestId);
    return { ok: true };
  });
}
