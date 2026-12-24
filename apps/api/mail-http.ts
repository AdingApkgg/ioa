import type { Channel, Outcome } from "./mail-routes";
import { ahasend } from "./providers/ahasend";
import { brevo } from "./providers/brevo";
import { mailjet } from "./providers/mailjet";
import { mailtrap } from "./providers/mailtrap";
import { resend } from "./providers/resend";
import { smtp2go } from "./providers/smtp2go";
import type { Mail, Need, Provider } from "./providers/types";

const providers = { brevo, resend, smtp2go, mailtrap, mailjet, ahasend };
export type HttpName = keyof typeof providers;
type Env = Record<string, string | undefined>;
function providerList(env: Env, key: "IOA_HTTP_PROVIDERS" | "IOA_HTTP_RECEIVERS") {
  const raw = env[key] ?? "";
  const names = raw.split(",").map((s) => s.trim());
  if (
    /[\r\n]/.test(raw) ||
    new Set(names).size !== names.length ||
    names.some((n) => !Object.hasOwn(providers, n))
  )
    throw new Error(`Invalid ${key}`);
  return names as HttpName[];
}

export function httpProviders(env: Env) {
  return providerList(env, "IOA_HTTP_PROVIDERS");
}

function settings(env: Env): Need {
  return (name) => {
    const value = env[name];
    if (!value?.trim() || value.trim() !== value || /[\r\n]/.test(value))
      throw new Error(`Invalid mail variable ${name}`);
    return value;
  };
}
export function receivers(env: Env) {
  const hooks = new Map<string, ReturnType<Provider["receiver"]>>();
  // 切走或关闭发信后仍可处理旧通道的延迟退信和投诉，不恢复其发送权限。
  const names = new Set(env.IOA_MAIL_MODE === "http" ? httpProviders(env) : []);
  if (env.IOA_HTTP_RECEIVERS) {
    for (const name of providerList(env, "IOA_HTTP_RECEIVERS")) names.add(name);
  }
  const need = settings(env);
  const used = new Set<string>();
  for (const name of names) {
    hooks.set(
      name,
      providers[name].receiver((key) => {
        const value = need(key);
        if (key.includes("WEBHOOK")) {
          if (
            value.length < 24 ||
            used.has(value) ||
            value === env.IOA_MAIL_KEY ||
            value === env.BETTER_AUTH_SECRET
          )
            throw new Error("Invalid or reused mail webhook secret");
          used.add(value);
        }
        return value;
      }),
    );
  }
  return hooks;
}
export type Submission = { outcome: Outcome; receipt?: string; cooldown?: number };
type HttpClient = (url: string, init: RequestInit) => Promise<Response>;
export function httpSender(
  name: HttpName,
  env: Env,
  from: string,
  client: HttpClient = fetch,
): Channel["send"] {
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(from)) throw new Error("Invalid mail sender");
  const create = providers[name].sender(settings(env), from);
  return async (mail: Mail, id: string): Promise<Submission> => {
    const request = create(mail, id);
    // 不跟随重定向、不自动重试 POST，禁止把凭据和验证码发往其他主机。
    const response = await client(request.url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...request.headers,
      },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      // 401 暂停后续提交，本封仍按拒绝处理。403 可能仅针对某个收件人。
      if (response.status === 401) return { outcome: "rejected", cooldown: 300 };
      if (response.status === 429) {
        const retry = response.headers.get("retry-after") ?? "";
        const seconds = /^\d+$/.test(retry)
          ? Number(retry)
          : Math.ceil((Date.parse(retry) - Date.now()) / 1000);
        return { outcome: "unavailable", cooldown: Math.min(86400, Math.max(60, seconds || 60)) };
      }
      // 5xx、超时和丢失的回执都可能发生在已提交之后。下一封可换通道，本封不重投。
      if (
        response.status === 408 ||
        response.status === 409 ||
        response.status >= 500 ||
        response.status < 400
      )
        return { outcome: "uncertain", cooldown: 60 };
      return { outcome: "rejected" };
    }
    const receipt = request.receipt(await response.json());
    if (receipt === "!rejected") return { outcome: "rejected" };
    if (!receipt || receipt.length > 512) return { outcome: "uncertain", cooldown: 60 };
    return { outcome: "sent", receipt };
  };
}
