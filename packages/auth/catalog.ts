import { allowedScopes, machineScopes } from "./policy";

export const scopeInfo = {
  openid: ["确认你的身份", "获取你在此应用中的账号标识"],
  profile: ["查看基本资料", "读取昵称和头像"],
  "grant:read": ["查看本次授权", "仅查看此应用获批的权限和授权时间"],
  "account:read": ["读取账号摘要", "通过开放 API 获取账号标识、昵称和头像"],
  offline_access: ["在你离开后保持连接", "允许应用刷新访问令牌"],
  "app:read": ["读取应用信息", "只读当前应用的名称、环境和发布方"],
  "usage:read": ["读取调用统计", "只读当前客户端近七天的汇总用量"],
} satisfies Record<
  (typeof allowedScopes)[number] | (typeof machineScopes)[number],
  [string, string]
>;
export const quotaDefaults = { test: 30, production: 90 };
export const maxQuota = 600;
export function validLimit(n: unknown): n is number | null {
  return n === null || (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= maxQuota);
}
export const reportKinds = {
  data: "超出授权范围使用数据",
  deception: "诱导或强迫授权",
  spam: "骚扰或垃圾信息",
  impersonation: "冒充其他应用或机构",
};
export const reportStates = {
  pending: "已提交",
  investigating: "核查中",
  dismissed: "已结案，未暂停应用",
  paused: "已结案，已采取暂停措施",
};
export const catalog = {
  resource: "/open/v1",
  user: allowedScopes.map((scope) => ({
    scope,
    title: scopeInfo[scope][0],
    description: scopeInfo[scope][1],
  })),
  machine: machineScopes.map((scope) => ({
    scope,
    title: scopeInfo[scope][0],
    description: scopeInfo[scope][1],
  })),
  quotaDefaults,
};
