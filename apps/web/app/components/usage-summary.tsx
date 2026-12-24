import { ArrowUpRight, ChartColumn } from "lucide-react";
import { Link } from "react-router";
import type { usageSummary } from "../../../api/usage";
import { AppMark } from "./app-icon";

export type Clients = Awaited<ReturnType<typeof usageSummary>>;
export const environmentName = (row: Clients[number]) =>
  row.environment === "production" ? "正式" : "测试";
export const number = (n: number) => n.toLocaleString("zh-CN");

export function UsageSummary({ rows }: { rows: Clients | null }) {
  return (
    <section className="sheet usage-overview" id="usage">
      <h2>
        <ChartColumn />近 7 天调用
      </h2>
      {rows === null ? (
        <p role="status">
          用量暂时不可用。
          <Link className="text-primary" to="/developer/usage">
            重新读取
          </Link>
        </p>
      ) : rows.length === 0 ? (
        <p>暂无可查看的客户端。版本生效后可在这里查看用量。</p>
      ) : (
        <>
          <p>按北京时间统计当前生效版本。点击应用查看各时段的请求和错误。</p>
          {rows.map((row) => (
            <Link
              key={row.clientId}
              className="usage-link"
              to={`/developer/usage?client_id=${encodeURIComponent(row.clientId)}`}
            >
              <AppMark icon={row.icon} />
              <strong>
                {row.name} · {environmentName(row)}
                <small>…{row.clientId.slice(-8)}</small>
              </strong>
              <span>{number(row.calls)} 次调用</span>
              <span>{number(row.errors)} 次错误</span>
              <span>{number(row.limited)} 次限流</span>
              <ArrowUpRight aria-hidden="true" />
            </Link>
          ))}
        </>
      )}
    </section>
  );
}
