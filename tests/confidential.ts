import { strict as assert } from "node:assert";
import { eq } from "drizzle-orm";
import { develop, review, snapshot } from "../apps/api/management";
import { auth, db } from "../packages/auth/auth";
import { Problem, proof } from "../packages/auth/review";
import { oauthClient } from "../packages/db/schema";

// 域名保留在 .test，仅替换 DNS 答复，审批、签发和密钥交付均走实际服务。
export async function confidential(reviewerHeaders: Headers, ownerHeaders: Headers) {
  const reviewer = await auth.api.getSession({ headers: reviewerHeaders });
  const owner = await auth.api.getSession({ headers: ownerHeaders });
  assert(owner && reviewer);
  const created = await develop(owner, "apps", { name: "Web 验证应用" });
  assert("id" in created && created.id);
  const appId = created.id;
  const form = {
    appId,
    kind: "web",
    scopes: ["openid", "account:read"],
    callback: "https://client.test/return",
    homepage: "https://client.test",
    privacy: "https://client.test/privacy",
    purpose: "读取当前账号摘要",
  };
  const draft = async (environment: string) => {
    const version = await develop(owner, "revisions", { ...form, environment });
    assert("digest" in version && version.id);
    return { appId, id: version.id, digest: version.digest };
  };
  const production = await draft("production");
  const error = (code: string) => (e: unknown) => e instanceof Problem && e.message === code;
  await assert.rejects(
    develop(owner, "submit", production, async () => [["wrong"]]),
    error("domain_unverified"),
  );
  const verified = async (record: string) => {
    assert.equal(record, "_ioa.client.test");
    return [[proof(appId, "client.test")]];
  };
  await develop(owner, "submit", production, verified);
  await assert.rejects(
    develop(owner, "submit", await draft("test"), verified),
    error("callback_conflict"),
  );
  const decision = { ...production, reason: "验证域名与密钥交付", decision: "approve" };
  await assert.rejects(review(owner, ownerHeaders, "reviews", decision), error("not_found"));
  await review(reviewer, reviewerHeaders, "reviews", decision);
  const v = (await snapshot(reviewer, true)).versions.find((v) => v.id === production.id);
  assert(v?.clientId && !("envelope" in v));
  await assert.rejects(develop(reviewer, "claim", production), error("forbidden"));
  const deliveries = await Promise.allSettled([
    develop(owner, "claim", production),
    develop(owner, "claim", production),
  ]);
  assert.equal(deliveries.filter((d) => d.status === "fulfilled").length, 1);
  const delivery = deliveries.find((d) => d.status === "fulfilled");
  assert(delivery && "secret" in delivery.value && delivery.value.secret);
  const [client] = await db.select().from(oauthClient).where(eq(oauthClient.clientId, v.clientId));
  assert(client?.clientSecret && client.clientSecret !== delivery.value.secret);
  const replacement = await draft("production");
  await develop(owner, "submit", replacement, verified);
  await review(reviewer, reviewerHeaders, "reviews", { ...decision, ...replacement });
  const [old] = await db.select().from(oauthClient).where(eq(oauthClient.clientId, v.clientId));
  assert(old?.disabled);
  console.log(
    "PASS Web DNS fixture, callback isolation, no self-review, concurrent one-time secret delivery and old client retired",
  );
}
