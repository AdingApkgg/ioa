import { ArrowLeft, ArrowUpRight, ChartColumn, Download, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Link, redirect, useLoaderData, useRevalidator, useSearchParams } from "react-router";
import { quotaDefaults } from "../../../packages/auth/catalog";
import {
  breakdown,
  type Count,
  type Outcome,
  operations,
  outcome,
  outcomes,
  totals,
  type UsageWindow,
} from "../../../packages/auth/usage";
import type { usageTrend } from "../../api/usage";
import { AppMark } from "./components/app-icon";
import { Button } from "./components/ui/button";
import { type Clients, environmentName, number } from "./components/usage-summary";
import "./workspace.css";

type Report = Awaited<ReturnType<typeof usageTrend>>;
export async function clientLoader({ request }: { request: Request }) {
  const params = new URL(request.url).searchParams;
  const window: UsageWindow = params.get("window") === "24h" ? "24h" : "7d";
  const fetchReport = async (url: string) => {
    const r = await fetch(`/api/v1/developer/usage${url}`, {
      cache: "no-store",
      signal: request.signal,
    });
    if (r.status === 401) throw redirect("/login");
    if (r.status === 403) throw redirect("/security");
    if (!r.ok) throw new Error(r.status === 404 ? "missing" : "failed");
    return r.json();
  };
  let clients: Clients = [];
  try {
    clients = await fetchReport("");
    const id = params.get("client_id");
    const client = id === null ? clients[0] : clients.find((c) => c.clientId === id);
    if (!client) return { clients, window, issue: id === null ? "empty" : "missing" };
    const report: Report = await fetchReport(
      `?${new URLSearchParams({ client_id: client.clientId, window })}`,
    );
    return { clients, window, client, report };
  } catch (error) {
    if (error instanceof Response || request.signal.aborted) throw error;
    return {
      clients,
      window,
      issue: error instanceof Error && error.message === "missing" ? "missing" : "failed",
    };
  }
}

const keys = Object.keys(outcomes) as Outcome[];
function stamp(t: number, part: "date" | "hour" | "full" = "full") {
  const local = new Date(t + 8 * 3600000).toISOString();
  if (part === "hour") return local.slice(11, 13);
  const day = local.slice(5, 10).replace("-", "/");
  return part === "date" ? day : `${day} ${local.slice(11, 16)}`;
}
const percent = (value: number, total: number) =>
  total ? `${((100 * value) / total).toFixed(1)}%` : "—";
function saveCsv(rows: { at: number; rows: Count[] }[], window: UsageWindow) {
  // 只导出时间、固定的动作和数字，不拼接应用自定义文本或客户端标识。
  const data = [
    "北京时间,操作,HTTP 状态码,调用次数",
    ...rows.flatMap((p) =>
      p.rows.map((r) =>
        [
          new Date(p.at + 8 * 3600000)
            .toISOString()
            .slice(0, window === "7d" ? 10 : 16)
            .replace("T", " "),
          operations[r.action],
          r.status,
          r.calls,
        ].join(","),
      ),
    ),
  ].join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff", data], { type: "text/csv;charset=utf-8" }));
  link.download = `ioa-usage-${window}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Activity({ report }: { report: Report }) {
  const [action, setAction] = useState("");
  const [category, setCategory] = useState<Outcome | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const hourly = report.window === "24h";
  const label = (at: number) => stamp(at, hourly ? "full" : "date");
  const points = report.points.map((p) => {
    const rows = p.rows.filter(
      (r) => (!action || r.action === action) && (!category || outcome(r.status) === category),
    );
    return { at: p.at, rows, summary: totals(rows) };
  });
  const peak = Math.max(1, ...points.map((p) => p.summary.calls));
  const total = totals(
    report.points.flatMap((p) => p.rows.filter((r) => !action || r.action === action)),
  );
  const shown = points.reduce((n, p) => n + p.summary.calls, 0);
  const marked = points.find((p) => p.at === selected);
  const visible = marked ? [marked] : points;
  const rows = breakdown(visible.flatMap((p) => p.rows));
  const calls = marked?.summary.calls ?? shown;
  const filtered = !!action || category !== null;
  return (
    <>
      <section className="sheet usage-plot">
        <div className="row">
          <h2>
            <ChartColumn />
            调用趋势
          </h2>
          <label className="usage-operation">
            操作
            <select
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setSelected(null);
              }}
            >
              <option value="">全部操作</option>
              {Object.entries(operations).map(([key, text]) => (
                <option key={key} value={key}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="usage-metrics" aria-live="polite">
          <div>
            调用总量<strong data-total="calls">{number(total.calls)}</strong>
          </div>
          <div>
            4xx（不含限流）<strong data-total="rejected">{number(total.rejected)}</strong>
          </div>
          <div>
            限流次数<strong data-total="limited">{number(total.limited)}</strong>
          </div>
          <div>
            5xx 错误率<strong data-total="failed">{percent(total.failed, total.calls)}</strong>
          </div>
        </div>
        <fieldset className="usage-legend" aria-label="按响应状态筛选">
          <button
            type="button"
            aria-pressed={!category}
            onClick={() => {
              setCategory(null);
              setSelected(null);
            }}
          >
            全部状态
          </button>
          {keys.map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={category === k}
              onClick={() => {
                setCategory(category === k ? null : k);
                setSelected(null);
              }}
            >
              <i className={k} />
              {outcomes[k]}
            </button>
          ))}
        </fieldset>
        {shown ? (
          <>
            <div className="usage-scale">最高 {number(peak)} 次</div>
            <fieldset className="usage-bars" aria-label="选择时段查看明细">
              {points.map(({ at, summary }, i) => {
                const text = [
                  label(at),
                  `${number(summary.calls)} 次`,
                  ...keys
                    .filter((k) => summary[k])
                    .map((k) => `${outcomes[k]} ${number(summary[k])} 次`),
                ].join(" · ");
                return (
                  <button
                    type="button"
                    key={at}
                    title={text}
                    aria-label={text}
                    aria-pressed={at === marked?.at}
                    onClick={() => setSelected(at === marked?.at ? null : at)}
                  >
                    <span className="usage-bar">
                      {keys.map((k) => (
                        <i
                          key={k}
                          className={k}
                          style={{ height: `${(summary[k] / peak) * 100}%` }}
                        />
                      ))}
                    </span>
                    <small>
                      {hourly
                        ? i % 4 === 0 || i === 23
                          ? stamp(at, "hour")
                          : ""
                        : stamp(at, "date")}
                    </small>
                  </button>
                );
              })}
            </fieldset>
            <p className="usage-caption">
              北京时间 · {stamp(points[0]?.at ?? report.now)} 至 {stamp(report.now)}。选择
              {hourly ? "小时" : "日期"}查看明细，最后一列仍在累计。
            </p>
          </>
        ) : (
          <p className="notice" role="status">
            {filtered
              ? "当前筛选条件下没有调用。"
              : "这段时间还没有调用。完成接入后，刷新查看数据。"}
          </p>
        )}
      </section>
      <section className="sheet">
        <div className="row">
          <h2 className="usage-count" aria-live="polite">
            {marked ? label(marked.at) : "全部时段"} · <span>{number(calls)} 次</span>
          </h2>
          <div className="actions">
            {marked && (
              <Button size="sm" variant="outline" onClick={() => setSelected(null)}>
                全部时段
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={!calls}
              onClick={() => saveCsv(visible, report.window)}
            >
              <Download />
              导出 CSV
            </Button>
          </div>
        </div>
        {rows.length ? (
          <table className="usage-table">
            <caption className="sr-only">各操作的 HTTP 响应次数和占比</caption>
            <thead>
              <tr>
                <th>操作</th>
                <th>HTTP</th>
                <th>次数</th>
                <th>占比</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.action + r.status}>
                  <th scope="row">{operations[r.action]}</th>
                  <td>
                    <i className={outcome(r.status)} />
                    {r.status}
                  </td>
                  <td>{number(r.calls)}</td>
                  <td>{percent(r.calls, calls)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>暂无明细。</p>
        )}
        <details>
          <summary>统计口径与排查建议</summary>
          <p>
            仅统计可归属到当前生效客户端的授权请求、令牌签发与刷新、账号摘要、授权范围、应用信息和调用统计。按
            HTTP 响应计次，重定向不代表用户同意，次数也不等同于用户数。
          </p>
          <p>
            429 请遵循 Retry-After，其他 4xx 可在调试台核对权限和接入参数。出现 5xx 请记录请求
            ID。导出仅包含所选范围的时间、操作、状态码和次数。
          </p>
        </details>
      </section>
    </>
  );
}

export default function UsagePage() {
  const data = useLoaderData<typeof clientLoader>();
  const [, setParams] = useSearchParams();
  const refresh = useRevalidator();
  const { clients, window, client, report } = data;
  const choose = (client_id: string, window: UsageWindow) =>
    setParams({ client_id, window }, { preventScrollReset: true });
  return (
    <main className="workspace usage-page">
      <div className="wrap">
        <div className="row usage-nav">
          <Link to="/developer#usage">
            <ArrowLeft />
            开发者中心
          </Link>
          <Button
            size="sm"
            variant="outline"
            disabled={refresh.state === "loading"}
            onClick={() => refresh.revalidate()}
          >
            <RefreshCw />
            刷新
          </Button>
        </div>
        <div className="row usage-title">
          <h1>用量与错误趋势</h1>
          {client && (
            <Link to={`/developer/debug?client_id=${encodeURIComponent(client.clientId)}`}>
              接入调试台 <ArrowUpRight />
            </Link>
          )}
        </div>
        {!!clients.length && (
          <div className="usage-controls">
            {client && <AppMark icon={client.icon} />}
            <label>
              应用和环境
              <select
                value={client?.clientId ?? ""}
                onChange={(e) => choose(e.target.value, window)}
              >
                {!client && (
                  <option value="" disabled>
                    请选择客户端
                  </option>
                )}
                {clients.map((c) => (
                  <option key={c.clientId} value={c.clientId}>
                    {environmentName(c)} · …{c.clientId.slice(-8)} · {c.name}
                  </option>
                ))}
              </select>
            </label>
            {client && (
              <fieldset className="usage-period" aria-label="时间范围">
                {(["24h", "7d"] as const).map((w) => (
                  <button
                    type="button"
                    key={w}
                    aria-pressed={window === w}
                    onClick={() => choose(client.clientId, w)}
                  >
                    {w === "24h" ? "近 24 小时" : "近 7 天"}
                  </button>
                ))}
              </fieldset>
            )}
          </div>
        )}
        {client && report ? (
          <>
            <p className="usage-quota">
              资源读取配额每分钟 {client.quota ?? quotaDefaults[client.environment]} 次 · 数据更新于{" "}
              {stamp(report.now)}（北京时间）
            </p>
            <Activity key={client.clientId + window} report={report} />
          </>
        ) : (
          <section className="sheet">
            <p role="status">
              {data.issue === "empty"
                ? "暂无生效的客户端。"
                : data.issue === "missing"
                  ? "该客户端不可用或你无权查看。"
                  : "读取统计失败，请稍后刷新重试。"}
            </p>
          </section>
        )}
      </div>
    </main>
  );
}
