export function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export function localOrigin(name: string, host: string) {
  const value = required(name);
  const u = new URL(value);
  if (value !== u.origin || u.hostname !== host || u.protocol !== "http:" || !u.port)
    throw new Error(`P0 requires an explicit loopback origin for ${name}`);
  return value;
}
export const production = process.env.IOA_ENV === "production";
export const origin = production ? "https://ioa.saop.cc" : localOrigin("IOA_ORIGIN", "localhost");
if (
  production &&
  (required("IOA_ORIGIN") !== origin || process.env.IOA_FIXTURES || process.env.IOA_BENCH)
)
  throw new Error("invalid production configuration");
if (production && !["smtp", "http", "disabled"].includes(process.env.IOA_MAIL_MODE ?? "smtp"))
  throw new Error("invalid production mail mode");
// 首次部署未接入邮件服务 时只能关闭注册和邮件，禁止将测试收件文件带入生产。
export const mailDisabled = production && process.env.IOA_MAIL_MODE === "disabled";
if (
  mailDisabled &&
  (process.env.IOA_REGISTRATION !== "invite" || process.env.IOA_INVITE_EMAILS?.trim())
)
  throw new Error("disabled delivery requires closed invitations");
export const demo = production ? "" : localOrigin("DEMO_ORIGIN", "127.0.0.1");
export const callback = `${demo}/callback`;
export const resource = `${origin}/open/v1`;
if (production) {
  if (process.env.IOA_P3_PEER) throw new Error("test peer is not available in production");
  if (process.env.IOA_LINK_ISSUER) {
    const issuer = new URL(process.env.IOA_LINK_ISSUER);
    if (
      issuer.protocol !== "https:" ||
      issuer.origin !== process.env.IOA_LINK_ISSUER ||
      issuer.origin === origin
    )
      throw new Error("invalid external issuer");
    required("IOA_LINK_CLIENT_ID");
    required("IOA_LINK_CLIENT_SECRET");
  }
  if (process.env.IOA_WEBHOOK_ENDPOINTS) {
    const hook = required("IOA_WEBHOOK_KEY");
    if (
      hook.length < 32 ||
      hook === process.env.IOA_MAIL_KEY ||
      hook === process.env.BETTER_AUTH_SECRET
    )
      throw new Error("invalid webhook key");
  }
}
