import { Activity, ChevronDown, Flag, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import { reportKinds, reportStates } from "../../../packages/auth/catalog";
import { alertText } from "../../../packages/auth/health";
import { loginReasons, loginSteps } from "../../../packages/auth/login-failure";
import { permissions, type StaffRole } from "../../../packages/auth/staff";
import type { reportQueue } from "../../api/governance";
import type { operations } from "../../api/security";
import { Applications, CatalogLink } from "./applications";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Operation } from "./governance";
import { post } from "./lib/api";
import { actionLabel, date, Task } from "./security-tasks";
import { loadWorkspace, Workspace } from "./workspace";

export const clientLoader = () => loadWorkspace("admin");
export default function Admin() {
  const { section, data, queue, extra } = useLoaderData<typeof clientLoader>();
  const can = permissions(data.role);
  return (
    <Workspace section={section} data={data}>
      {can.review && <ReportQueue rows={queue} admin={can.moderate} />}
      {can.review && <Applications data={data} admin />}
      <CatalogLink />
      {extra && data.role && <Operations data={extra as Ops} role={data.role} />}
    </Workspace>
  );
}

type Queue = Awaited<ReturnType<typeof reportQueue>>;
function ReportQueue({ rows, admin }: { rows: Queue; admin: boolean }) {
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
type Ops = Awaited<ReturnType<typeof operations>>;
const mailboxNames: Record<string, string> = {
  qq: "QQ 邮箱",
  "163": "163 邮箱",
  gmail: "Gmail",
  outlook: "Outlook",
  other: "其他邮箱",
};
const providerNames: Record<string, string> = {
  ahasend: "AhaSend",
  brevo: "Brevo",
  mailjet: "Mailjet",
  mailtrap: "Mailtrap",
  resend: "Resend",
  smtp2go: "SMTP2GO",
  smtp: "自定义",
};
type QualityRow = NonNullable<Ops["mailQuality"]>[number];

function MailRoute({ row }: { row: QualityRow }) {
  const http = row.transport === "http";
  const score = row.score === null ? (http ? "样本不足" : "不评分") : `${row.score} 分`;
  const details = [
    ["尝试发送", row.attempts],
    ["服务商受理", row.accepted],
    ["对端接收", http ? row.delivered : "—"],
    ["60 秒内接收", http ? row.fast : "—"],
    ["注册邮件", row.signups],
    ["完成注册验证", row.verified],
    ["60 秒内验证", row.verifiedFast],
    ["受理满 60 秒", row.mature],
    ["硬退信", http ? row.bounced : "—"],
    ["投诉", http ? row.complaints : "—"],
    ["延迟", http ? row.deferred : "—"],
    ["服务商拦截", http ? row.suppressed : "—"],
    ["发送失败", row.failed],
    ["结果不明", row.uncertain],
    ["通道不可用", row.unavailable],
  ] as const;
  return (
    <details className="mail-route">
      <summary>
        <span className="mail-provider">
          <strong>{providerNames[row.provider] ?? row.provider}</strong>
          <small>{row.transport.toUpperCase()}</small>
          {row.coolingSeconds > 0 && (
            <span className="pill rejected">该通道冷却 {row.coolingSeconds} 秒</span>
          )}
        </span>
        <span>
          <small>接收 / 受理</small>
          {http ? row.delivered : "—"} / {row.accepted}
        </span>
        <span>
          <small>接收耗时 P95</small>
          {row.p95Seconds === null ? "—" : `${row.p95Seconds} 秒`}
        </span>
        <span>
          <small>实测评分</small>
          {score}
        </span>
        <ChevronDown aria-hidden="true" />
      </summary>
      <dl>
        {details.map(([name, count]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function MailQuality({ rows }: { rows: QualityRow[] }) {
  const total = (key: "attempts" | "accepted" | "delivered" | "verified") =>
    rows.reduce((sum, row) => sum + row[key], 0);
  const groups = new Map<string, QualityRow[]>();
  for (const row of rows) {
    const group = groups.get(row.group);
    if (group) group.push(row);
    else groups.set(row.group, [row]);
  }
  return (
    <section className="entry mail-quality">
      <h3>邮件投递质量</h3>
      {!rows.length ? (
        <p>近 24 小时暂无发信记录。</p>
      ) : (
        <>
          <p>
            近 24 小时尝试发送 <strong>{total("attempts")}</strong> 次，服务商受理{" "}
            <strong>{total("accepted")}</strong> 封，收到对端接收回执{" "}
            <strong>{total("delivered")}</strong> 封，完成注册验证{" "}
            <strong>{total("verified")}</strong> 次。
          </p>
          <p>
            对端接收只表示收件服务器已接收，无法确认是否进入收件箱。接收耗时从入队起算。 SMTP
            无回执数据。HTTP 通道有 5 个有效样本后显示实测评分，不含额度和人工偏好。
          </p>
          {Array.from(groups, ([group, channels]) => (
            <section key={group} className="mail-group">
              <h4>{mailboxNames[group] ?? group}</h4>
              {channels.map((row) => (
                <MailRoute key={`${row.provider}-${row.transport}`} row={row} />
              ))}
            </section>
          ))}
        </>
      )}
    </section>
  );
}

function Operations({ data, role }: { data: Ops; role: StaffRole }) {
  const can = permissions(role);
  const refresh = useRevalidator();
  const [query, setQuery] = useState("");
  const h = data.health;
  const recent = data.recent.filter((r) =>
    [
      r.requestId,
      r.action,
      r.target,
      r.actor,
      r.provider,
      r.result,
      r.failure?.reason,
      r.failure?.step,
      r.failure && loginReasons[r.failure.reason],
      r.failure && loginSteps[r.failure.step],
      r.failure?.status.toString(),
      actionLabel(r),
    ].some((s) => s?.includes(query.trim())),
  );
  const history = data.history.filter((r) =>
    [r.target, r.action, r.userId].some((s) => s.includes(query.trim())),
  );
  return (
    <section className="sheet">
      <div className="row">
        <h2>
          <Activity />
          {can.service ? "运行概况" : "事件查询"}
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={refresh.state === "loading"}
          onClick={() => refresh.revalidate()}
        >
          <RefreshCw />
          刷新
        </Button>
      </div>
      {can.service && h && (
        <>
          <div className="row">
            <span className={`pill ${h.alerts.length ? "rejected" : "active"}`}>
              {h.alerts.length ? `${h.alerts.length} 项告警` : "服务正常"}
            </span>
            <small>采样于 {date(new Date(h.at))}</small>
          </div>
          <div className="service-cards">
            <div>
              <small>Worker 心跳</small>
              <strong>{h.workerSeconds === null ? "未上报" : `${h.workerSeconds} 秒前`}</strong>
            </div>
            <div>
              <small>Valkey 内存</small>
              <strong>{h.memoryPercent === null ? "未知" : `${h.memoryPercent}%`}</strong>
            </div>
            <div>
              <small>异常邮件</small>
              <strong>{h.mail}</strong>
            </div>
            <div>
              <small>异常 Webhook</small>
              <strong>{h.webhook}</strong>
            </div>
          </div>
          {h.alerts.length > 0 && (
            <ul className="notice" role="alert">
              {h.alerts.map((a) => (
                <li key={a}>{alertText[a]}</li>
              ))}
            </ul>
          )}
          <p>邮件队列 · {data.queue.map((q) => `${q.state} ${q.total}`).join(" / ") || "空"}</p>
          {data.failures.map((j) => (
            <Task
              key={j.id}
              title={`重试 ${j.kind}`}
              run={() => post("admin/moderate", { id: j.id, action: "retry", reason: "人工重试" })}
            />
          ))}
          <MailQuality rows={data.mailQuality ?? []} />
          {data.capacity?.length > 0 && (
            <details>
              <summary>通道预算与切换</summary>
              <p>
                仅统计 iOA 的发送尝试，按最近 24 小时和 31
                天滚动估算。其他项目共用的额度请在服务商后台核实。
              </p>
              {data.capacity.map((r) => (
                <article className="info-section" key={r.name}>
                  <strong>{providerNames[r.name] ?? r.name}</strong>
                  <p>
                    日剩余 {r.day ?? "—"} · 月剩余 {r.month ?? "—"} · 24 小时切入 {r.switched} 次 ·
                    冷却 {r.cooling} 秒
                  </p>
                </article>
              ))}
            </details>
          )}
          {data.policy && (
            <details>
              <summary>注册与发信设置</summary>
              <p>
                部署模式为{data.openAllowed ? "公开" : "仅限邀请"}。
                {data.paused ? "注册邮件已触发临时冷却。" : ""}暂停注册不影响登录和密码找回。
              </p>
              <Task
                title={data.policy.paused ? "恢复原注册模式" : "暂停注册"}
                run={() => post("admin/policy", { ...data.policy, paused: !data.policy?.paused })}
              />
              <Task
                key={data.policy.version}
                title="保存策略"
                run={(d) =>
                  post("admin/policy", {
                    ...data.policy,
                    hourly: Number(d.hourly),
                    daily: Number(d.daily),
                    footer: d.footer,
                  })
                }
              >
                <label htmlFor="launch-hourly">
                  每小时注册邮件上限
                  <Input
                    id="launch-hourly"
                    type="number"
                    name="hourly"
                    min={1}
                    max={200}
                    required
                    defaultValue={data.policy.hourly}
                  />
                </label>
                <label htmlFor="launch-daily">
                  每日注册邮件上限
                  <Input
                    id="launch-daily"
                    type="number"
                    name="daily"
                    min={1}
                    max={500}
                    required
                    defaultValue={data.policy.daily}
                  />
                </label>
                <label htmlFor="launch-footer">
                  邮件页脚
                  <Input
                    id="launch-footer"
                    name="footer"
                    maxLength={64}
                    defaultValue={data.policy.footer}
                    placeholder="iOA 账号安全中心"
                  />
                </label>
              </Task>
            </details>
          )}
        </>
      )}
      {can.moderate && (
        <details>
          <summary>账号处置</summary>
          <Task title="提交处置" run={(d) => post("admin/moderate", d)}>
            <Input
              required
              type="email"
              name="email"
              aria-label="目标邮箱"
              placeholder="目标账号邮箱"
            />
            <select name="action" aria-label="操作类型">
              <option value="ban">封禁</option>
              <option value="unban">解封</option>
              <option value="restore">恢复注销申请</option>
            </select>
            <Input required name="reason" aria-label="处置原因" placeholder="处置原因" />
          </Task>
        </details>
      )}
      {can.audit && (
        <details open={role === "auditor"}>
          <summary>安全事件与管理记录</summary>
          <label htmlFor="audit-query">
            按请求 ID、动作或对象查找
            <Input
              id="audit-query"
              placeholder="也可输入状态码或失败原因"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <small>
            近期 60 条安全事件和 30 条管理记录 · 匹配 {recent.length + history.length} 条
          </small>
          {recent.map((r) => (
            <div className="row activity" key={r.id}>
              <span>
                {actionLabel(r)} · {r.result}
              </span>
              {r.failure && (
                <small>
                  {loginSteps[r.failure.step]} · HTTP {r.failure.status} ·{" "}
                  {loginReasons[r.failure.reason]}（{r.failure.reason}）
                </small>
              )}
              <code>{r.requestId}</code>
              <small>
                操作者 {r.actor ?? (r.failure ? "未确认身份" : "系统")}
                {r.failure ? (
                  r.target && ` · 登录回调请求 ${r.target}`
                ) : (
                  <>
                    {" "}
                    ·{" "}
                    {r.target && r.action.startsWith("/two-factor/verify-")
                      ? "登录回调请求"
                      : "对象"}{" "}
                    {r.target ?? "无"}
                  </>
                )}
              </small>
              <small>{date(r.createdAt)}</small>
            </div>
          ))}
          {history.map((r) => (
            <div className="row activity" key={r.id}>
              <span>
                {r.action} · {r.reason ?? "无附注"}
              </span>
              <small>
                {r.action.startsWith("staff.") ? "离线变更" : `操作者 ${r.userId}`} · 对象{" "}
                {r.target}
              </small>
              <small>{date(r.createdAt)}</small>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
