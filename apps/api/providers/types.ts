import { createHmac, timingSafeEqual } from "node:crypto";
import type { Mail } from "../../../packages/db/mail";

export type { Mail };

export type Need = (name: string) => string;
export type MailEvent = {
  messageId: string | null;
  recipient: string;
  kind: "delivered" | "bounce" | "complaint" | "deferred" | "failed" | "suppressed";
  at: number;
};
export type Provider = {
  sender: (
    need: Need,
    from: string,
  ) => (
    mail: Mail,
    id: string,
  ) => {
    url: string;
    headers: Record<string, string>;
    body: unknown;
    receipt: (data: unknown) => string | null;
  };
  receiver: (need: Need) => (headers: Headers, raw: string) => MailEvent[];
};

export function equal(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("invalid object");
  return v as Record<string, unknown>;
}
export function str(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("invalid field");
  return v;
}

export function standard(
  headers: Headers,
  raw: string,
  secret: string,
  prefix: "svix" | "webhook",
) {
  const id = str(headers.get(`${prefix}-id`));
  const ts = str(headers.get(`${prefix}-timestamp`));
  const signatures = str(headers.get(`${prefix}-signature`));
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300)
    throw new Error("expired webhook");
  // AhaSend 用原始字符串（含前缀），Resend 用 Svix 密钥的 base64 解码结果。
  if (prefix === "svix" && !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret))
    throw new Error("invalid svix key");
  const key = prefix === "svix" ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret);
  if (!key.length) throw new Error("empty key");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64");
  if (!signatures.split(" ").some((s) => equal(s, `v1,${expected}`)))
    throw new Error("invalid webhook");
}
