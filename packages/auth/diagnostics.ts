export const actions = {
  authorize: "授权请求",
  consent: "授权确认",
  deny: "拒绝授权",
  token: "令牌签发",
  refresh: "刷新令牌",
  device: "申请设备码",
  userinfo: "用户信息",
  me: "账号摘要",
  grant: "授权范围",
  app: "应用信息",
  usage: "调用统计",
  revoke: "撤销机器令牌",
};
export const hints = {
  invalid_request: "核对回调、PKCE S256 和必填参数，避免重复参数。",
  invalid_target: "resource 应与当前站点的资源地址完全一致。",
  invalid_scope: "检查权限拼写、重复项和当前版本的审批范围。",
  insufficient_scope: "重新申请所需权限，并确认用户已同意。",
  invalid_client: "确认客户端身份与密钥属于同一环境。",
  invalid_grant: "检查授权码是否过期或已使用、PKCE 校验值及刷新令牌轮换。",
  unauthorized_client: "检查版本类型、授权方式和启用状态。",
  access_denied: "用户拒绝或账号未获准访问，请尊重用户选择。",
  authorization_pending: "设备仍待用户确认，请按指定间隔轮询。",
  slow_down: "设备轮询过快，请将后续间隔增加 5 秒。",
  expired_token: "设备码过期，请重新发起。",
  rate_limited: "按 Retry-After 等待后再试。",
  unavailable: "服务暂时不可用，请保留请求 ID 联系平台。",
  rejected: "检查请求参数，若仍失败请提供请求 ID。",
};
export type Trace = {
  id: string;
  at: number;
  action: keyof typeof actions;
  status: number;
  ms: number;
  issue: keyof typeof hints | null;
};
export function issueFor(status: number, error: unknown): Trace["issue"] {
  if (status < 400) return null;
  if (status >= 500) return "unavailable";
  if (status === 429) return "rate_limited";
  return typeof error === "string" && Object.hasOwn(hints, error)
    ? (error as keyof typeof hints)
    : "rejected";
}
type Client = { kind: string; callback: string; scopes: string[] };
export const usesCallback = (kind: string) => !["machine", "device"].includes(kind);
export function diagnose(
  client: Client,
  site: string,
  form: { issuer: string; resource: string; callback: string; scope: string; pkce: string },
) {
  const problems: string[] = [];
  if (form.issuer !== `${site}/api/auth`) problems.push(`签发者不匹配，请使用 ${site}/api/auth`);
  if (form.resource !== `${site}/open/v1`) problems.push(`资源地址不匹配，请使用 ${site}/open/v1`);
  if (usesCallback(client.kind)) {
    if (form.callback !== client.callback)
      problems.push("回调地址与已审核版本不一致，请核对路径和末尾斜杠。");
    if (form.pkce !== "S256") problems.push("授权码流程必须使用 S256。");
  }
  const scopes = form.scope.split(" ");
  if (client.kind !== "machine" && !scopes.includes("openid"))
    problems.push("用户授权必须包含 openid。");
  if (scopes.some((v) => !client.scopes.includes(v)))
    problems.push("请只填写已审核的权限，用单个空格分隔。");
  if (new Set(scopes).size !== scopes.length) problems.push("请移除重复权限。");
  return problems;
}
