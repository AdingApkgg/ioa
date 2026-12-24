import type { SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { httpSender, receivers } from "../../apps/api/mail-http";
import { domainGroup, orderedRoutes, rank, score } from "../../apps/api/mail-quality";
import { type Budget, type Channel, channels, sendWithFailover } from "../../apps/api/mail-routes";

const env = {
  IOA_MAIL_MODE: "http",
  IOA_HTTP_PROVIDERS: "brevo, resend",
  SMTP_FROM: "notify@example.test",
  BREVO_API_KEY: "fixture-brevo",
  RESEND_API_KEY: "fixture-resend",
  BREVO_MAIL_HOURLY_LIMIT: "10",
};
const mail = { to: "alice@example.test", subject: "iOA", text: "测试" };

// 只注入本地响应，不向任何服务商建立连接。
function delivery(reply: () => Response) {
  const client = vi.fn(async (_url: string, _init: RequestInit) => reply());
  const backup = vi.fn<Channel["send"]>().mockResolvedValue({ outcome: "sent", receipt: "ok" });
  const routes: Channel[] = channels(env).map((route) => ({
    ...route,
    send: route.name === "brevo" ? httpSender("brevo", env, env.SMTP_FROM, client) : backup,
  }));
  const reserve = vi.fn<Budget["reserve"]>().mockImplementation(async (route) => ({
    id: route.name,
  }));
  const finish = vi.fn<Budget["finish"]>().mockResolvedValue(undefined);
  const job = { id: "job", retryRoute: null, expires: new Date(Date.now() + 60000) };
  return {
    client,
    backup,
    reserve,
    finish,
    run: () => sendWithFailover(routes, job, mail, { reserve, finish }),
  };
}

describe("HTTP 邮件配置", () => {
  it("按名称加载 HTTP 通道，拒绝无效或混用的配置", () => {
    expect(channels(env).map((r) => [r.name, r.transport, r.hour])).toEqual([
      ["brevo", "http", 10],
      ["resend", "http", undefined],
    ]);
    for (const value of ["", "brevo, brevo", "constructor", "resend,", "smtp"]) {
      expect(() => channels({ ...env, IOA_HTTP_PROVIDERS: value })).toThrow();
    }
    for (const value of ["0", "1.5", "-1", "1000000"]) {
      expect(() => channels({ ...env, BREVO_MAIL_HOURLY_LIMIT: value })).toThrow();
    }
    expect(() => channels({ ...env, RESEND_API_KEY: "key\r\ninjected" })).toThrow();
    expect(() => channels({ ...env, SMTP_FROM: "iOA <test@example.test>" })).toThrow();
    expect(() =>
      channels({ ...env, IOA_MAIL_MODE: "smtp", IOA_SMTP_PROVIDERS: "mailtrap" }),
    ).toThrow();
  });

  it("API 独立验回调密钥，拒绝弱密钥、跨通道和应用密钥复用", () => {
    const secret = "a".repeat(32);
    const hooks = {
      IOA_MAIL_MODE: "http",
      IOA_HTTP_PROVIDERS: "brevo,smtp2go",
      BREVO_WEBHOOK_SECRET: secret,
      SMTP2GO_WEBHOOK_TOKEN: "b".repeat(32),
    };
    expect([...receivers(hooks).keys()]).toEqual(["brevo", "smtp2go"]);
    expect(receivers({ IOA_MAIL_MODE: "disabled" }).size).toBe(0);
    expect(() => receivers({ ...hooks, BREVO_WEBHOOK_SECRET: "short" })).toThrow();
    expect(() => receivers({ ...hooks, SMTP2GO_WEBHOOK_TOKEN: secret })).toThrow();
    expect(() => receivers({ ...hooks, IOA_MAIL_KEY: secret })).toThrow();
    expect(() => receivers({ ...hooks, BETTER_AUTH_SECRET: secret })).toThrow();
  });

  it("额外回调与发信通道合并去重，不增加发送权限", () => {
    const hooks = {
      ...env,
      IOA_HTTP_PROVIDERS: "brevo",
      IOA_HTTP_RECEIVERS: "smtp2go, brevo",
      BREVO_WEBHOOK_SECRET: "a".repeat(32),
      SMTP2GO_WEBHOOK_TOKEN: "b".repeat(32),
    };
    expect([...receivers(hooks).keys()]).toEqual(["brevo", "smtp2go"]);
    expect(channels(hooks).map((r) => r.name)).toEqual(["brevo"]);
    expect(() =>
      receivers({ ...hooks, SMTP2GO_WEBHOOK_TOKEN: hooks.BREVO_WEBHOOK_SECRET }),
    ).toThrow();
    expect(() => receivers({ ...hooks, IOA_HTTP_PROVIDERS: "" })).toThrow("IOA_HTTP_PROVIDERS");
  });

  it("停发或切换 SMTP 后只接收显式保留的回调，拒绝无效的附加列表", () => {
    for (const mode of ["smtp", "disabled"]) {
      const hooks = {
        IOA_MAIL_MODE: mode,
        IOA_HTTP_PROVIDERS: "resend",
        BREVO_WEBHOOK_SECRET: "a".repeat(32),
      };
      expect(receivers({ ...hooks, IOA_HTTP_RECEIVERS: "" }).size).toBe(0);
      expect([...receivers({ ...hooks, IOA_HTTP_RECEIVERS: "brevo" }).keys()]).toEqual(["brevo"]);
      expect(() => receivers({ ...hooks, IOA_HTTP_RECEIVERS: "resend" })).toThrow(
        "RESEND_WEBHOOK_SECRET",
      );
      for (const value of [" ", "constructor", "smtp", "brevo, brevo", "brevo,", "brevo\n"]) {
        expect(() => receivers({ ...hooks, IOA_HTTP_RECEIVERS: value })).toThrow(
          "IOA_HTTP_RECEIVERS",
        );
      }
    }
  });

  it("启动时验证 Resend 的签名密钥前缀、Base64 字符和填充", () => {
    const hooks = { IOA_MAIL_MODE: "disabled", IOA_HTTP_RECEIVERS: "resend" };
    const encoded = Buffer.from("fixture".repeat(4)).toString("base64");
    const valid = `whsec_${encoded}`;
    for (const key of [valid, valid.replace(/=+$/, "")]) {
      expect(receivers({ ...hooks, RESEND_WEBHOOK_SECRET: key }).has("resend")).toBe(true);
    }
    for (const key of [encoded, `${valid}=`, `whsec_${"A".repeat(25)}`, `whsec_!${encoded}`]) {
      expect(() => receivers({ ...hooks, RESEND_WEBHOOK_SECRET: key })).toThrow();
    }
  });
});

describe("HTTP 投递边界", () => {
  it("仅一次 POST，不跟随跳转，回执和尝试关联", async () => {
    const d = delivery(() => Response.json({ messageId: "<test@example.test>" }));
    await expect(d.run()).resolves.toEqual({ state: "sent", attempted: true });
    expect(d.client).toHaveBeenCalledOnce();
    const init = d.client.mock.calls[0]?.[1];
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(d.finish).toHaveBeenCalledWith("brevo", "sent", {
      outcome: "sent",
      receipt: "test@example.test",
    });
    expect(d.backup).not.toHaveBeenCalled();
  });

  it("401 冷却通道五分钟，403 不冷却，均拒绝本封且不换通道", async () => {
    for (const status of [401, 403]) {
      const d = delivery(() => new Response(null, { status }));
      await expect(d.run()).resolves.toEqual({ state: "rejected", attempted: true });
      expect(d.finish).toHaveBeenCalledWith(
        "brevo",
        "rejected",
        status === 401 ? { outcome: "rejected", cooldown: 300 } : { outcome: "rejected" },
      );
      expect(d.backup).not.toHaveBeenCalled();
    }
  });

  it("429 尊重 Retry-After，并在同一轮切换，冷却限制在一分钟至一天", async () => {
    for (const [retry, cooldown] of [
      ["180", 180],
      ["1", 60],
      ["999999", 86400],
      ["bad", 60],
    ] as const) {
      const d = delivery(
        () => new Response(null, { status: 429, headers: { "Retry-After": retry } }),
      );
      await expect(d.run()).resolves.toMatchObject({ state: "sent" });
      expect(d.finish).toHaveBeenCalledWith("brevo", "unavailable", {
        outcome: "unavailable",
        cooldown,
      });
      expect(d.backup).toHaveBeenCalledWith(mail, "job");
    }
  });

  it("重定向、超时、冲突、服务端故障及损坏的回执均不重发", async () => {
    for (const reply of [
      ...[307, 408, 409, 500, 503].map((status) => () => new Response(null, { status })),
      () => Response.json({}),
      () => new Response("not-json"),
      () => {
        throw new TypeError("redirect blocked");
      },
    ]) {
      const d = delivery(reply);
      await expect(d.run()).resolves.toMatchObject({ state: "uncertain" });
      expect(d.finish).toHaveBeenCalledWith("brevo", "uncertain", {
        outcome: "uncertain",
        cooldown: 60,
      });
      expect(d.backup).not.toHaveBeenCalled();
    }
  });

  it("明确拒绝及地址抑制都不会触发备用通道", async () => {
    const d = delivery(() => new Response(null, { status: 422 }));
    await expect(d.run()).resolves.toEqual({ state: "rejected", attempted: true });
    d.reserve.mockResolvedValueOnce({ suppressed: true });
    await expect(d.run()).resolves.toEqual({ state: "suppressed", attempted: false });
    expect(d.client).toHaveBeenCalledOnce();
    expect(d.finish).toHaveBeenCalledOnce();
    expect(d.backup).not.toHaveBeenCalled();
  });
});

const sample = {
  transport: "http",
  attempts: 5,
  accepted: 5,
  mature: 5,
  matureFast: 5,
  bad: 0,
  p95Seconds: 0,
};
const usage = { hour: 0, day: 0, month: 0 };

describe("事务邮件质量排序", () => {
  it("只为有五份成熟样本的 HTTP 通道打分，缺少回执不会获得速度分", () => {
    expect(score({ ...sample, transport: "smtp" })).toBeNull();
    expect(score({ ...sample, mature: 4, matureFast: 4 })).toBeNull();
    expect(score(sample)).toBe(100);
    const missing = score({ ...sample, matureFast: 0, p95Seconds: null });
    expect(missing).toBe(score({ ...sample, matureFast: 0, p95Seconds: 180 }));
    expect(score({ ...sample, matureFast: 0, bad: 5, p95Seconds: null })).toBeLessThan(
      missing ?? 0,
    );
    expect(score({ ...sample, attempts: 10 })).toBeLessThan(100);
  });

  it("冷启动保留配置顺序，小时余量能改变评分相近时的优先级", () => {
    const routes = channels(env);
    expect(rank(routes, [])).toEqual(routes);
    const stats = [
      { ...usage, provider: "brevo", score: null },
      { ...usage, provider: "resend", score: 83 },
    ];
    expect(rank(routes, stats)[0]?.name).toBe("brevo");
    expect(
      rank(
        routes,
        stats.map((s) => ({ ...s, hour: 9 })),
      )[0]?.name,
    ).toBe("resend");
    expect(routes[0]?.name).toBe("brevo");
  });

  it("根据收件人域分组取样，不把地址或其他组的排名带入查询", async () => {
    expect(domainGroup("u@QQ.COM")).toBe("qq");
    expect(domainGroup("u@163.com")).toBe("163");
    expect(domainGroup("u@googlemail.com")).toBe("gmail");
    expect(domainGroup("u@fake.gmail.com")).toBe("other");
    const dialect = new PgDialect();
    const execute = vi.fn(async (query: SQL) => {
      const { params } = dialect.sqlToQuery(query);
      if (!params.length)
        return { rows: ["brevo", "resend"].map((provider) => ({ ...usage, provider })) };
      expect(params).toHaveLength(1);
      expect(["qq", "outlook"]).toContain(params[0]);
      return { rows: [{ ...sample, provider: params[0] === "qq" ? "resend" : "brevo" }] };
    });
    const db = { execute } as unknown as NodePgDatabase;
    const routes = channels(env);
    expect((await orderedRoutes(db, routes, "u@foxmail.com"))[0]?.name).toBe("resend");
    expect((await orderedRoutes(db, routes, "u@HOTMAIL.COM"))[0]?.name).toBe("brevo");
    await orderedRoutes(db, routes.slice(0, 1), mail.to);
    expect(execute).toHaveBeenCalledTimes(4);
  });
});
