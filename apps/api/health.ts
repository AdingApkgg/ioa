import type { RedisClient } from "bun";
import { pool } from "../../packages/auth/auth";
import { alerts, type HealthSample } from "../../packages/auth/health";

// 告警只采集聚合量。用数据库时间计算心跳和积压，避免依赖容器时钟。
export async function serviceHealth(cache: RedisClient) {
  const [{ rows }, info] = await Promise.all([
    pool.query<Omit<HealthSample, "memoryPercent">>(`select
 (select greatest(0,floor(extract(epoch from now()-seen_at))::int) from ioa_service_pulse where name='worker') as "workerSeconds",
 (select count(*)::int from ioa_outbox where expires>now() and
  (state in ('failed','uncertain','rejected') or (state='pending' and due<now()-interval '5 minutes'))) as mail,
 (select count(*)::int from ioa_delivery where
  state='failed' or (state='pending' and due<now()-interval '5 minutes')) as webhook`),
    cache
      .send("INFO", ["memory"])
      .then(String)
      .catch(() => ""),
  ]);
  const used = Number(info.match(/^used_memory:(\d+)/m)?.[1]);
  const max = Number(info.match(/^maxmemory:(\d+)/m)?.[1]);
  const [counters] = rows;
  if (!counters) throw new Error("missing_service_sample");
  const sample = {
    ...counters,
    memoryPercent: max > 0 && Number.isFinite(used) ? Math.floor((used * 100) / max) : null,
  };
  return { ...sample, alerts: alerts(sample), at: Date.now() };
}
