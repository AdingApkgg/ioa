import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { afterLogin } from "./session";
export async function factor(path: string, data?: Record<string, unknown>) {
  const r = await fetch(`/api/auth/${path}`, {
    method: data ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-IOA-Intent": "webauthn" },
    body: data ? JSON.stringify(data) : undefined,
    cache: "no-store",
  });
  if (!r.ok)
    throw new Error(
      r.status === 429
        ? "验证次数过多，请稍后重试。"
        : r.status === 403
          ? "请重新登录，并在安全设置中验证身份。"
          : "验证失败，请检查密码或验证码。",
    );
  return r.json();
}
export async function registerKey(name: string, password: string) {
  const optionsJSON = await factor("passkey/generate-register-options");
  const response = await startRegistration({ optionsJSON });
  await factor("passkey/verify-registration", { name, response, password });
}
export async function keyLogin() {
  const optionsJSON = await factor("passkey/generate-authenticate-options");
  const response = await startAuthentication({ optionsJSON });
  await factor("passkey/verify-authentication", { response });
  window.location.assign(
    window.location.search ? `/consent${window.location.search}` : afterLogin("/account"),
  );
}
