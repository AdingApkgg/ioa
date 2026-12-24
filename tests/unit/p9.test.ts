import { describe, expect, it } from "vitest";
import { breakdown, interval, series, totals } from "../../packages/auth/usage";

const now = Date.parse("2026-12-31T16:12:00Z");
const count = (iso: string, calls = 1, action = "app", status = 200) => ({
  hour: new Date(`${iso}Z`),
  calls,
  action,
  status,
});
describe("P9 开发者用量", () => {
  it("北京时间跨年后从当日零时累计，保留六个完整自然日并补零", () => {
    const days = series("7d", now, [
      count("2026-12-25T15:00", 999),
      count("2026-12-25T16:00", 6),
      count("2026-12-31T15:00", 2),
      count("2026-12-31T16:00", 3),
      count("2026-12-31T17:00", 999),
    ]);
    expect(days.map((p) => totals(p.rows).calls)).toEqual([6, 0, 0, 0, 0, 2, 3]);
    expect(days[0]?.at).toBe(Date.parse("2026-12-26T00:00:00+08:00"));
  });
  it("小时图只展示当前及前 23 个整点", () => {
    const points = series("24h", now, [
      count("2026-12-30T16:00", 8),
      count("2026-12-30T17:00", 7),
      count("2026-12-31T16:00", 9),
    ]);
    expect(points).toHaveLength(24);
    expect(points[0]?.rows[0]?.calls).toBe(7);
    expect(points.at(-1)?.rows[0]?.calls).toBe(9);
    expect(totals(points.flatMap((p) => p.rows)).calls).toBe(16);
  });
  it("分开统计限流、其他 4xx 和服务失败，拒绝未知动作", () => {
    const points = series(
      "24h",
      now,
      [200, 302, 400, 403, 429, 500, 503]
        .map((n) => count("2026-12-31T16:00", 1, "token", n))
        .concat(
          count("2026-12-31T16:00", 100, "__proto__"),
          count("2026-12-31T16:00", 100, "email@example.test"),
        ),
    );
    expect(totals(points.flatMap((p) => p.rows))).toEqual({
      calls: 7,
      normal: 2,
      rejected: 2,
      limited: 1,
      failed: 2,
    });
  });
  it("七天内超过 500 组仍汇总完整，按操作与状态合并且不改变输入", () => {
    const { start } = interval("7d", now);
    const data = Array.from({ length: 144 }, (_, i) =>
      [200, 400, 429, 503].map((status) => ({
        hour: new Date(start + i * 3600000),
        calls: 4,
        action: "grant",
        status,
      })),
    ).flat();
    const points = series("7d", now, data);
    const rows = points.flatMap((p) => p.rows);
    const before = structuredClone(rows);
    expect(breakdown(rows).map((row) => row.calls)).toEqual([576, 576, 576, 576]);
    expect(rows).toEqual(before);
  });
});
