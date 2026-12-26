import type { RedisClient } from "bun";
import { sql } from "drizzle-orm";
import { db } from "../../packages/auth/auth";
import { defaultPolicy, gateFailure, validPolicy } from "../../packages/auth/launch";
import type { LoginFailure } from "../../packages/auth/login-failure";
import { Problem } from "../../packages/auth/review";
import { origin, production } from "../../packages/config";
import { record } from "../../packages/db/identity";
import { launchPolicy } from "../../packages/db/platform";
import { noteLogin } from "./login-failure";

const siteKey = process.env.IOA_TURNSTILE_SITE_KEY || "";
const secret = process.env.IOA_TURNSTILE_SECRET || "";
if (
  Boolean(siteKey) !== Boolean(secret) ||
  (production && process.env.IOA_REGISTRATION === "public" && !secret)
)
  throw new Error("Turnstile credentials required");

function socialEnabled(provider: "GITHUB" | "GOOGLE" | "DISCORD" | "TELEGRAM") {
  const prefix = `IOA_${provider}_CLIENT_`;
  const id = process.env[`${prefix}ID`] ?? "";
  const credential = process.env[`${prefix}SECRET`] ?? "";
  if (Boolean(id) !== Boolean(credential) || id !== id.trim() || credential !== credential.trim())
    throw new Error(`Invalid ${provider} client credentials`);
  return Boolean(id);
}

export const settings = {
  siteKey,
  operator: process.env.IOA_OPERATOR_NAME || "",
  support: process.env.IOA_SUPPORT_EMAIL || "",
  github: socialEnabled("GITHUB"),
  google: socialEnabled("GOOGLE"),
  discord: socialEnabled("DISCORD"),
  telegram: socialEnabled("TELEGRAM"),
};
export async function challenge(
  token: unknown,
  action: "register" | "recover" | "login",
  req?: Request,
) {
  if (!secret) return;
  function reject(reason: LoginFailure["reason"], unavailable = false): never {
    if (req && action === "login") noteLogin(req, { reason });
    if (unavailable) throw new Problem("challenge_unavailable", 503);
    throw new Problem("challenge_required", 403);
  }
  if (token == null || token === "") reject("challenge_missing");
  if (typeof token !== "string" || !token || token.length > 2048) reject("challenge_invalid");
  let reason: LoginFailure["reason"] | null;
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({ secret, response: token }),
    });
    reason = response.ok
      ? gateFailure(await response.json(), action, new URL(origin).hostname)
      : "challenge_unavailable";
  } catch {
    reject("challenge_unavailable", true);
  }
  if (reason) reject(reason);
}
export async function policy() {
  const [row] = await db.select().from(launchPolicy).limit(1);
  return row ?? defaultPolicy;
}
export async function temporaryPause(cache: RedisClient) {
  return Number(await cache.send("TTL", ["ioa:signup:pause"])) > 0;
}
export async function updatePolicy(uid: string, b: Record<string, unknown>, requestId?: string) {
  if (!validPolicy(b)) throw new Problem("invalid_input");
  const { paused, hourly, daily, footer, version } = b;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(198527,1)`);
    const [saved] = await tx.select().from(launchPolicy).limit(1);
    if ((saved?.version ?? 0) !== version) throw new Problem("stale_request", 409);
    const values = { paused, hourly, daily, footer, version: version + 1 };
    await tx
      .insert(launchPolicy)
      .values({ id: "site", ...values })
      .onConflictDoUpdate({ target: launchPolicy.id, set: values });
    await record(
      tx,
      paused ? "registration.pause" : "registration.configure",
      uid,
      String(version + 1),
      "ok",
      requestId,
    );
    return values;
  });
}
export async function statusSnapshot(cache: RedisClient) {
  const h = await cache.send("PING", []).catch(() => null);
  const { rows } = await db.execute<{
    worker: boolean;
    mail: boolean;
  }>(sql`select exists(select from ioa_service_pulse where name='worker' and seen_at>now()-interval '60 seconds') as worker,
 not exists(select from ioa_outbox where expires>now() and ((state='pending' and due<now()-interval '5 minutes') or state in ('failed','uncertain','rejected'))) as mail`);
  const worker = rows[0]?.worker === true;
  return {
    identity: h === "PONG",
    worker,
    mail: worker && rows[0]?.mail === true && process.env.IOA_MAIL_MODE !== "disabled",
    at: Date.now(),
  };
}
