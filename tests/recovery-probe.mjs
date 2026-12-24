import { strict as assert } from "node:assert";

// 一次性测试凭据只经标准输入传递。
const { access, revoked, cookie, keys } = await Bun.stdin.json();
const fetchLocal = (path, headers = {}) =>
  fetch(`http://127.0.0.1:3000${path}`, { headers, signal: AbortSignal.timeout(3000) });
for (let n = 0; n < 40; n++) {
  if ((await fetchLocal("/health/ready").catch(() => null))?.ok) break;
  await Bun.sleep(250);
}
const saved = await fetchLocal("/api/auth/jwks");
assert(saved.ok && JSON.stringify(await saved.json()) === JSON.stringify(keys));
for (const [token, status] of [
  [access, 200],
  [revoked, 401],
]) {
  const r = await fetchLocal("/open/v1/me", { Authorization: `Bearer ${token}` });
  assert.equal(r.status, status);
}
const read = async (path) => {
  const r = await fetchLocal(`/api/v1/${path}`, { cookie });
  assert.equal(r.status, 200, path);
  return r.json();
};
assert.equal((await read("external")).rows.length, 1);
const team = await read("team");
assert.equal(team.shared[0].role, "viewer");
assert.equal(team.incoming.length, 1);
console.log(
  "PASS cold API, JWKS, session, external identity, collaboration, pending transfer, live and revoked grants",
);
