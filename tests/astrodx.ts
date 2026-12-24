import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { demo, origin, production, required } from "../packages/config";

const runner =
  "oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895";
const random = () => randomBytes(32).toString("hex");
export async function community(user: Page, client: string, secret: string) {
  const dir = resolve(required("IOA_COMMUNITY_DIR"));
  assert(
    !production &&
      process.env.IOA_P4 === "1" &&
      /^ioap0[a-f0-9]{10}$/.test(required("COMPOSE_PROJECT_NAME")),
  );
  assert(
    !dir.includes(",") && (await Bun.file(`${dir}/apps/community/build/server/index.js`).exists()),
  );
  assert(
    !(await Bun.file(`${dir}/apps/community/.env`).exists()) &&
      !(await Bun.file(`${dir}/.env`).exists()),
  );
  const project = `ioaad${random().slice(0, 12)}`;
  const live: string[] = [];
  const localOnly = (url: URL) => ![origin, demo].includes(url.origin);
  const env: Record<string, string> = {
    PATH: required("PATH"),
    HOME: required("HOME"),
    NO_PROXY: "*",
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: new URL(demo).port,
    PUBLIC_ORIGIN: demo,
    POSTGRES_PASSWORD: random(),
    BETTER_AUTH_SECRET: random(),
    QQ_CODE_HMAC_KEY: random(),
    QQ_SENDER: "console",
    GOOGLE_CLIENT_ID: "unused",
    GOOGLE_CLIENT_SECRET: "unused",
    TURNSTILE_SITE_KEY: "unused",
    TURNSTILE_SECRET_KEY: "unused",
    IOA_ISSUER: `${origin}/api/auth`,
    IOA_CLIENT_ID: client,
    IOA_CLIENT_SECRET: secret,
    BETTER_AUTH_TELEMETRY: "0",
  };
  const docker = async (...args: string[]) => {
    const p = Bun.spawn(["timeout", "35", "docker", ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, status] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    if (status !== 0) throw Error(`AstroDX docker ${args[0]} exit ${status} (${err.length} bytes)`);
    return out.trim();
  };
  const start = async (name: string, ...args: string[]) => {
    const id = await docker(
      "run",
      "--pull=never",
      "-d",
      "--name",
      project + name,
      "--memory=1g",
      "--cpus=2",
      ...args,
    );
    assert(/^[0-9a-f]{64}$/.test(id));
    live.push(id);
    return id;
  };
  const mapped = async (id: string, n: string) => {
    const value = await docker("port", id, n);
    assert(/^127\.0\.0\.1:\d+$/.test(value));
    return value;
  };
  await user.route(localOnly, (route) => route.abort());
  try {
    const pg = await start(
      "pg",
      "-p",
      "127.0.0.1::5432",
      "--tmpfs",
      "/var/lib/postgresql:size=512m",
      "-e",
      "POSTGRES_PASSWORD",
      "postgres:18.6-alpine",
    );
    const redis = await start(
      "cache",
      "-p",
      "127.0.0.1::6379",
      "--tmpfs",
      "/data",
      "-e",
      "POSTGRES_PASSWORD",
      "valkey/valkey:9-alpine",
      "sh",
      "-ec",
      'echo "requirepass $POSTGRES_PASSWORD" | valkey-server - --save "" --appendonly no',
    );
    env.DATABASE_URL = `postgres://postgres:${env.POSTGRES_PASSWORD}@${await mapped(pg, "5432")}/postgres`;
    env.REDIS_URL = `redis://:${env.POSTGRES_PASSWORD}@${await mapped(redis, "6379")}`;
    const cfg = Object.keys(env)
      .filter((k) => !["PATH", "HOME", "POSTGRES_PASSWORD"].includes(k))
      .flatMap((k) => ["-e", k]);
    const server = await start(
      "web",
      "--network",
      "host",
      "--user",
      `${process.getuid?.()}:${process.getgid?.()}`,
      "--read-only",
      "--tmpfs",
      "/tmp:mode=1777,size=64m",
      "--mount",
      `type=bind,src=${dir},dst=/repo,readonly`,
      "-w",
      "/repo/apps/community",
      ...cfg,
      "--entrypoint",
      "sh",
      runner,
      "-ec",
      "sleep 3; bun run db:migrate; exec bun ./build/server/index.js",
    );
    let ready = false;
    // 冷启动包括空库迁移与社区构建首次加载。只有实际登录选项返回 iOA 才算就绪。
    const deadline = Date.now() + 90000;
    let readiness = "offline";
    while (Date.now() < deadline) {
      await Bun.sleep(500);
      const r = await fetch(`${demo}/api/v1/login-options`, {
        signal: AbortSignal.timeout(1000),
      }).catch(() => null);
      readiness = r ? String(r.status) : "offline";
      if (r?.ok && (await r.json()).ioa) {
        ready = true;
        break;
      }
    }
    if (!ready) {
      const output = await docker("logs", "--tail", "20", server);
      console.log(
        "Community readiness",
        readiness,
        output
          .split("\n")
          .filter(
            (s) =>
              /migrations_applied|^error:|^TypeError:|^Error:|invalid/i.test(s) &&
              !s.includes("://"),
          )
          .map((s) => s.slice(0, 90)),
      );
      throw Error("Community not ready");
    }
    const sql = (statement: string) =>
      docker(
        "exec",
        pg,
        "psql",
        "-U",
        "postgres",
        "-XAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        statement,
      );
    const button = (name: string) => user.getByRole("button", { name, exact: true });
    const me = async () => {
      const r = await user.request.get(`${demo}/api/v1/me`);
      assert.equal(r.status(), 200);
      return r.json();
    };
    const enter = async () => {
      await user.goto(`${demo}/login?next=/settings/account`);
      await button("用 iOA 登录").waitFor();
      assert(await button("用 Google 登录").isVisible());
      await user.screenshot({ path: ".p4/community.png" });
      await button("用 iOA 登录").click();
      await button("允许访问").waitFor();
    };
    const startAuth = async (intent: string, next: string) =>
      user.request.post(`${demo}/api/auth/ioa/start`, {
        headers: { Origin: demo },
        data: { intent, next, onboarding: "/onboarding", error: "/login" },
      });
    assert.equal((await startAuth("link", "/settings/account")).status(), 403);
    assert.equal((await startAuth("login", "//other.example")).status(), 400);
    await enter();
    await button("拒绝").click();
    await user.waitForURL(
      (u) => u.origin === demo && u.searchParams.get("error") === "access_denied",
    );
    assert.equal((await user.request.get(`${demo}/api/v1/me`)).status(), 401);
    assert.equal(await sql('select count(*) from "user"'), "0");
    await enter();
    await user.screenshot({ path: ".p4/consent.png", fullPage: true });
    const callback = user.waitForRequest((r) =>
      r.url().startsWith(`${demo}/api/auth/ioa/callback?`),
    );
    await button("允许访问").click();
    await user.waitForURL((u) => u.origin === demo && u.pathname === "/onboarding");
    const first = await me();
    assert(first.id);
    const replay = await user.request.get((await callback).url(), { maxRedirects: 0 });
    assert.equal(
      new URL(replay.headers().location ?? "", demo).searchParams.get("error"),
      "ioa_failed",
    );
    const logins = async () =>
      (await (await user.request.get(`${demo}/api/v1/me/logins`)).json()).accounts;
    const linked = await logins();
    assert.equal(linked[0].provider, "ioa");
    const unlink = () =>
      user.request.post(`${demo}/api/auth/unlink-account`, {
        headers: { Origin: demo },
        data: { accountId: linked[0].id },
      });
    assert(!(await unlink()).ok());
    const signout = await user.request.post(`${demo}/api/auth/sign-out`, {
      headers: { Origin: demo },
      data: {},
    });
    assert(signout.ok());
    await enter();
    await button("允许访问").click();
    await user.waitForURL((u) => u.origin === demo && u.pathname === "/settings/account");
    assert.equal((await me()).id, first.id);
    assert.equal(
      await sql(
        "select count(*) from account where provider_id='ioa' and id_token is null and access_token is null and refresh_token is null",
      ),
      "1",
    );
    // 临时库加入第二种登录方式，检查已登录的社区账号可以主动解绑并重新关联。
    await sql(
      `insert into account(provider_id,account_id,user_id) select 'qq','100001',id from "user"`,
    );
    assert((await unlink()).ok());
    assert.equal((await logins()).length, 1);
    await user.reload();
    await button("绑定 iOA").click();
    await button("允许访问").click();
    await user.waitForURL((u) => u.origin === demo && u.pathname === "/settings/account");
    assert.equal((await me()).id, first.id);
    assert.equal((await logins()).length, 2);
    await user.locator("li").filter({ hasText: "iOA" }).first().waitFor();
    await user.screenshot({ path: ".p4/linked.png", fullPage: true });
    assert.equal(await sql('select count(*) from "user"'), "1");
    console.log(
      "PASS AstroDX real community build, deny, onboard, repeat login, replay denied, last method guard, unlink and link, no stored tokens",
    );
  } finally {
    await user.unroute(localOnly);
    if (live.length) await docker("rm", "-f", "-v", ...live.reverse());
  }
}
