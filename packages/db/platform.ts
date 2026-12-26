import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { AppIcon } from "../auth/app-icons";
import { oauthClient, session, user } from "./schema";

const time = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const owner = () =>
  text("user_id")
    .notNull()
    .references(() => user.id);

// 主邮箱由 user 的触发器维护。注册验证完成前也要占位，登录仍须检查 emailVerified。
export const emailAddresses = pgTable(
  "ioa_email_address",
  {
    email: text("email").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    primary: boolean("is_primary").notNull().default(false),
    // 仅记录备用邮箱的选择。某项未指定时跟随当前主邮箱。
    recovery: boolean("recovery").notNull().default(false),
    notifications: boolean("notifications").notNull().default(false),
    createdAt: time(),
  },
  (t) => [
    index("ioa_email_owner").on(t.userId),
    uniqueIndex("ioa_email_primary").on(t.userId).where(sql`${t.primary}`),
    uniqueIndex("ioa_email_recovery").on(t.userId).where(sql`${t.recovery}`),
    uniqueIndex("ioa_email_notifications").on(t.userId).where(sql`${t.notifications}`),
    check(
      "ioa_email_normalized",
      sql`${t.email} = lower(${t.email}) and ${t.email} <> '' and ${t.email} !~ '[[:space:]]'`,
    ),
    check(
      "ioa_email_secondary_only",
      sql`not ${t.primary} or (not ${t.recovery} and not ${t.notifications})`,
    ),
    pgPolicy("ioa_email_read", { for: "select", using: sql`true` }),
    pgPolicy("ioa_email_add", { for: "insert", withCheck: sql`not is_primary` }),
    pgPolicy("ioa_email_update", {
      for: "update",
      using: sql`not is_primary`,
      withCheck: sql`not is_primary`,
    }),
    pgPolicy("ioa_email_remove", { for: "delete", using: sql`not is_primary` }),
  ],
).enableRLS();

// 管理权限只通过离线任务授予。
export const operators = pgTable("ioa_operator", {
  userId: text("user_id").primaryKey(),
  createdAt: time(),
});
// 沿用已有物理表，保存本次登录的验证状态。它不授予角色，注销或撤销会话时级联清除。
export const verifiedSessions = pgTable("ioa_staff_session", {
  sessionId: text("session_id")
    .primaryKey()
    .references(() => session.id, { onDelete: "cascade" }),
  userId: owner(),
  createdAt: time(),
});
// 有限权限单独存储，回退到仅识别 ioa_operator 的版本时不会扩大权限。
export const staffRoles = pgTable(
  "ioa_staff_role",
  {
    userId: owner().primaryKey(),
    role: text("role", { enum: ["reviewer", "ops", "auditor"] }).notNull(),
    createdAt: time(),
  },
  (t) => [check("ioa_staff_role_check", sql`${t.role} in ('reviewer','ops','auditor')`)],
);
export const servicePulse = pgTable(
  "ioa_service_pulse",
  {
    name: text("name").primaryKey(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("ioa_pulse_worker", sql`${t.name} = 'worker'`)],
);
export const developers = pgTable("ioa_developer", {
  userId: owner().primaryKey(),
  publisher: text("publisher").notNull(),
  contact: text("contact").notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected"] })
    .notNull()
    .default("pending"),
  reason: text("reason"),
  submission: text("submission")
    .notNull()
    .$defaultFn(() => crypto.randomUUID()),
  createdAt: time(),
});
export const apps = pgTable(
  "ioa_app",
  {
    id: id(),
    userId: owner(),
    name: text("name").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    paused: boolean("paused").notNull().default(false),
    reason: text("reason"),
    createdAt: time(),
  },
  (t) => [
    index("ioa_owner_idx").on(t.userId),
    check("ioa_archive_paused", sql`${t.archivedAt} is null or ${t.paused}`),
  ],
);
export const testers = pgTable(
  "ioa_tester",
  {
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    userId: owner(),
    createdAt: time(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.userId] })],
);

// 版本内容在写入后不可改。新版本通过时才替换同一环境的生效版本。
export const revisions = pgTable(
  "ioa_revision",
  {
    id: id(),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    environment: text("environment", { enum: ["test", "production"] }).notNull(),
    kind: text("kind", { enum: ["public", "web", "native", "device", "machine"] }).notNull(),
    callback: text("callback").notNull(),
    homepage: text("homepage").notNull(),
    privacy: text("privacy").notNull(),
    icon: text("icon").$type<AppIcon>().notNull().default("blocks"),
    purpose: text("purpose").notNull(),
    scopes: text("scopes").array().notNull(),
    digest: text("digest").notNull(),
    status: text("status", { enum: ["draft", "pending", "active", "rejected", "replaced"] })
      .notNull()
      .default("draft"),
    reason: text("reason"),
    clientId: text("client_id")
      .unique()
      .references(() => oauthClient.clientId),
    envelope: text("envelope"),
    secretUntil: timestamp("secret_until", { withTimezone: true }),
    credentialVersion: integer("credential_version").notNull().default(0),
    createdAt: time(),
  },
  (t) => [
    check(
      "ioa_revision_icon",
      sql`${t.icon} in ('blocks','book','compass','music','cloud','orbit')`,
    ),
    uniqueIndex("ioa_active_idx").on(t.appId, t.environment).where(sql`${t.status} = 'active'`),
    uniqueIndex("ioa_pending_idx").on(t.appId, t.environment).where(sql`${t.status} = 'pending'`),
    index("ioa_queue_idx").on(t.status, t.createdAt),
  ],
);
// 配额绑定应用主体和环境，同一主体更新客户端无需重新申请。
export const quotas = pgTable(
  "ioa_quota",
  {
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    environment: text("environment", { enum: ["test", "production"] }).notNull(),
    userId: owner(),
    perMinute: integer("per_minute"),
    version: integer("version").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.environment] }),
    check("ioa_quota_env", sql`${t.environment} in ('test','production')`),
    check("ioa_quota_limit", sql`${t.perMinute} between 1 and 600`),
    check("ioa_quota_version", sql`${t.version} > 0`),
  ],
);

export const reports = pgTable(
  "ioa_report",
  {
    id: id(),
    userId: owner(),
    revisionId: text("revision_id")
      .notNull()
      .references(() => revisions.id),
    category: text("category", { enum: ["data", "deception", "spam", "impersonation"] }).notNull(),
    status: text("status", { enum: ["pending", "investigating", "paused", "dismissed"] })
      .notNull()
      .default("pending"),
    createdAt: time(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ioa_report_open")
      .on(t.userId, t.revisionId)
      .where(sql`${t.status} in ('pending','investigating')`),
    index("ioa_report_inbox").on(t.status, t.createdAt),
    index("ioa_report_author").on(t.userId, t.createdAt),
    check("ioa_report_category", sql`${t.category} in ('data','deception','spam','impersonation')`),
    check("ioa_report_state", sql`${t.status} in ('pending','investigating','paused','dismissed')`),
  ],
);
export const events = pgTable("ioa_event", {
  id: id(),
  userId: owner(),
  target: text("target").notNull(),
  action: text("action").notNull(),
  reason: text("reason"),
  createdAt: time(),
});

export const holds = pgTable("ioa_hold", {
  userId: owner().primaryKey(),
  kind: text("kind", { enum: ["banned", "closing", "erased"] }).notNull(),
  reason: text("reason").notNull(),
  eraseAt: timestamp("erase_at", { withTimezone: true }),
  createdAt: time(),
});
export const audit = pgTable(
  "ioa_audit",
  {
    id: id(),
    actor: text("actor"),
    target: text("target"),
    action: text("action").notNull(),
    result: text("result").notNull(),
    requestId: text("request_id").notNull(),
    createdAt: time(),
  },
  (t) => [
    index("ioa_audit_time").on(t.createdAt),
    index("ioa_audit_actor").on(t.actor, t.createdAt),
  ],
);
export const usage = pgTable(
  "ioa_usage_hourly",
  {
    clientId: text("client_id").notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    action: text("action").notNull(),
    status: integer("status").notNull(),
    calls: integer("calls").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.clientId, t.hour, t.action, t.status] }),
    // 兼容旧版按应用当前负责人查询的接口。旧版回退时仍隐藏已退役客户端。
    pgPolicy("ioa_usage_active", {
      using: sql`exists (select 1 from ioa_revision r join ioa_app a on a.id = r.app_id
        where r.client_id = ioa_usage_hourly.client_id and r.status = 'active' and not a.paused)`,
    }),
  ],
).enableRLS();
// 只保留收件地址和外部邮件编号的带密钥摘要。回调、发信回执可以任意顺序到达。
export const mailFeedback = pgTable(
  "ioa_mail_feedback",
  {
    route: text("route").notNull(),
    receipt: text("receipt").notNull(),
    recipient: text("recipient").notNull(),
    kind: text("kind").notNull(),
    eventAt: timestamp("event_at", { withTimezone: true }).notNull(),
    createdAt: time(),
  },
  (t) => [primaryKey({ columns: [t.route, t.receipt, t.recipient] })],
);
export const mailSuppression = pgTable("ioa_mail_suppression", {
  recipient: text("recipient").primaryKey(),
  reason: text("reason").notNull(),
  createdAt: time(),
});
// 限额按预留次数计算，避免并发和重启导致免费配额超用。
export const mailAttempts = pgTable(
  "ioa_mail_attempt",
  {
    id: id(),
    route: text("route").notNull(),
    outcome: text("outcome").notNull(),
    jobId: text("job_id"),
    recipient: text("recipient"),
    domainGroup: text("domain_group"),
    transport: text("transport"),
    receipt: text("receipt"),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }),
    createdAt: time(),
  },
  (t) => [
    index("ioa_mail_attempt_time").on(t.route, t.createdAt),
    index("ioa_mail_attempt_match").on(t.route, t.recipient, t.receipt),
  ],
);
export const outbox = pgTable(
  "ioa_outbox",
  {
    id: id(),
    kind: text("kind").notNull(),
    envelope: text("envelope"),
    retryRoute: text("retry_route"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    state: text("state").notNull().default("pending"),
    due: timestamp("due", { withTimezone: true }).notNull().defaultNow(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
    createdAt: time(),
  },
  (t) => [index("ioa_outbox_due").on(t.state, t.due)],
);
export const challenges = pgTable("ioa_challenge", {
  mailId: text("mail_id"),
  address: text("address").primaryKey(),
  digest: text("digest").notNull(),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
});

const appRef = () =>
  text("app_id")
    .notNull()
    .references(() => apps.id);
const deadline = () => timestamp("expires", { withTimezone: true }).notNull();

// 成员与测试账号分开管理，接受转交后原有协作关系全部结束。
export const collaborators = pgTable(
  "ioa_collaborator",
  {
    appId: appRef(),
    userId: owner(),
    role: text("role", { enum: ["viewer", "editor"] }).notNull(),
    createdAt: time(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.userId] })],
);
export const transfers = pgTable("ioa_transfer", {
  id: id(),
  appId: appRef().unique(),
  userId: owner(),
  from: text("previous_owner")
    .notNull()
    .references(() => user.id),
  expires: deadline(),
  createdAt: time(),
});
export const externalLinks = pgTable(
  "ioa_external_link",
  {
    id: id(),
    userId: owner(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    createdAt: time(),
  },
  (t) => [
    uniqueIndex("ioa_external_identity").on(t.issuer, t.subject),
    uniqueIndex("ioa_external_owner").on(t.issuer, t.userId),
  ],
);
export const subscriptions = pgTable("ioa_subscription", {
  id: id(),
  appId: appRef().unique(),
  endpoint: text("endpoint").notNull(),
  createdAt: time(),
});
export const deliveries = pgTable(
  "ioa_delivery",
  {
    id: id(),
    subscription: text("subscription")
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    state: text("state").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    status: integer("status"),
    due: timestamp("due", { withTimezone: true }).defaultNow().notNull(),
    createdAt: time(),
  },
  (t) => [index("ioa_delivery_due").on(t.state, t.due)],
);

// 部署开关限定最大开放范围。管理员只能暂停或恢复已获授权的范围。
export const launchPolicy = pgTable(
  "ioa_launch_policy",
  {
    id: text("id").primaryKey(),
    paused: boolean("paused").notNull().default(false),
    hourly: integer("hourly").notNull().default(30),
    daily: integer("daily").notNull().default(120),
    footer: text("footer").notNull().default(""),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    check(
      "ioa_launch_bounds",
      sql`${t.id}='site' and ${t.hourly} between 1 and 200 and ${t.daily} between ${t.hourly} and 500`,
    ),
  ],
);
