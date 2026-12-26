import { isSocialProvider, type SocialProvider } from "./social";

export const loginSteps = {
  start: "发起登录",
  callback: "授权回调",
  password: "密码登录",
  passkey_options: "请求通行密钥",
  passkey: "通行密钥登录",
  totp: "动态码验证",
  backup_code: "恢复码验证",
};

export const loginReasons = {
  invalid_origin: "请求来源不符",
  invalid_intent: "缺少通行密钥请求标记",
  invalid_input: "请求格式无效",
  rate_limited: "请求过于频繁",
  already_signed_in: "已有登录会话",
  link_disabled: "提供方未知或未启用",
  challenge_missing: "未提交安全验证令牌",
  challenge_invalid: "安全验证令牌无效",
  challenge_expired_or_used: "安全验证令牌已过期或已使用",
  challenge_action: "安全验证动作不匹配",
  challenge_hostname: "安全验证域名不匹配",
  challenge_configuration: "安全验证配置异常",
  challenge_rejected: "安全验证未通过",
  challenge_unavailable: "安全验证服务异常",
  credential_rejected: "登录凭据未通过验证",
  factor_invalid: "验证码未通过验证",
  factor_session: "两步验证请求无效或已过期",
  configuration: "提供方配置不可用",
  access_denied: "外部授权未获同意",
  redirect_uri_mismatch: "回调地址不匹配",
  application_suspended: "外部应用已停用",
  invalid_scope: "授权范围无效",
  provider_rejected: "提供方拒绝了授权",
  browser_cookie: "缺少发起授权的浏览器凭据",
  callback_parameters: "回调参数无效",
  issuer: "授权签发者不匹配",
  pending_state: "授权请求不匹配、过期或已使用",
  session: "授权会话未能核对",
  mfa_required: "绑定需要两步验证",
  provider_identity: "外部身份无效",
  token_exchange: "授权码兑换失败",
  user_info: "外部账号信息校验失败",
  id_token: "身份令牌校验失败",
  binding: "账号绑定未完成",
  linked_login: "没有可用的绑定",
  session_issue: "未能签发登录会话或两步验证挑战",
  login_audit: "登录事件写入失败",
  unavailable: "登录服务异常",
  rejected: "请求被拒绝",
};

export type LoginFailure = {
  step: keyof typeof loginSteps;
  reason: keyof typeof loginReasons;
  status: number;
  provider?: SocialProvider;
  callback?: string;
};

export const failureActions = {
  login: "identity.login.failed",
  link: "identity.link.failed",
  callback: "identity.callback.failed",
} as const;

// 失败时没有已签发的会话目标，复用审计 target 保存有限诊断信息。
// 仅解读指定事件，历史对象 ID、其他事件和未知字段均不参与展示。
export function readLoginFailure(action: string, target: string | null): LoginFailure | undefined {
  if (!target || !Object.values(failureActions).some((name) => name === action)) return;
  try {
    const { step, reason, status, provider, callback } = JSON.parse(target);
    if (
      typeof step !== "string" ||
      !Object.hasOwn(loginSteps, step) ||
      typeof reason !== "string" ||
      !Object.hasOwn(loginReasons, reason) ||
      !Number.isInteger(status) ||
      status < 300 ||
      status > 599
    )
      return;
    return {
      step: step as LoginFailure["step"],
      reason: reason as LoginFailure["reason"],
      status,
      provider: isSocialProvider(provider) ? provider : undefined,
      callback:
        typeof callback === "string" && /^[0-9a-f-]{36}$/.test(callback) ? callback : undefined,
    };
  } catch {
    return;
  }
}
