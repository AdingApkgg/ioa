import { createHash, randomBytes } from "node:crypto";

// 与已签发客户端和 P4 所用的 Better Auth 默认存储格式保持兼容。
export function clientSecretDigest(secret: string) {
  return createHash("sha256").update(secret, "utf8").digest("base64url");
}
export const newClientSecret = () => randomBytes(32).toString("base64url");
