import type { RedisClient } from "bun";
import { issueFor, type Trace } from "../../packages/auth/diagnostics";

// 只在网关查到活动版本或验证了资源令牌之后关联请求。浏览器传入的追踪标头不参与归属判断。
const pending = new WeakMap<Request, { version: string; action: Trace["action"] }>();
export function track(req: Request, version: string, action: Trace["action"]) {
  pending.set(req, { version, action });
}
const key = (version: string) => `ioa:trace:${version}`;
const retain = `
redis.call("ZREMRANGEBYSCORE",KEYS[1],"-inf",ARGV[1]-3600000)
redis.call("ZADD",KEYS[1],ARGV[1],ARGV[2])
redis.call("ZREMRANGEBYRANK",KEYS[1],0,-61)
redis.call("EXPIRE",KEYS[1],3600)
return 1`;
export async function saveTrace(
  cache: RedisClient,
  req: Request,
  res: Response,
  id: string,
  duration: number,
) {
  const target = pending.get(req);
  if (!target) return;
  pending.delete(req);
  const at = Date.now();
  const code =
    res.status >= 400 && res.headers.get("content-type")?.includes("application/json")
      ? (
          await res
            .clone()
            .json()
            .catch(() => null)
        )?.error
      : undefined;
  const trace: Trace = {
    id,
    at,
    action: target.action,
    status: res.status,
    ms: Math.round(duration),
    issue: issueFor(res.status, code),
  };
  await cache.send("EVAL", [retain, "1", key(target.version), String(at), JSON.stringify(trace)]);
}
export async function readTraces(cache: RedisClient, version: string) {
  const rows = await cache.send("ZREVRANGEBYSCORE", [
    key(version),
    "+inf",
    String(Date.now() - 3600000),
    "LIMIT",
    "0",
    "60",
  ]);
  return (rows as string[]).map((raw) => JSON.parse(raw) as Trace);
}
