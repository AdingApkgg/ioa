export const allowedScopes = [
  "openid",
  "profile",
  "offline_access",
  "account:read",
  "grant:read",
] as const;
export const machineScopes = ["app:read", "usage:read"] as const;

export function applicationPermission(action: string, isOperator: boolean) {
  return isOperator && ["create", "read", "update", "list"].includes(action);
}

// 保留签名覆盖的参数，不能信任浏览器追加的名称、回调或权限。
export function signedParameters(params: URLSearchParams) {
  const fields = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  return new URLSearchParams([...params].filter(([key]) => fields.has(key)));
}
export function validConsent(params: URLSearchParams, callback: string) {
  const scopes = params.get("scope")?.split(" ") ?? [];
  return (
    ["scope", "client_id", "redirect_uri"].every((key) => params.getAll(key).length === 1) &&
    params.get("redirect_uri") === callback &&
    !params.has("claims") &&
    scopes.includes("openid") &&
    scopes.every((s) => allowedScopes.some((allowed) => allowed === s))
  );
}
