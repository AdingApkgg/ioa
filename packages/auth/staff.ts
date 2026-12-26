export type StaffRole = "admin" | "reviewer" | "ops" | "auditor";
export const labels = {
  admin: "平台管理员",
  reviewer: "审核员",
  ops: "运维员",
  auditor: "审计员",
} as const;
export const adminPublisher = "iOA";
export function developerPublisher(
  role: StaffRole | null,
  profile?: { status: string; publisher: string },
) {
  if (role && role !== "admin") return null;
  if (profile?.status === "approved") return profile.publisher;
  return role === "admin" ? adminPublisher : null;
}
export function permissions(role: StaffRole | null) {
  const admin = role === "admin";
  return {
    review: admin || role === "reviewer",
    service: admin || role === "ops",
    audit: admin || role === "auditor",
    moderate: admin,
  };
}
// 操作名称和 HTTP 方法同时匹配，新增路由默认拒绝。
export function allowedAdmin(
  role: StaffRole | null,
  method: string,
  action: string,
  operation?: unknown,
) {
  const p = permissions(role);
  if (method === "GET" && action === "workspace") return p.review || p.audit || p.service;
  if (method === "GET")
    return action === "reviews" || action === "reports"
      ? p.review
      : action === "operations" && (p.audit || p.service);
  if (method !== "POST") return false;
  if (action === "reviews" || action === "developers") return p.review;
  if (action === "status" || action === "quotas" || action === "policy") return p.moderate;
  if (action === "reports")
    return operation === "investigate"
      ? p.review
      : p.moderate && (operation === "pause" || operation === "dismiss");
  if (action === "moderate")
    return operation === "retry"
      ? p.service
      : p.moderate && ["ban", "unban", "restore"].some((v) => v === operation);
  return false;
}
