import { and, desc, eq, gt, inArray } from "drizzle-orm";
import { type auth, db, staffRole } from "../../packages/auth/auth";
import { email, field, Problem } from "../../packages/auth/review";
import { allowedEndpoint, publish, signingKey } from "../../packages/db/hooks";
import { record } from "../../packages/db/identity";
import {
  apps,
  collaborators,
  deliveries,
  holds,
  revisions,
  subscriptions,
  transfers,
} from "../../packages/db/platform";
import { user } from "../../packages/db/schema";
import { effectiveDevelopers } from "./developers";
import { retireAccess } from "./management";

type Session = typeof auth.$Infer.Session;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function teamOverview(s: Session) {
  const uid = s.user.id;
  const members = await db
    .select({ appId: apps.id, id: user.id, email: user.email, role: collaborators.role })
    .from(collaborators)
    .innerJoin(user, eq(user.id, collaborators.userId))
    .innerJoin(apps, eq(apps.id, collaborators.appId))
    .where(eq(apps.userId, uid));
  const shared = await db
    .select({ id: apps.id, name: apps.name, paused: apps.paused, role: collaborators.role })
    .from(collaborators)
    .innerJoin(apps, eq(apps.id, collaborators.appId))
    .where(eq(collaborators.userId, uid));
  const versions = shared.length
    ? await db
        .select({
          appId: revisions.appId,
          environment: revisions.environment,
          kind: revisions.kind,
          status: revisions.status,
          icon: revisions.icon,
          scopes: revisions.scopes,
          callback: revisions.callback,
        })
        .from(revisions)
        .where(
          inArray(
            revisions.appId,
            shared.map((a) => a.id),
          ),
        )
        .orderBy(desc(revisions.createdAt))
    : [];
  const incoming = await db
    .select({
      id: transfers.id,
      appId: apps.id,
      name: apps.name,
      from: effectiveDevelopers.publisher,
      expires: transfers.expires,
    })
    .from(transfers)
    .innerJoin(apps, eq(apps.id, transfers.appId))
    .innerJoin(effectiveDevelopers, eq(effectiveDevelopers.userId, apps.userId))
    .where(and(eq(transfers.userId, uid), gt(transfers.expires, new Date())));
  const outgoing = await db
    .select({
      id: transfers.id,
      appId: transfers.appId,
      email: user.email,
      expires: transfers.expires,
    })
    .from(transfers)
    .innerJoin(user, eq(user.id, transfers.userId))
    .where(and(eq(transfers.from, uid), gt(transfers.expires, new Date())));
  const hooks = await db
    .select({ appId: apps.id, endpoint: subscriptions.endpoint })
    .from(subscriptions)
    .innerJoin(apps, eq(subscriptions.appId, apps.id))
    .where(eq(apps.userId, uid));
  const attempts = await db
    .select({
      appId: apps.id,
      id: deliveries.id,
      event: deliveries.event,
      status: deliveries.status,
      attempts: deliveries.attempts,
      state: deliveries.state,
    })
    .from(deliveries)
    .innerJoin(subscriptions, eq(subscriptions.id, deliveries.subscription))
    .innerJoin(apps, eq(apps.id, subscriptions.appId))
    .where(eq(apps.userId, uid))
    .orderBy(desc(deliveries.createdAt))
    .limit(30);
  return { members, shared, versions, incoming, outgoing, hooks, attempts };
}
async function approved(tx: Tx, uid: string) {
  const [dev] = await tx
    .select()
    .from(effectiveDevelopers)
    .where(eq(effectiveDevelopers.userId, uid));
  const [blocked] = await tx.select().from(holds).where(eq(holds.userId, uid));
  if (!dev || blocked) throw new Problem("not_eligible", 403);
}
export async function teamAction(s: Session, action: string, data: Record<string, unknown>) {
  const id = field(data.appId),
    uid = s.user.id;
  return db.transaction(async (tx) => {
    const [app] = await tx.select().from(apps).where(eq(apps.id, id)).for("update");
    if (!app || app.archivedAt || (action !== "accept" && app.userId !== uid))
      throw new Problem("not_found", 404);
    const logged = async (target?: string) => {
      await record(tx, `team.${action}`, uid, target ?? id);
      return { ok: true };
    };
    if (action === "remove") {
      const [old] = await tx
        .delete(collaborators)
        .where(and(eq(collaborators.appId, id), eq(collaborators.userId, field(data.id))))
        .returning();
      if (!old) throw new Problem("not_found", 404);
      return logged(`${id}/${old.userId}`);
    }
    if (action === "unsubscribe") {
      await tx.delete(subscriptions).where(eq(subscriptions.appId, id));
      return logged();
    }
    if (action === "cancel") {
      const [old] = await tx
        .delete(transfers)
        .where(and(eq(transfers.appId, id), eq(transfers.id, field(data.id))))
        .returning();
      if (!old) throw new Problem("stale_request", 409);
      return logged();
    }
    if (app.paused) throw new Problem("forbidden", 403);
    await approved(tx, app.userId);
    if (action === "invite" || action === "offer") {
      const [member] = await tx
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.email, email(data.email)), eq(user.emailVerified, true)))
        .for("update");
      if (!member || member.id === uid) throw new Problem("not_eligible", 403);
      await approved(tx, member.id);
      const staff = await staffRole(member.id, tx);
      if (staff) throw new Problem("not_eligible", 403);
      if (action === "offer") {
        await tx.delete(transfers).where(eq(transfers.appId, id));
        await tx.insert(transfers).values({
          userId: member.id,
          from: uid,
          appId: id,
          expires: new Date(Date.now() + 86400000),
        });
      } else {
        const role = data.role;
        if (role !== "viewer" && role !== "editor") throw new Problem("invalid_input");
        await tx
          .insert(collaborators)
          .values({ appId: id, userId: member.id, role })
          .onConflictDoUpdate({
            target: [collaborators.appId, collaborators.userId],
            set: { role },
          });
      }
      return logged(`${id}/${member.id}`);
    }
    if (action === "accept") {
      const [offer] = await tx
        .delete(transfers)
        .where(
          and(
            eq(transfers.id, field(data.id)),
            eq(transfers.appId, id),
            eq(transfers.from, app.userId),
            eq(transfers.userId, uid),
            gt(transfers.expires, new Date()),
          ),
        )
        .returning();
      if (!offer) throw new Problem("stale_request", 409);
      await tx.select().from(user).where(eq(user.id, uid)).for("update");
      await approved(tx, uid);
      const staff = await staffRole(uid, tx);
      if (staff) throw new Problem("not_eligible", 403);
      // 撤销旧主体的一切接入能力。新主体须重新提审，禁止继承已发密钥。
      await retireAccess(tx, id);
      await tx.update(apps).set({ userId: uid }).where(eq(apps.id, id));
      return logged(`${id}/${app.userId}`);
    }
    if (action === "subscribe") {
      const [v] = await tx
        .select()
        .from(revisions)
        .where(
          and(
            eq(revisions.appId, id),
            eq(revisions.environment, "production"),
            eq(revisions.status, "active"),
          ),
        );
      const endpoint = field(data.endpoint, 512);
      if (!v || !allowedEndpoint(endpoint, v.homepage)) throw new Problem("untrusted_hook", 403);
      await tx.delete(subscriptions).where(eq(subscriptions.appId, id));
      const sub = crypto.randomUUID();
      await tx.insert(subscriptions).values({ id: sub, appId: id, endpoint });
      await publish(tx, id, "subscription.ready");
      await logged();
      return { secret: signingKey(sub) };
    }
    if (action === "retry") {
      const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.appId, id));
      if (!sub) throw new Problem("not_found", 404);
      const [job] = await tx
        .update(deliveries)
        .set({ attempts: 0, due: new Date(), state: "pending" })
        .where(
          and(
            eq(deliveries.id, field(data.id)),
            eq(deliveries.subscription, sub.id),
            eq(deliveries.state, "failed"),
          ),
        )
        .returning();
      if (!job) throw new Problem("stale_request", 409);
      return logged(job.id);
    }
    throw new Problem("not_found", 404);
  });
}
