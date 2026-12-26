export const defaultPolicy = { paused: false, hourly: 30, daily: 120, footer: "", version: 0 };
export type Policy = typeof defaultPolicy;
export function validPolicy(v: Record<string, unknown>): v is Policy {
  return (
    typeof v.paused === "boolean" &&
    typeof v.footer === "string" &&
    /^[\p{L}\p{N} ，。！？、·-]{0,64}$/u.test(v.footer) &&
    typeof v.hourly === "number" &&
    Number.isInteger(v.hourly) &&
    v.hourly >= 1 &&
    v.hourly <= 200 &&
    typeof v.daily === "number" &&
    Number.isInteger(v.daily) &&
    v.daily >= v.hourly &&
    v.daily <= 500 &&
    typeof v.version === "number" &&
    Number.isSafeInteger(v.version) &&
    v.version >= 0
  );
}
export function disposable(address: string, extras = "") {
  const domain = address.split("@").at(-1)?.toLowerCase() ?? "";
  return [
    "mailinator.com",
    "guerrillamail.com",
    "yopmail.com",
    "10minutemail.com",
    "tempmail.com",
    "sharklasers.com",
    ...extras
      .toLowerCase()
      .split(",")
      .map((x) => x.trim()),
  ].some((d) => d && (domain === d || domain.endsWith(`.${d}`)));
}
// 只返回本站定义的原因，不能把验证服务的原始响应写入事件或返回给浏览器。
export function gateFailure(raw: unknown, action: string, hostname: string) {
  if (!raw || typeof raw !== "object") return "challenge_rejected";
  const r = raw as Record<string, unknown>;
  if (r.success !== true) {
    const codes = r["error-codes"];
    if (Array.isArray(codes)) {
      if (codes.includes("timeout-or-duplicate")) return "challenge_expired_or_used";
      if (codes.includes("invalid-input-response")) return "challenge_invalid";
      if (codes.includes("internal-error")) return "challenge_unavailable";
      if (codes.includes("invalid-input-secret") || codes.includes("missing-input-secret"))
        return "challenge_configuration";
    }
    return "challenge_rejected";
  }
  if (r.action !== action) return "challenge_action";
  if (r.hostname !== hostname) return "challenge_hostname";
  return null;
}
export function gateResult(raw: unknown, action: string, hostname: string) {
  return gateFailure(raw, action, hostname) === null;
}
export function quotaHit(p: Policy, hour: number, day: number) {
  return hour >= p.hourly || day >= p.daily;
}
export function escapeMail(raw: string) {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
export function mailHtml(mail: { subject: string; text: string }, footer = "") {
  const text = escapeMail(mail.text)
    .replace(
      /(^|\n)(https:\/\/ioa\.saop\.cc\/recover#[\w-]{1,256})(?=\n|$)/g,
      '$1<a href="$2">$2</a>',
    )
    .replaceAll("\n", "<br>");
  return `<!doctype html><html lang="zh-CN"><body style="background:#f3f5fa;color:#192541;padding:24px;font:16px/1.7 system-ui"><main style="max-width:520px;margin:auto;background:white;border-radius:16px;padding:28px"><b style="color:#354fc4;font-size:22px">iOA</b><h2>${escapeMail(mail.subject)}</h2><p style="overflow-wrap:anywhere">${text}</p><hr style="border:0;border-top:1px solid #dee4f2"><small>${escapeMail(footer || "iOA 账号安全中心")}</small></main></body></html>`;
}
