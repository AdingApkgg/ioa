import { socialProviders } from "../../../../packages/auth/social";

// 只记录公开入口名，供站内切换时预先排版。不能据此启用按钮。
let options: string[] | undefined;
export function rememberLoginOptions(value: string | null) {
  if (value !== null) options = value.split(" ");
}
export const challengeScript =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
function names() {
  return (
    options ?? document.querySelector<HTMLMetaElement>('meta[name="ioa-login"]')?.content.split(" ")
  );
}
export function hintedChallenge() {
  return typeof document === "undefined" || !!names()?.includes("challenge");
}
// 取脚本可以和实时配置并行，创建验证组件仍须等真实 siteKey 返回。
export function preloadChallenge() {
  if (
    typeof document === "undefined" ||
    !hintedChallenge() ||
    document.querySelector("link[data-ioa-challenge]") ||
    window.turnstile
  )
    return;
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "script";
  link.href = challengeScript;
  link.dataset.ioaChallenge = "";
  document.head.append(link);
}
export function loginOptions() {
  if (typeof document === "undefined") return socialProviders;
  const list = names();
  return socialProviders.filter((name) => list?.includes(name));
}
