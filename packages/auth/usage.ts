import { actions } from "./diagnostics";

// 只接收服务端计量点定义的动作。状态码只说明 HTTP 结果，重定向不代表用户同意。
export const operations = {
  authorize: actions.authorize,
  token: actions.token,
  refresh: actions.refresh,
  account: actions.me,
  grant: actions.grant,
  app: actions.app,
  usage: actions.usage,
};
export const outcomes = {
  normal: "2xx / 3xx",
  rejected: "其他 4xx",
  limited: "限流 429",
  failed: "服务错误 5xx",
};
export type Outcome = keyof typeof outcomes;
export type Operation = keyof typeof operations;
export type UsageWindow = "24h" | "7d";
export type Count = { action: Operation; status: number; calls: number };
export type Point = { at: number; rows: Count[] };
const hour = 3600000;
export function interval(window: UsageWindow, now: number) {
  const n = window === "24h" ? 24 : 7;
  const step = window === "24h" ? hour : 24 * hour;
  // 以北京时间对齐自然日，和服务器、浏览器各自的时区无关。
  const offset = 8 * hour;
  const start = Math.floor((now + offset) / step) * step - offset - (n - 1) * step;
  return { start, n, step };
}
export function outcome(status: number): Outcome {
  if (status >= 500) return "failed";
  if (status === 429) return "limited";
  return status >= 400 ? "rejected" : "normal";
}

export function series(
  window: UsageWindow,
  now: number,
  rows: { hour: Date; status: number; action: string; calls: number }[],
): Point[] {
  const { start, n, step } = interval(window, now);
  const groups = Array.from({ length: n }, (): Count[] => []);
  for (const row of rows) {
    const at = row.hour.getTime();
    const group = groups[Math.floor((at - start) / step)];
    if (
      !group ||
      at > now ||
      !Object.hasOwn(operations, row.action) ||
      row.status < 200 ||
      row.status > 599
    )
      continue;
    group.push({ action: row.action as Operation, status: row.status, calls: row.calls });
  }
  return groups.map((group, i) => ({ at: start + i * step, rows: breakdown(group) }));
}
export function totals(rows: Count[]) {
  const summary = { calls: 0, normal: 0, rejected: 0, limited: 0, failed: 0 };
  for (const r of rows) {
    summary.calls += r.calls;
    summary[outcome(r.status)] += r.calls;
  }
  return summary;
}
export function breakdown(rows: Count[]) {
  const result = new Map<string, Count>();
  for (const row of rows) {
    const key = row.action + row.status;
    const existing = result.get(key);
    if (existing) existing.calls += row.calls;
    else result.set(key, { ...row });
  }
  return [...result.values()].sort(
    (a, b) => b.calls - a.calls || a.status - b.status || a.action.localeCompare(b.action),
  );
}
