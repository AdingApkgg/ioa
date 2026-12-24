import { describe, expect, it, vi } from "vitest";
import {
  type Budget,
  type Channel,
  channels,
  classify,
  sendWithFailover,
} from "../../apps/api/mail-routes";

const env = {
  SMTP_FROM: "noreply@example.test",
  IOA_SMTP_PROVIDERS: "brevo,mailjet,resend,smtp2go",
  BREVO_SMTP_USER: "one",
  BREVO_SMTP_PASSWORD: "fixture",
  MAILJET_SMTP_USER: "two",
  MAILJET_SMTP_PASSWORD: "fixture",
  RESEND_SMTP_PASSWORD: "fixture",
  SMTP2GO_SMTP_USER: "four",
  SMTP2GO_SMTP_PASSWORD: "fixture",
};
const job = { id: "stable", retryRoute: null, expires: new Date(Date.now() + 300000) };
const mail = { to: "check@example.test", subject: "iOA", text: "same letter" };
function setup() {
  const first = vi.fn<Channel["send"]>().mockResolvedValue(true);
  const second = vi.fn<Channel["send"]>().mockResolvedValue(true);
  const routes: Channel[] = [
    { name: "brevo", send: first, day: 270, month: null },
    { name: "resend", send: second, day: 90, month: 2700 },
  ];
  const budget = {
    reserve: vi.fn<Budget["reserve"]>().mockResolvedValue({ id: "entry" }),
    finish: vi.fn<Budget["finish"]>().mockResolvedValue(undefined),
  };
  return { first, second, routes, budget };
}

describe("SMTP 投递", () => {
  it("预设按顺序保留余量，拒绝错误或不完整的通道配置", () => {
    expect(channels(env).map((r) => [r.name, r.day, r.month])).toEqual([
      ["brevo", 270, null],
      ["mailjet", 180, 5400],
      ["resend", 90, 2700],
      ["smtp2go", 180, 900],
    ]);
    for (const value of ["resend,resend", "constructor", "smtp", "brevo,", "BREVO"]) {
      expect(() => channels({ ...env, IOA_SMTP_PROVIDERS: value })).toThrow();
    }
    expect(() => channels({ ...env, RESEND_SMTP_PASSWORD: "" })).toThrow("RESEND_SMTP_PASSWORD");
    expect(() => channels({ ...env, SMTP_FROM: "a\nb" })).toThrow();
    expect(() => channels({})).toThrow();
  });
  it("保留原单通道 SMTP", () => {
    expect(
      channels({
        SMTP_HOST: "relay.test",
        SMTP_FROM: env.SMTP_FROM,
        SMTP_PORT: "587",
        SMTP_USER: "u",
        SMTP_PASSWORD: "p",
      })[0]?.name,
    ).toBe("smtp");
  });
  it("已接受立即停止，预留额度后再发送", async () => {
    const { first, second, routes, budget } = setup();
    await expect(sendWithFailover(routes, job, mail, budget)).resolves.toMatchObject({
      state: "sent",
    });
    expect(first).toHaveBeenCalledWith(mail, job.id);
    expect(second).not.toHaveBeenCalled();
    expect(budget.finish).toHaveBeenCalledWith("entry", "sent");
  });
  it("配额耗尽或冷却时跳过，全部不可用时不计重试", async () => {
    const { first, second, routes, budget } = setup();
    budget.reserve.mockResolvedValueOnce({ wait: 21000 });
    await expect(sendWithFailover(routes, job, mail, budget)).resolves.toMatchObject({
      state: "sent",
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    budget.reserve.mockResolvedValueOnce({ wait: 60000 }).mockResolvedValueOnce({ wait: 10000 });
    await expect(sendWithFailover(routes, job, mail, budget)).resolves.toEqual({
      state: "pending",
      wait: 10000,
      attempted: false,
    });
  });
  it("无法确认已发送时禁止改投", async () => {
    const { first, second, routes, budget } = setup();
    first.mockRejectedValue({ code: "ETIMEDOUT", command: "CONN", timeoutType: "SOCKET_TIMEOUT" });
    await expect(sendWithFailover(routes, job, mail, budget)).resolves.toMatchObject({
      state: "uncertain",
    });
    expect(second).not.toHaveBeenCalled();
    expect(classify({ code: "ECONNECTION", command: "CONN" })).toBe("uncertain");
    expect(classify({ code: "ESOCKET", originalCode: "ECONNRESET" })).toBe("uncertain");
  });
  it("连接失败时切到下一家，沿用同一任务和邮件内容", async () => {
    const { first, second, routes, budget } = setup();
    first.mockRejectedValue({ code: "ESOCKET", originalCode: "ECONNREFUSED" });
    await expect(sendWithFailover(routes, job, mail, budget)).resolves.toMatchObject({
      state: "sent",
    });
    expect(second).toHaveBeenCalledWith(mail, job.id);
    expect(budget.finish.mock.calls.map((c) => c[1])).toEqual(["unavailable", "sent"]);
    expect(classify({ timeoutType: "GREETING_TIMEOUT" })).toBe("unavailable");
    expect(classify({ responseCode: 421, command: "CONN" })).toBe("unavailable");
  });
  it("收件人或内容被拒不切换，临时拒绝绑定原通道", async () => {
    const { first, second, routes, budget } = setup();
    first
      .mockRejectedValueOnce({ responseCode: 550, command: "RCPT TO" })
      .mockRejectedValueOnce({ responseCode: 451, command: "DATA" });
    await expect(sendWithFailover(routes, job, mail, budget)).resolves.toMatchObject({
      state: "rejected",
    });
    await expect(sendWithFailover(routes, job, mail, budget)).resolves.toMatchObject({
      state: "pending",
      retryRoute: "brevo",
    });
    budget.reserve.mockResolvedValue({ wait: 3000 });
    await expect(
      sendWithFailover(routes, { ...job, retryRoute: "brevo" }, mail, budget),
    ).resolves.toMatchObject({ state: "pending", attempted: false });
    expect(second).not.toHaveBeenCalled();
    expect(classify({ responseCode: 421, response: "421 4.7.0 policy", command: "CONN" })).toBe(
      "retry",
    );
    expect(classify({ responseCode: 535, command: "AUTH PLAIN" })).toBe("rejected");
  });
  it("投递记录回写失败时不向其他服务重复发送", async () => {
    const { second, routes, budget } = setup();
    budget.finish.mockRejectedValue(new Error("db unavailable"));
    await expect(sendWithFailover(routes, job, mail, budget)).rejects.toThrow("db unavailable");
    expect(second).not.toHaveBeenCalled();
  });
  it("过期不发", async () => {
    const { first, routes, budget } = setup();
    await expect(
      sendWithFailover(routes, { ...job, expires: new Date(0) }, mail, budget),
    ).resolves.toMatchObject({ state: "expired" });
    expect(first).not.toHaveBeenCalled();
    expect(budget.reserve).not.toHaveBeenCalled();
  });
});
