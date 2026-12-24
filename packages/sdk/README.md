# @ioa/sdk

在 Bun 运行的桌面应用、CLI 或可信服务端使用。安装后从 `@ioa/sdk` 导入，依赖 `jose`。密钥只允许放在服务端。下面的 `issuer` 由部署配置提供，固定为 iOA 站点源加 `/api/auth`。不要从请求参数读取签发者。

安装时先核对交付清单，再运行 `bun add ./ioa-sdk-0.2.0.tgz`。归档内的 `openapi.json` 描述五个资源操作，部署实例提供 `/open/v1/openapi.json`。从包根导入 `type paths`、`type components`、`type operations` 或 `type Resources`，`read` 会根据路径推断返回类型。`OAuthError` 带 `code`、`status` 和可选的 `requestId`，可用请求 ID 排查失败。

```ts
import { createClient, verifyEvent } from "@ioa/sdk";

const client = await createClient({ issuer, clientId });
const flow = client.authorize(callbackUri, ["openid", "account:read"]);
// 在系统浏览器打开 flow.url，回调到达时取回原进程中的同一笔 flow。
const { tokens, subject } = await flow.finish(callbackUrl);
const profile = await client.read("me", tokens.access_token);
```

每个会话单独保管授权事务，完成或超时即丢弃。不要把 PKCE verifier、令牌或回调 URL 写入日志。申请了 `offline_access` 时调用 `client.refresh(refreshToken)`，用返回的新凭据替换旧值。退出时用 `client.revokeRefresh(refreshToken)` 撤销刷新凭据。完整撤销授权请使用 iOA 账号中心。

设备应用用自己的公共 Client ID 调用 `client.startDevice(["openid", "account:read"])`，只向用户展示返回的 `verification_uri` 和 `user_code`。调用 `client.waitForDevice(device, signal)` 等待确认，可通过 AbortSignal 取消。不要把 device_code 展示给用户。

机器应用使用独立的 Client ID 和密钥。

```ts
const agent = await createClient({ issuer, clientId, clientSecret });
const { tokens } = await agent.machine(["app:read", "usage:read"]);
const usage = await agent.read("usage", tokens.access_token);
await agent.revokeMachine(tokens.access_token);
```

`verifyEvent(secret, timestamp, rawBody, signature)` 接受订阅密钥、X-IOA-Timestamp、未经解析的原文和 X-IOA-Signature。返回 true 后再解析 JSON，核对 app_id 并持久化去重事件 id。签名时间允许前后 5 分钟。收到重复事件也应返回 2xx。
