import type { RedisClient } from "bun";
import { and, eq } from "drizzle-orm";
import { auth, db } from "../../packages/auth/auth";
import { field, hash, Problem } from "../../packages/auth/review";
import { origin, resource } from "../../packages/config";
import { record } from "../../packages/db/identity";
import { apps } from "../../packages/db/platform";
import { oauthConsent } from "../../packages/db/schema";
import { binding, eligible } from "./provider";

export async function deviceDecision(
  s: typeof auth.$Infer.Session,
  headers: Headers,
  cache: RedisClient,
  action: string,
  data: Record<string, unknown>,
) {
  const code = field(data.code, 32).toUpperCase();
  if (!["inspect", "approve", "deny"].includes(action) || !/^[A-Z0-9-]{6,32}$/.test(code))
    throw new Problem("invalid_device");
  const call = async (path: string, body?: object) => {
    const h = new Headers({
      cookie: headers.get("cookie") ?? "",
      origin,
      "content-type": "application/json",
      "x-ioa-peer": headers.get("x-ioa-peer") ?? "local",
    });
    const result = await auth.handler(
      new Request(`${origin}/api/auth/device${path}`, {
        headers: h,
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    if (result.status === 429) throw new Problem("rate_limited", 429);
    if (!result.ok) throw new Problem("invalid_device");
    return result.json();
  };
  const marker = `ioa:device-review:${hash(`${s.session.id}|${code}`)}`;
  // 每次核对只调用一次 Provider 的认领接口。确认时由 Provider 校验领取人、有效期和状态。
  const saved = action === "inspect" ? null : await cache.send("GETDEL", [marker]);
  if (action !== "inspect" && !saved) throw new Problem("invalid_device", 409);
  const info = saved
    ? JSON.parse(String(saved))
    : await call(`?user_code=${encodeURIComponent(code)}`);
  if (!info.client_id || info.status !== "pending" || typeof info.scope !== "string")
    throw new Problem("invalid_device");
  const b = await binding(info.client_id);
  if (b?.version.kind !== "device" || !(await eligible(b, s.user.id)))
    throw new Problem("forbidden", 403);
  const scopes: string[] = info.scope.split(" ");
  if (!scopes.every((v) => b.version.scopes.includes(v))) throw new Problem("invalid_scope");
  if (action === "inspect") {
    await cache.send("SET", [
      marker,
      JSON.stringify({ client_id: info.client_id, scope: info.scope, status: info.status }),
      "EX",
      "300",
    ]);
    return {
      name: b.app.name,
      icon: b.version.icon,
      publisher: b.publisher,
      environment: b.version.environment,
      scopes,
      homepage: b.version.homepage,
      privacy: b.version.privacy,
      purpose: b.version.purpose,
    };
  }
  return db.transaction(async (tx) => {
    await tx.select().from(apps).where(eq(apps.id, b.app.id)).for("update");
    const live = await binding(info.client_id);
    if (!live || !(await eligible(live, s.user.id))) throw new Problem("forbidden", 403);
    if (action === "approve") {
      // OAuth Provider 负责消费设备码和签名。平台另外记录用户可撤销的授权。
      const [prior] = await tx
        .select()
        .from(oauthConsent)
        .where(and(eq(oauthConsent.clientId, info.client_id), eq(oauthConsent.userId, s.user.id)))
        .for("update");
      const now = new Date();
      if (prior) {
        await tx
          .update(oauthConsent)
          .set({
            id: prior.scopes.every((scope) => scopes.includes(scope))
              ? prior.id
              : crypto.randomUUID(),
            scopes,
            updatedAt: now,
          })
          .where(eq(oauthConsent.id, prior.id));
      } else
        await tx.insert(oauthConsent).values({
          id: crypto.randomUUID(),
          clientId: info.client_id,
          userId: s.user.id,
          scopes,
          resources: [resource],
          createdAt: now,
          updatedAt: now,
        });
    }
    await record(tx, `device.${action}`, s.user.id, b.app.id);
    await call(`/${action}`, { userCode: code });
    return { ok: true };
  });
}
