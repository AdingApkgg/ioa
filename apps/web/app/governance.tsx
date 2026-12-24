import { Flag } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, useRevalidator } from "react-router";
import { maxQuota, quotaDefaults, reportKinds, reportStates } from "../../../packages/auth/catalog";
import type { myReports, reportQueue } from "../../api/governance";
import type { Snapshot } from "../../api/management";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { post } from "./lib/api";

type Reports = Awaited<ReturnType<typeof myReports>>;
type Queue = Awaited<ReturnType<typeof reportQueue>>;
const date = (at: Date) => new Date(at).toLocaleString("zh-CN", { hour12: false });
function Operation({
  path,
  body,
  children,
  title,
  confirm,
}: {
  path: string;
  body: (data: FormData) => Record<string, unknown>;
  children: ReactNode;
  title: string;
  confirm?: (data: FormData) => string;
}) {
  const refresh = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const values = new FormData(e.currentTarget);
        if (confirm && !window.confirm(confirm(values))) return;
        setBusy(true);
        setMessage("");
        try {
          await post(path, body(values));
          await refresh.revalidate();
        } catch (e) {
          setMessage((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
      <div className="actions">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "正在提交…" : title}
        </Button>
      </div>
      {message && <p role="alert">{message}</p>}
    </form>
  );
}
export function Quota({ v, editable }: { v: Snapshot["versions"][number]; editable: boolean }) {
  const fallback = quotaDefaults[v.environment];
  const display = `每分钟 ${v.perMinute ?? fallback} 次${v.perMinute === null ? " · 默认" : ""}`;
  if (!editable) return <p className="quota-read">资源读取配额 · {display}</p>;
  return (
    <details className="quota">
      <summary>资源读取配额 · {display}</summary>
      <p>
        同一环境的读取接口共用额度，变更立即生效。留空恢复默认的 {fallback}{" "}
        次，当前窗口已用次数保留。
      </p>
      <Operation
        key={v.quotaVersion ?? 0}
        path="admin/quotas"
        title="保存配额"
        body={(values) => ({
          appId: v.appId,
          id: v.id,
          environment: v.environment,
          version: v.quotaVersion ?? 0,
          perMinute: values.get("limit") ? Number(values.get("limit")) : null,
          reason: values.get("reason"),
        })}
      >
        <label htmlFor={`limit-${v.id}`}>
          每分钟请求上限
          <Input
            id={`limit-${v.id}`}
            type="number"
            name="limit"
            min={1}
            max={maxQuota}
            step={1}
            defaultValue={v.perMinute ?? ""}
            placeholder={String(fallback)}
          />
        </label>
        <label htmlFor={`quota-reason-${v.id}`}>
          变更原因
          <Input id={`quota-reason-${v.id}`} name="reason" maxLength={150} required />
        </label>
      </Operation>
    </details>
  );
}
export function ReportForm({ grant, rows }: { grant: Snapshot["grants"][number]; rows: Reports }) {
  const existing = rows.find(
    (r) =>
      r.revisionId === grant.revisionId && (r.status === "pending" || r.status === "investigating"),
  );
  if (existing) return <p role="status">举报进度 · {reportStates[existing.status]}</p>;
  return (
    <details>
      <summary>举报此应用</summary>
      <p>举报会关联这次授权。提交后仍可单独撤销授权，并在下方查看处理进度。</p>
      <Operation
        path="me/reports"
        title="提交举报"
        body={(values) => ({ grantId: grant.id, category: values.get("category") })}
      >
        <label>
          举报类型
          <select name="category" required defaultValue="">
            <option value="" disabled>
              选择遇到的问题
            </option>
            {Object.entries(reportKinds).map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </Operation>
    </details>
  );
}
export function MyReports({ rows }: { rows: Reports }) {
  if (!rows.length) return null;
  return (
    <section className="sheet my-reports">
      <h2>
        <Flag />
        我的举报
      </h2>
      <small>最近 30 条处理记录。举报结果不代表当前授权状态。</small>
      {rows.map((r) => (
        <div className="entry" key={r.id}>
          <div className="row">
            <strong>
              {r.name} · {r.environment === "test" ? "测试" : "正式"}
            </strong>
            <span className="pill">{reportStates[r.status]}</span>
          </div>
          <p>{reportKinds[r.category]}</p>
          <small>
            更新于 {date(r.updatedAt)} · 单号 {r.id}
          </small>
        </div>
      ))}
    </section>
  );
}
export function ReportQueue({ rows, admin }: { rows: Queue; admin: boolean }) {
  if (!rows.length) return null;
  return (
    <section className="sheet reports">
      <div className="row">
        <h2>
          <Flag />
          应用举报
        </h2>
        <span className="pill">{rows.length} 条待处理</span>
      </div>
      <p>按提交时间显示最早的 50 条。仅管理员可结案，暂停会影响该应用的全部环境。</p>
      <div className="versions">
        {rows.map((r) => (
          <article className="entry" key={r.id + r.status}>
            <div className="row">
              <strong>
                {r.name} · {r.environment === "test" ? "测试" : "正式"}
              </strong>
              <span className="pill">{reportStates[r.status]}</span>
            </div>
            <p>{reportKinds[r.category]}</p>
            <small>
              提交于 {date(r.createdAt)} · 版本 {r.digest.slice(0, 16)}
            </small>
            <p>
              <small>单号 {r.id}</small>
            </p>
            {(r.paused || r.versionStatus !== "active") && (
              <p className="notice">该版本已停用或更换，请核对后结案。</p>
            )}
            {(admin || r.status === "pending") && (
              <Operation
                path="admin/reports"
                title="提交处理"
                body={(values) => ({
                  id: r.id,
                  expected: r.status,
                  action: values.get("action"),
                  reason: values.get("reason"),
                })}
                confirm={(values) =>
                  values.get("action") === "pause"
                    ? `确认暂停「${r.name}」所有环境并结案？`
                    : "确认提交这次处理？"
                }
              >
                <label>
                  处理方式
                  <select name="action" required defaultValue="">
                    <option value="" disabled>
                      选择处理方式
                    </option>
                    {r.status === "pending" && <option value="investigate">开始核查</option>}
                    {admin && !r.paused && r.versionStatus === "active" && (
                      <option value="pause">暂停应用并结案</option>
                    )}
                    {admin && <option value="dismiss">结案，不执行暂停</option>}
                  </select>
                </label>
                <label htmlFor={`report-reason-${r.id}`}>
                  内部处理依据
                  <Input
                    id={`report-reason-${r.id}`}
                    required
                    name="reason"
                    maxLength={150}
                    placeholder="不填写用户隐私、凭据或链接"
                  />
                </label>
              </Operation>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
export function CatalogLink() {
  return (
    <Link className="sub-link" to="/docs#catalog">
      查看资源与权限目录
    </Link>
  );
}
