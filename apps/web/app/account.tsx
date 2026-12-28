import { Flag, LaptopMinimal, ShieldCheck, UserRound } from "lucide-react";
import { useLoaderData } from "react-router";
import { avatarPath, avatars } from "../../../packages/auth/avatars";
import { reportKinds, reportStates } from "../../../packages/auth/catalog";
import type { myReports } from "../../api/governance";
import type { Snapshot } from "../../api/management";
import { AppMark } from "./components/app-icon";
import { Operation } from "./governance";
import { loadWorkspace, Workspace } from "./workspace";
import { Action, env, Field } from "./workspace-action";

export const clientLoader = () => loadWorkspace("account");
export default function Account() {
  const { section, data, mine } = useLoaderData<typeof clientLoader>();
  return (
    <Workspace section={section} data={data}>
      <Personal data={data} mine={mine} />
      <MyReports rows={mine} />
    </Workspace>
  );
}

function deviceName(agent: string | null) {
  if (!agent) return "未识别设备";
  const system = agent.match(/Android|iPhone|iPad|Windows|Macintosh|Linux/)?.[0];
  const browser = agent.match(/Edg|Firefox|Chrome|Safari/)?.[0];
  const label = [browser === "Edg" ? "Edge" : browser, system === "Macintosh" ? "macOS" : system]
    .filter(Boolean)
    .join(" · ");
  return label || "其他客户端";
}
function Personal({ data, mine }: { data: Snapshot; mine: Awaited<ReturnType<typeof myReports>> }) {
  return (
    <div className="columns">
      <div>
        <section className="sheet">
          <h2>
            <UserRound />
            账号资料
          </h2>
          <p>{data.me.email} · 邮箱已验证</p>
          <Action path="me/avatar" title="保存头像">
            <fieldset className="portrait">
              <legend>账号头像</legend>
              <div className="portraits">
                {[...avatars, { id: "none", label: "无头像" }].map(({ id, label }) => {
                  const path = avatarPath(id);
                  return (
                    <label key={id}>
                      <input
                        type="radio"
                        name="avatar"
                        value={id}
                        defaultChecked={path ? data.me.image?.endsWith(path) : !data.me.image}
                      />
                      {path ? (
                        <img width={48} height={48} alt="" src={path} />
                      ) : (
                        <span>
                          <UserRound aria-hidden="true" />
                        </span>
                      )}
                      {label}
                    </label>
                  );
                })}
              </div>
              <small>获得账号摘要权限的应用可以读取头像。</small>
            </fieldset>
          </Action>
          <Action path="me/profile" title="保存昵称">
            <Field name="name" title="昵称" value={data.me.name} />
          </Action>
        </section>
        <section className="sheet">
          <h2>
            <LaptopMinimal />
            登录设备
          </h2>
          {data.devices.map((d) => (
            <div key={d.id} className="entry">
              <strong>{d.current ? "当前设备" : "其他会话"}</strong>
              <p>{deviceName(d.agent)}</p>
              {!d.current && (
                <Action path="me/sessions" values={{ id: d.id }} title="退出此设备" subtle />
              )}
            </div>
          ))}
        </section>
      </div>
      <section className="sheet">
        <h2>
          <ShieldCheck />
          授权应用
        </h2>
        <p>撤销后，应用无法再读取你的账号摘要或刷新令牌。你仍会登录 iOA。</p>
        {!data.grants.length && <p className="notice">还没有授权应用。</p>}
        {data.grants.map((g) => (
          <div key={g.id} className="entry" data-grant={g.name}>
            <div className="row">
              <strong className="brand-pair">
                <AppMark icon={g.icon} />
                {g.name}
              </strong>
              <span className="pill">
                {env(g.environment)}
                {g.paused ? " · 已暂停" : ""}
              </span>
            </div>
            <p>{g.scopes.join(" · ")}</p>
            <Action
              path="me/grants"
              title="撤销授权"
              subtle
              values={{ id: g.id }}
              confirm={`确定撤销 ${g.name} 的${env(g.environment)}授权？`}
            />
            {g.canReport && <ReportForm grant={g} rows={mine} />}
          </div>
        ))}
      </section>
    </div>
  );
}
type Reports = Awaited<ReturnType<typeof myReports>>;
const date = (at: Date) => new Date(at).toLocaleString("zh-CN", { hour12: false });
function ReportForm({ grant, rows }: { grant: Snapshot["grants"][number]; rows: Reports }) {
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
function MyReports({ rows }: { rows: Reports }) {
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
