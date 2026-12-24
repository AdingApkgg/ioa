import nodemailer from "nodemailer";
import type { Mail } from "../../packages/db/mail";
import { httpProviders, httpSender, type Submission } from "./mail-http";

// 免费层按滚动窗口预留 10% 余量。Brevo 超额后可能排队，所以先检查本地用量。
export const presets = {
  mailtrap: { day: 135, month: 3600 },
  ahasend: { day: null, month: 900 },
  brevo: { host: "smtp-relay.brevo.com", day: 270, month: null },
  mailjet: { host: "in-v3.mailjet.com", day: 180, month: 5400 },
  resend: { host: "smtp.resend.com", day: 90, month: 2700 },
  smtp2go: { host: "mail.smtp2go.com", day: 180, month: 900 },
};

export type Channel = {
  name: keyof typeof presets | "smtp";
  day: number | null;
  month: number | null;
  transport?: "http" | "smtp";
  hour?: number;
  send: (mail: Mail, id: string) => Promise<boolean | Submission>;
};

export function channels(env: Record<string, string | undefined>): Channel[] {
  function need(name: string) {
    const value = env[name];
    if (!value?.trim() || /[\r\n]/.test(value)) throw new Error(`Invalid SMTP variable ${name}`);
    return value;
  }
  const from = need("SMTP_FROM");
  if (env.IOA_MAIL_MODE === "http") {
    return httpProviders(env).map((name) => {
      const { day, month } = presets[name];
      const cap = env[`${name.toUpperCase()}_MAIL_HOURLY_LIMIT`];
      if (cap && !/^[1-9]\d{0,5}$/.test(cap)) throw new Error("Invalid hourly limit");
      return {
        name,
        day,
        month,
        hour: cap ? Number(cap) : undefined,
        transport: "http",
        send: httpSender(name, env, from),
      };
    });
  }
  const list = env.IOA_SMTP_PROVIDERS?.trim();
  const names = list ? list.split(",").map((n) => n.trim()) : ["smtp"];
  if (new Set(names).size !== names.length) throw new Error("Duplicate SMTP provider");
  return names.map((key) => {
    if (list && !Object.hasOwn(presets, key)) throw new Error("Unknown SMTP provider");
    const name = key as Channel["name"];
    const preset = name === "smtp" ? null : presets[name];
    const prefix = preset ? `${name.toUpperCase()}_SMTP_` : "SMTP_";
    if (preset && !("host" in preset))
      throw new Error("Use generic SMTP credentials for this provider");
    const port = preset ? 465 : Number(need("SMTP_PORT"));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SMTP port");
    const transport = nodemailer.createTransport({
      host: preset?.host ?? need("SMTP_HOST"),
      port,
      secure: port === 465,
      requireTLS: true,
      auth: {
        user: name === "resend" ? "resend" : need(`${prefix}USER`),
        pass: need(`${prefix}PASSWORD`),
      },
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      dnsTimeout: 5000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    return {
      name,
      day: preset?.day ?? null,
      month: preset?.month ?? null,
      async send(mail: Mail, id: string) {
        const receipt = await transport.sendMail({
          ...mail,
          from,
          messageId: `<${id}@ioa.saop.cc>`,
          headers: name === "resend" ? { "Resend-Idempotency-Key": `ioa/${id}` } : undefined,
        });
        return receipt.accepted.length === 1;
      },
    };
  });
}

export type Outcome = "expired" | "unavailable" | "retry" | "rejected" | "uncertain" | "sent";

// 只有可以确认未交信的通道故障才换服务。CONN 也可能出现在正文已提交后的断线中。
export function classify(error: unknown): Outcome {
  if (!error || typeof error !== "object") return "uncertain";
  const e = error as {
    responseCode?: number;
    response?: string;
    code?: string;
    originalCode?: string;
    timeoutType?: string;
    command?: string;
  };
  const status = e.responseCode ?? 0;
  const command = e.command ?? "";
  if (status >= 400 && status < 600) {
    if (status >= 500) return "rejected";
    // 收件人、内容及反滥用策略拒绝时保留原路由。
    if (/^4\d\d[ -]4\.7\./.test(e.response ?? "") || /^(RCPT|DATA)/.test(command)) return "retry";
    return /^(CONN|EHLO|HELO|STARTTLS|AUTH)/.test(command) ? "unavailable" : "retry";
  }
  if (
    ["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "EDNS", "ENOTFOUND", "EAI_AGAIN"].includes(
      e.originalCode ?? e.code ?? "",
    ) ||
    ["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"].includes(e.timeoutType ?? "") ||
    command === "STARTTLS"
  )
    return "unavailable";
  return "uncertain";
}

export type Budget = {
  reserve: (channel: Channel) => Promise<{ id: string } | { wait: number } | { suppressed: true }>;
  finish: (id: string, outcome: Outcome, detail?: Submission) => Promise<void>;
};
export type SendResult = {
  state: "sent" | "suppressed" | "rejected" | "uncertain" | "pending" | "expired";
  retryRoute?: string;
  wait?: number;
  attempted: boolean;
};

export async function sendWithFailover(
  routes: Channel[],
  job: { id: string; retryRoute: string | null; expires: Date },
  mail: Mail,
  budget: Budget,
): Promise<SendResult> {
  let wait = Number.POSITIVE_INFINITY;
  let attempted = false;
  for (const channel of routes) {
    if (job.retryRoute && job.retryRoute !== channel.name) continue;
    if (job.expires.getTime() <= Date.now()) return { state: "expired", attempted };
    const reservation = await budget.reserve(channel);
    if ("suppressed" in reservation) return { state: "suppressed", attempted };
    if ("wait" in reservation) {
      wait = Math.min(wait, reservation.wait);
      continue;
    }
    if (job.expires.getTime() <= Date.now()) {
      await budget.finish(reservation.id, "expired");
      return { state: "expired", attempted };
    }
    attempted = true;
    let detail: Submission | undefined;
    let outcome: Outcome;
    try {
      const result = await channel.send(mail, job.id);
      if (typeof result === "boolean") outcome = result ? "sent" : "rejected";
      else {
        detail = result;
        outcome = result.outcome;
      }
    } catch (error) {
      outcome = classify(error);
      if (channel.transport === "http" && outcome === "uncertain")
        detail = { outcome, cooldown: 60 };
    }
    if (detail) await budget.finish(reservation.id, outcome, detail);
    else await budget.finish(reservation.id, outcome);
    if (outcome === "unavailable") continue;
    if (outcome === "retry") return { state: "pending", retryRoute: channel.name, attempted };
    return { state: outcome, attempted };
  }
  // 暂停或额度用尽的轮次不消耗重试次数。移除的通道不自动改投。
  return {
    state: "pending",
    attempted,
    retryRoute: job.retryRoute ?? undefined,
    wait: attempted ? undefined : Math.min(60000, Math.max(1000, wait)),
  };
}
