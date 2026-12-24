// 在可信服务端运行，先安装已验收的 @ioa/sdk 归档。
import { createClient, type Resources } from "@ioa/sdk";

export async function readUsage(issuer: string, clientId: string, clientSecret: string) {
  const app = await createClient({ issuer, clientId, clientSecret });
  const { tokens } = await app.machine(["app:read", "usage:read"]);
  try {
    const profile: Resources["app"] = await app.read("app", tokens.access_token);
    const usage = await app.read("usage", tokens.access_token);
    const calls = usage.rows.reduce((n, row) => n + row.calls, 0);
    return { clientId: profile.client_id, name: profile.name, calls };
  } finally {
    await app.revokeMachine(tokens.access_token);
  }
}
if (import.meta.main) {
  const { IOA_ISSUER, IOA_CLIENT_ID, IOA_CLIENT_SECRET } = process.env;
  if (!IOA_ISSUER || !IOA_CLIENT_ID || !IOA_CLIENT_SECRET)
    throw new Error("请配置服务端签发者、客户端 ID 和密钥");
  const report = await readUsage(IOA_ISSUER, IOA_CLIENT_ID, IOA_CLIENT_SECRET);
  console.log(report.name, report.calls);
}
