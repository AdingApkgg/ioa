// 仅允许一次性 Compose 固件和本机回环地址。按计划到达率调度，过载丢弃也记失败。
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { callback, origin, production, required, resource } from "../packages/config";

assert(!production && process.env.IOA_BENCH === "1" && /^http:\/\/localhost:\d+$/.test(origin));
const duration = Number(process.env.LOAD_SECONDS ?? 1800);
assert(Number.isInteger(duration) && duration >= 5 && duration <= 1800);
const issuer = `${origin}/api/auth`;
const ids = [required("CLIENT_ID"), required("OTHER_ID")];
const rnd = () => randomBytes(32).toString("base64url");
const json = { "Content-Type": "application/json", Origin: origin };
async function call(path: string, opts: RequestInit = {}, redirect = false) {
  const r = await fetch(issuer + path, {
    ...opts,
    redirect: "manual",
    signal: AbortSignal.timeout(4000),
  });
  if (redirect ? ![302, 303, 307].includes(r.status) : !r.ok)
    throw new Error(`${path}:${r.status}`);
  return r;
}
async function login(i: number) {
  const r = await call("/sign-in/email", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ email: `load${i}@example.com`, password: required("DEMO_PASSWORD") }),
  });
  const cookie = r.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
  await r.arrayBuffer();
  assert(cookie);
  return cookie;
}
async function exchange(fields: Record<string, string>) {
  const r = await call("/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({ ...fields, resource }),
  });
  const data = await r.json();
  assert(data.access_token && data.refresh_token);
  return data.refresh_token as string;
}
async function authorize(cookie: string, client: string) {
  const verifier = rnd();
  const state = rnd();
  const q = new URLSearchParams({
    client_id: client,
    resource,
    redirect_uri: callback,
    nonce: rnd(),
    state,
    response_type: "code",
    scope: "openid profile account:read offline_access",
    prompt: "consent",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const r = await call(`/oauth2/authorize?${q}`, { headers: { cookie } }, true);
  const redirect = new URL(r.headers.get("location") ?? "", origin);
  await r.arrayBuffer();
  assert(redirect.pathname === "/consent");
  const confirm = await call("/oauth2/consent", {
    method: "POST",
    headers: { cookie, ...json },
    body: JSON.stringify({ accept: true, oauth_query: redirect.search.slice(1) }),
  });
  const result = await confirm.json();
  const dest = new URL(result.redirect_uri ?? result.url ?? result.redirectURI);
  assert(dest.searchParams.get("state") === state);
  const code = dest.searchParams.get("code");
  assert(code);
  return exchange({
    client_id: client,
    grant_type: "authorization_code",
    redirect_uri: callback,
    code,
    code_verifier: verifier,
  });
}
const actors: { client: string; cookie: string; refresh: string; busy: boolean }[] = [];
for (let i = 0; i < 24; i++)
  actors.push({ client: ids[i % 2] ?? "", cookie: await login(i), refresh: "", busy: false });
for (const actor of actors) actor.refresh = await authorize(actor.cookie, actor.client);
const jobs = {
  login: async (i: number) => {
    const index = i % 8;
    await authorize(await login(index), actors[index]?.client ?? "");
  },
  authorize: async (i: number) => {
    const actor = actors[8 + (i % 8)];
    assert(actor);
    await authorize(actor.cookie, actor.client);
  },
  refresh: async (i: number) => {
    const actor = actors[i % actors.length];
    assert(actor);
    if (actor.busy) throw new Error("rotation_busy");
    actor.busy = true;
    try {
      actor.refresh = await exchange({
        grant_type: "refresh_token",
        client_id: actor.client,
        refresh_token: actor.refresh,
      });
    } finally {
      actor.busy = false;
    }
  },
  session: async (i: number) => {
    const actor = actors[i % actors.length];
    assert(actor);
    const r = await call("/get-session", { headers: { cookie: actor.cookie } });
    assert((await r.json())?.user?.id);
  },
};
type Key = keyof typeof jobs;
const scale = Number(process.env.LOAD_SCALE ?? "1");
assert([1, 2, 3].includes(scale));
const rates = { login: 5 * scale, authorize: 10 * scale, refresh: 25 * scale, session: 60 * scale };
const groups = Object.keys(jobs) as Key[];
const samples: Record<Key, number[]> = { login: [], authorize: [], refresh: [], session: [] };
const failures: Record<string, number> = {};
let failed = 0;
const pending = new Set<Promise<void>>();
const percentile = (values: number[]) =>
  Number((values.toSorted((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1] ?? 0).toFixed(1));
function report(seconds: number) {
  console.log(
    JSON.stringify({
      seconds,
      targetPerSecond: 100 * scale,
      failed,
      failures,
      ...Object.fromEntries(
        groups.map((k) => [k, { ok: samples[k].length, p95: percentile(samples[k]) }]),
      ),
    }),
  );
}
const plan = groups
  .flatMap((k) =>
    Array.from({ length: rates[k] }, (_, i) => ({ k, i, offset: (1000 * i) / rates[k] })),
  )
  .sort((a, b) => a.offset - b.offset);
const start = performance.now();
for (let sec = 0; sec < duration; sec++) {
  for (const { k, i, offset } of plan) {
    const due = start + sec * 1000 + offset;
    const wait = due - performance.now();
    if (wait > 0) await Bun.sleep(wait);
    if (pending.size >= 80 || wait < -1000) {
      failed++;
      failures.overloaded = (failures.overloaded ?? 0) + 1;
      continue;
    }
    const task = jobs[k](sec * rates[k] + i)
      .then(() => {
        samples[k].push(performance.now() - due);
      })
      .catch((e) => {
        const cause =
          e instanceof Error && /^(\/[-a-z0-9/]+:\d+|rotation_busy)$/.test(e.message)
            ? e.message
            : `${k}_failed`;
        failures[cause] = (failures[cause] ?? 0) + 1;
        failed++;
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  }
  if ((sec + 1) % 60 === 0) report(sec + 1);
  if (sec > 8 && failed > (sec + 1) * 5 * scale) {
    report(sec + 1);
    throw new Error("load safety stop");
  }
}
await Promise.all(pending);
report(duration);
assert(failed < duration * scale * 0.1);
assert(
  percentile(samples.login) < 500 &&
    percentile(samples.authorize) < 200 &&
    percentile(samples.refresh) < 200 &&
    percentile(samples.session) < 100,
);
console.log("PASS mixed load");
