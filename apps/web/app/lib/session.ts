import { initialGet } from "./initial";
import { rememberLoginOptions } from "./login-options";

// 只允许固定的站内目标，带有 OAuth 查询的登录始终沿原授权流程继续。
export function adminLogin() {
  return !location.search && location.hash === "#admin";
}
export function afterLogin(fallback: string) {
  if (adminLogin()) return "/admin";
  const started = Number(sessionStorage.getItem("ioa.device"));
  sessionStorage.removeItem("ioa.device");
  return started > 0 && Date.now() - started < 300000 ? "/device" : fallback;
}
export type Session = { user: { name: string; email: string } };
export async function session(): Promise<Session | null> {
  const res = await initialGet("/api/auth/get-session");
  if (!res.ok) throw new Error("暂时无法读取登录状态");
  rememberLoginOptions(res.headers.get("X-iOA-Login"));
  return res.json();
}

export async function submit(path: string, data: Record<string, unknown>) {
  const { challenge, ...fields } = data;
  const res = await fetch(`/api/auth/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(typeof challenge === "string" ? { "X-IOA-Challenge": challenge } : {}),
    },
    body: JSON.stringify(fields),
    redirect: "manual",
  });
  if (res.status === 429) throw new Error("操作过于频繁，请稍后重试。");
  if (
    res.status === 403 &&
    path === "sign-in/email" &&
    (
      await res
        .clone()
        .json()
        .catch(() => null)
    )?.error === "challenge_required"
  )
    throw new Error("请完成安全验证后重试。");
  if (!res.ok)
    throw new Error(
      path === "sign-in/email"
        ? "登录失败，请检查邮箱、密码或重新发起登录。"
        : "请求已失效，请返回应用重新授权。",
    );
  const result = await res.json();
  if (result.twoFactorRedirect) {
    window.location.assign(adminLogin() ? "/mfa#admin" : `/mfa${window.location.search}`);
    return;
  }
  if (data.oauth_query && path !== "oauth2/consent") {
    window.location.assign(`/consent?${data.oauth_query}`);
    return;
  }
  if (result.url || result.redirect_uri || result.redirectURI) {
    const next = new URL(
      result.url || result.redirect_uri || result.redirectURI,
      window.location.origin,
    );
    const localCallback =
      path === "oauth2/consent" &&
      !next.username &&
      !next.password &&
      !next.hash &&
      next.origin + next.pathname ===
        new URLSearchParams(String(data.oauth_query)).get("redirect_uri") &&
      (next.protocol === "https:" ||
        (!import.meta.env.VITE_IOA_PRODUCTION &&
          next.origin === (import.meta.env.VITE_DEMO_ORIGIN || "http://127.0.0.1:28671")));
    if (next.origin !== window.location.origin && !localCallback)
      throw new Error("无效的返回地址。");
    window.location.assign(next.href);
  } else if (data.oauth_query) {
    throw new Error("授权未能继续，请返回应用重试。");
  } else window.location.assign(path === "sign-in/email" ? afterLogin("/") : "/");
}
