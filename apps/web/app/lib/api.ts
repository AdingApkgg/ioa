import type { SocialProvider } from "../../../../packages/auth/social";
import { formEndpoint, initialGet } from "./initial";

export { type SocialProvider, socialProviders } from "../../../../packages/auth/social";

export const socialLabels = {
  google: "Google",
  github: "GitHub",
  discord: "Discord",
  telegram: "Telegram",
} as const satisfies Record<SocialProvider, string>;

export async function formSettings(page: "login" | "registration" = "registration") {
  const res = await initialGet(formEndpoint(`/${page}`));
  if (!res.ok) throw new Error("读取失败");
  const data = await res.json();
  if (typeof data?.siteKey !== "string" || typeof data.mailAvailable !== "boolean")
    throw new Error("登录配置无效");
  return data as {
    open?: boolean;
    mailAvailable: boolean;
    invitations?: boolean;
    siteKey: string;
    operator?: string;
    support?: string;
  } & Partial<Record<SocialProvider, boolean>>;
}
const errors: Record<string, string> = {
  wrong_password: "当前密码不正确。",
  same_password: "新密码须与当前密码不同。",
  same_email: "请输入与原邮箱不同的新地址。",
  email_unavailable: "此地址已被使用，请选择其他邮箱。",
  alias_limit: "最多可绑定 5 个备用邮箱，请先移除一个。",
  alias_not_found: "未找到这个备用邮箱，请刷新后查看。",
  invalid_icon: "请选择可用的应用图标。",
  archive_denied: "请由负责人输入完整应用名称。",
  invalid_quota: "配额应为 1 至 600 的整数。",
  invalid_device: "设备验证码无效、已处理或过期，请重新获取。",
  link_disabled: "本站尚未配置外部身份提供方。",
  not_eligible: "对方须为已验证且通过审核的普通开发者。",
  untrusted_hook: "接收地址须与正式应用同源，且已加入平台投递白名单。",
  last_identity: "请先保留可用的密码登录方式。",
  invalid_link: "链接无效或已使用，请重新申请。",
  mfa_required: "请在安全设置中开启两步验证或确认当前登录。",
  owned_apps: "请先转交或归档名下的应用，再申请注销。",
  closure_denied: "请检查确认邮箱，管理员不能自助注销。",
  invalid_client: "只有机密 Web 和机器应用可以轮换密钥。",
  invalid_input: "请检查必填项和文字长度。",
  invalid_email: "请填写有效的邮箱。",
  invalid_password: "密码应为 12 到 128 个字符。",
  mail_disabled: "邮件服务尚未开放，请稍后再试。",
  registration_paused: "注册已暂停，请稍后再试。",
  signup_budget: "本期注册额度已用完，请稍后再试。",
  disposable_email: "请使用长期可收信的地址。",
  challenge_required: "请完成安全验证后重试。",
  challenge_unavailable: "验证服务暂不可用。",
  invite_required: "该邮箱尚未受邀。",
  invalid_code: "验证码无效或已使用，请重新获取。",
  already_registered: "该邮箱已注册，请直接登录。",
  rate_limited: "操作过于频繁，请稍后再试。",
  forbidden: "当前账号没有权限。",
  not_found: "未找到对应的账号或记录。",
  stale_request: "记录已更新、已领取或已过期，请刷新后查看。",
  reauth_required: "请检查当前密码和登录状态后重试。",
  invalid_url: "请填写规范的 HTTPS 地址，回环联调仅支持指定地址。",
  callback_conflict: "请为测试和正式环境配置不同的回调地址。",
  origin_mismatch: "主页和隐私政策需要与回调同源。",
  domain_unverified: "尚未查到指定的 DNS TXT 记录，请核实后重新提交。",
  invalid_scope: "权限超出了可申请范围。",
};
export class ApiError extends Error {
  constructor(readonly code: string) {
    super(errors[code] ?? "操作未完成，请刷新页面重试。");
  }
}
export async function post(path: string, body: Record<string, unknown>, signal?: AbortSignal) {
  const response = await fetch(`/api/v1/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(result.error);
  return result;
}
