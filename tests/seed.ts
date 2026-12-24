import { strict as assert } from "node:assert";
import { eq } from "drizzle-orm";
import { auth, db, pool } from "../packages/auth/auth";
import { allowedScopes } from "../packages/auth/policy";
import { callback, origin, required, resource } from "../packages/config";
import { apps, developers, operators, revisions } from "../packages/db/platform";
import { oauthClient, user as users } from "../packages/db/schema";
import { confidential } from "./confidential";

async function identity(name: string, isAdmin = false) {
  const email = `${name}@example.com`;
  const password = isAdmin
    ? name === "operator-a"
      ? required("REVIEW_PASSWORD")
      : required("WEB_OWNER_PASSWORD")
    : required("DEMO_PASSWORD");
  const { user } = await auth.api.signUpEmail({ body: { name, email, password } });
  await db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id));
  if (isAdmin) await db.insert(operators).values({ userId: user.id });
  const signed = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  assert.equal(signed.status, 200);
  const cookie = signed.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const headers = new Headers({ cookie, origin });
  assert.equal((await auth.api.getSession({ headers }))?.user.id, user.id);
  return headers;
}

// 只在全新隔离库运行。管理员使用独立会话，不向运行中的 API 添加初始化路由。
try {
  assert.equal(process.env.IOA_FIXTURES, "p0-only");
  const a = await identity("operator-a", true);
  const b = await identity("operator-b", true);
  const member = await identity("traveler");
  if (process.env.IOA_P5 === "1")
    for (const role of ["ops", "auditor", "reviewer"]) await identity(`staff-${role}`);
  const create = (headers: Headers) =>
    auth.api.adminCreateOAuthClient({
      headers,
      body: {
        client_name: "Orbit Preview",
        metadata: { ioa_revision: "orbit-p0" },
        redirect_uris: [callback],
        token_endpoint_auth_method: "none",
        application_type: "native",
        grant_types: ["authorization_code", "refresh_token"],
        scope: allowedScopes.join(" "),
        resources: [resource],
      },
    });
  const denied = (e: unknown) =>
    e instanceof Error && "statusCode" in e && (e.statusCode === 401 || e.statusCode === 403);
  await assert.rejects(create(member), denied);
  const client = await create(a);
  const id = client.client_id;
  const rename = (headers: Headers, name: string) =>
    auth.api.adminUpdateOAuthClient({
      headers,
      body: { client_id: id, update: { client_name: name } },
    });
  await rename(b, "Orbit");
  await assert.rejects(rename(member, "Unapproved"), denied);
  const [saved] = await db.select().from(oauthClient).where(eq(oauthClient.clientId, id));
  assert.equal(saved?.referenceId, "ioa-platform");
  assert.equal(saved?.name, "Orbit");
  assert.deepEqual(saved?.redirectUris, [callback]);
  const owner = (await auth.api.getSession({ headers: b }))?.user.id;
  assert(owner);
  await db.insert(developers).values({
    userId: owner,
    publisher: "iOA Labs",
    contact: "operator-b@example.com",
    status: "approved",
  });
  const [app] = await db.insert(apps).values({ userId: owner, name: "Orbit" }).returning();
  assert(app);
  await db.insert(revisions).values({
    id: "orbit-p0",
    appId: app.id,
    environment: "production",
    kind: "public",
    callback,
    homepage: new URL(callback).origin,
    privacy: `${new URL(callback).origin}/privacy`,
    purpose: "验证登录、刷新和撤销流程",
    scopes: [...allowedScopes],
    digest: "fixture",
    status: "active",
    clientId: id,
  });
  if (process.env.IOA_BENCH === "1") {
    const other = await auth.api.adminCreateOAuthClient({
      headers: a,
      body: {
        client_name: "Load Calendar",
        metadata: { ioa_revision: "calendar-bench" },
        redirect_uris: [callback],
        token_endpoint_auth_method: "none",
        application_type: "native",
        grant_types: ["authorization_code", "refresh_token"],
        scope: allowedScopes.join(" "),
        resources: [resource],
      },
    });
    const [calendar] = await db
      .insert(apps)
      .values({ userId: owner, name: "Load Calendar" })
      .returning();
    assert(calendar);
    await db.insert(revisions).values({
      id: "calendar-bench",
      appId: calendar.id,
      environment: "production",
      kind: "public",
      callback,
      homepage: new URL(callback).origin,
      privacy: `${new URL(callback).origin}/privacy`,
      purpose: "隔离负载",
      scopes: [...allowedScopes],
      digest: "fixture",
      status: "active",
      clientId: other.client_id,
    });
    for (let i = 0; i < 24; i++) await identity(`load${i}`);
    console.log(`OTHER_ID=${other.client_id}`);
  }
  if (process.env.IOA_INVITE_EMAILS) await confidential(a, b);
  console.log("PASS admin A created; admin B updated; ordinary user denied twice");
  console.log(`CLIENT_ID=${id}`);
} finally {
  await pool.end();
}
