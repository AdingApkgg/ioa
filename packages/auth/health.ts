export const alertText = {
  worker: "超过 60 秒未收到 worker 心跳，请检查任务进程和数据库连接。",
  mail: "有未过期的失败邮件或延迟超过 5 分钟的任务，请检查投递渠道。",
  webhook: "有失败或延迟超过 5 分钟的 Webhook，请检查订阅端。",
  memory: "Valkey 内存使用已达上限的 85%，请检查容量。",
  unknown: "暂时无法读取 Valkey 内存数据。",
};
export type HealthSample = {
  workerSeconds: number | null;
  mail: number;
  webhook: number;
  memoryPercent: number | null;
};
export function alerts(s: HealthSample) {
  const result: (keyof typeof alertText)[] = [];
  if (s.workerSeconds === null || s.workerSeconds > 60) result.push("worker");
  if (s.mail > 0) result.push("mail");
  if (s.webhook > 0) result.push("webhook");
  if (s.memoryPercent === null) result.push("unknown");
  else if (s.memoryPercent >= 85) result.push("memory");
  return result;
}
