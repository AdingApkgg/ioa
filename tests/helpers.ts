import { strict as assert } from "node:assert";
import { generate } from "otplib";
import type { Page } from "playwright";
import { hash } from "../packages/auth/review";
import { origin } from "../packages/config";

export async function compose(...args: string[]) {
  const op = Bun.spawn(["timeout", "35", "docker", "compose", ...args], {
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, exit] = await Promise.all([
    new Response(op.stdout).text(),
    new Response(op.stderr).text(),
    op.exited,
  ]);
  if (exit !== 0) throw new Error(`compose ${args[0]} failed: ${exit} (${err.length} bytes)`);
  return out;
}
export async function inbox(address: string, kind: string) {
  const result = await compose(
    "exec",
    "-T",
    "worker",
    "sh",
    "-ec",
    'for i in $(seq 1 90); do if [ -s "$1" ]; then exec cat "$1"; fi; sleep 0.2; done; exit 1',
    "inbox",
    `/tmp/letter-${hash(address)}-${kind}`,
  );
  if (!result.trim()) throw new Error(`empty inbox stdout: ${kind}`);
  return result;
}
export const totp = (uri: string) =>
  generate({ secret: new URL(uri).searchParams.get("secret") ?? "" });
export async function enroll(p: Page, password: string) {
  const post = (path: string, data: object) =>
    p.request.post(`${origin}/api/auth/two-factor/${path}`, { headers: { Origin: origin }, data });
  const res = await post("enable", { password });
  assert.equal(res.status(), 200);
  const data = await res.json();
  assert(data.totpURI && data.backupCodes.length > 1);
  assert.equal((await post("verify-totp", { code: await totp(data.totpURI) })).status(), 200);
  return data;
}
