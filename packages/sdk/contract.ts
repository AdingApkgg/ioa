// 只描述已开放的资源接口，登录和换码端点通过签发者的发现文档获取。
const text = { type: "string" };
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const array = (items: unknown) => ({ type: "array", items });
const schemas = {
  Account: object({ sub: text, name: text, image: { type: ["string", "null"] } }),
  Grant: object({
    client_id: text,
    scopes: array(text),
    granted_at: { type: "string", format: "date-time" },
  }),
  Application: object({
    client_id: text,
    name: text,
    environment: { type: "string", enum: ["test", "production"] },
    publisher: text,
  }),
  Usage: object({
    client_id: text,
    rows: array(
      object({ action: text, status: { type: "integer" }, calls: { type: "integer", minimum: 0 } }),
    ),
  }),
  Problem: object({ error: text }),
};
const headers = {
  "X-Request-Id": {
    description: "网关生成的请求标识",
    schema: { type: "string", format: "uuid" },
    required: true,
  },
};
const response = (description: string, name: keyof typeof schemas) => ({
  description,
  headers,
  content: { "application/json": { schema: { $ref: `#/components/schemas/${name}` } } },
});
function operation(
  operationId: string,
  summary: string,
  scope: string | null,
  machine: boolean,
  result?: keyof typeof schemas,
) {
  return {
    operationId,
    summary,
    description: `${machine ? "机器" : "用户"}访问令牌${scope ? `，需要 ${scope}` : "，仅撤销当前令牌"}`,
    "x-ioa-scope": scope,
    "x-ioa-token": machine ? "machine" : "user",
    responses: {
      ...(result
        ? { "200": response("成功", result) }
        : { "204": { description: "已撤销，无响应体", headers } }),
      "401": response("令牌无效、过期或已撤销", "Problem"),
      ...(scope ? { "403": response("缺少权限", "Problem") } : {}),
      "429": response("请求过于频繁", "Problem"),
      "503": response("依赖暂时不可用", "Problem"),
    },
  };
}
export function openApi(origin: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "iOA 开放 API",
      version: "1.0.0",
      description: "每个调用只传访问令牌。申请令牌时 resource 为本站源地址加 /open/v1。",
    },
    servers: [{ url: origin }],
    security: [{ accessToken: [] }],
    paths: {
      "/open/v1/me": {
        get: operation("account", "读取账号摘要", "account:read", false, "Account"),
      },
      "/open/v1/grant": { get: operation("grant", "读取当前授权", "grant:read", false, "Grant") },
      "/open/v1/app": {
        get: operation("application", "读取本应用信息", "app:read", true, "Application"),
      },
      "/open/v1/usage": { get: operation("usage", "读取近七天用量", "usage:read", true, "Usage") },
      "/open/v1/app/revoke": { post: operation("revokeMachine", "撤销本次机器令牌", null, true) },
    },
    components: {
      securitySchemes: { accessToken: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
      schemas,
    },
  };
}
