import { ArrowUpRight, Blocks, ClipboardCheck, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { appIcons } from "../../../packages/auth/app-icons";
import { maxQuota, quotaDefaults } from "../../../packages/auth/catalog";
import { changeLabels, compareVersion } from "../../../packages/auth/changes";
import { allowedScopes, machineScopes } from "../../../packages/auth/policy";
import { developerPublisher } from "../../../packages/auth/staff";
import type { Snapshot } from "../../api/management";
import type { teamOverview } from "../../api/team";
import { AppMark, IconPicker } from "./components/app-icon";
import { Input } from "./components/ui/input";
import { Operation } from "./governance";
import { Action, env, Field } from "./workspace-action";

type Team = Awaited<ReturnType<typeof teamOverview>>;
type Version = Snapshot["versions"][number];
type App = Snapshot["applications"][number];
const status = {
  pending: "审核中",
  active: "已生效",
  rejected: "已驳回",
  replaced: "已替换",
  draft: "待提交",
  approved: "已通过",
};
function Editor({
  app,
  data,
  shared = false,
}: {
  app: Pick<App, "id">;
  data: Snapshot;
  shared?: boolean;
}) {
  return (
    <>
      {!shared && (
        <details>
          <summary>管理测试成员</summary>
          <p>仅负责人和名单内的已验证账号可以使用测试客户端。</p>
          {data.members
            .filter((m) => m.appId === app.id)
            .map((m) => (
              <div className="row" key={m.userId}>
                {m.email}
                <Action
                  path="developer/testers"
                  values={{ appId: app.id, email: m.email, remove: true }}
                  subtle
                  title="移除成员"
                />
              </div>
            ))}
          <Action path="developer/testers" title="添加成员" values={{ appId: app.id }}>
            <Field name="email" title="测试成员邮箱" type="email" />
          </Action>
        </details>
      )}
      <RevisionEditor appId={app.id} demo={data.demo} />
    </>
  );
}
function RevisionEditor({
  appId,
  demo,
  source,
}: {
  appId: string;
  demo: string;
  source?: Version;
}) {
  const [environment, setEnv] = useState<string>(source?.environment ?? "test");
  const [kind, setKind] = useState<string>(source?.kind ?? "public");
  return (
    <details className="revision-editor">
      <summary>
        {source ? (source.status === "rejected" ? "修订驳回版本" : "复制为新版本") : "申请新版本"}
      </summary>
      <Action
        path="developer/revisions"
        values={{ appId }}
        title={source ? "另存新草稿" : "保存版本"}
      >
        {source && <p>仅复制接入配置。保存后须重新提交审核，原版本及凭据保持不变。</p>}
        <IconPicker selected={source?.icon ?? "blocks"} />
        <div className="columns">
          <label>
            目标环境
            <select name="environment" value={environment} onChange={(e) => setEnv(e.target.value)}>
              <option value="test">测试</option>
              <option value="production">正式</option>
            </select>
          </label>
          <label>
            客户端类型
            <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="public">公共客户端 · PKCE</option>
              <option value="web">服务端 Web · 密钥 + PKCE</option>
              <option value="native">原生应用 · 系统浏览器 + PKCE</option>
              <option value="device">设备应用 · 验证码</option>
              <option value="machine">机器应用 · 客户端凭据</option>
            </select>
          </label>
        </div>
        <p>外部地址使用 HTTPS，提交前需完成 DNS 验证。原生应用请配置应用关联的 HTTPS 链接。</p>
        {kind !== "device" && kind !== "machine" && (
          <Field
            key={`${environment}:${kind}`}
            name="callback"
            title="回调地址"
            type="url"
            value={
              source && source.environment === environment && source.kind === kind
                ? source.callback
                : demo
                  ? `${demo}/${environment}/callback`
                  : ""
            }
          />
        )}
        <div className="columns">
          <Field
            name="homepage"
            title="应用主页"
            type="url"
            value={source?.homepage ?? (demo ? `${demo}/` : "")}
          />
          <Field
            name="privacy"
            title="隐私政策"
            type="url"
            value={source?.privacy ?? (demo ? `${demo}/privacy` : "")}
          />
        </div>
        <fieldset>
          <legend>申请权限</legend>
          <div className="checks">
            {kind !== "machine" && (
              <>
                <span>openid · 必选</span>
                <input type="hidden" name="scopes" value="openid" />
              </>
            )}
            {(kind === "machine"
              ? machineScopes
              : allowedScopes.filter(
                  (s) => s !== "openid" && !(s === "offline_access" && kind === "device"),
                )
            ).map((s) => (
              <label key={s}>
                <input
                  type="checkbox"
                  name="scopes"
                  value={s}
                  defaultChecked={source?.scopes.includes(s)}
                />
                {s}
              </label>
            ))}
          </div>
        </fieldset>
        <Field
          name="purpose"
          title="权限用途"
          value={source?.purpose}
          placeholder="说明为什么需要这些数据，用户会在授权时看到"
        />
      </Action>
    </details>
  );
}

function Changes({ v, base }: { v: Version; base?: Version }) {
  if (!base) return <p className="notice">此环境为首次发布，请核对全部配置。</p>;
  const diff = compareVersion(base, v);
  return (
    <div className="notice revision-changes">
      <strong>与当前生效版本对比</strong>
      {diff.fields.length === 0 && !diff.added.length && !diff.removed.length && (
        <p>接入配置未变化</p>
      )}
      {diff.fields.map((key) => (
        <div key={key}>
          <small>{changeLabels[key]}</small>
          <del>{key === "icon" ? appIcons[base.icon] : base[key]}</del>
          <ins>{key === "icon" ? appIcons[v.icon] : v[key]}</ins>
        </div>
      ))}
      {diff.added.length > 0 && (
        <div>
          新增权限 <ins>{diff.added.join(" · ")}</ins>用户需重新同意
        </div>
      )}
      {diff.removed.length > 0 && (
        <div>
          移除权限 <del>{diff.removed.join(" · ")}</del>
        </div>
      )}
    </div>
  );
}
function VersionCard({
  demo,
  quotaAdmin,
  v,
  base,
  admin,
  paused,
}: {
  v: Version;
  base?: Version;
  demo: string;
  quotaAdmin: boolean;
  admin: boolean;
  paused: boolean;
}) {
  const values = { id: v.id, appId: v.appId, digest: v.digest };
  return (
    <article className="entry" data-version={v.environment} data-status={v.status}>
      <div className="row">
        <strong>
          {env(v.environment)}环境 ·{" "}
          {
            {
              web: "机密",
              public: "公共",
              native: "原生应用",
              device: "设备应用",
              machine: "机器应用",
            }[v.kind]
          }
        </strong>
        <span className={`pill ${v.status}`}>{status[v.status]}</span>
      </div>
      <dl>
        <dt>应用图标</dt>
        <dd className="brand-pair">
          <AppMark icon={v.icon} />
          {appIcons[v.icon]}
        </dd>
        {v.kind !== "machine" && v.kind !== "device" && (
          <>
            <dt>回调地址</dt>
            <dd>{v.callback}</dd>
          </>
        )}
        <dt>权限</dt>
        <dd>{v.scopes.join(" · ")}</dd>
        <dt>用途</dt>
        <dd>{v.purpose}</dd>
        <dt>主页</dt>
        <dd>{v.homepage}</dd>
        <dt>隐私政策</dt>
        <dd>{v.privacy}</dd>
        {v.clientId && (
          <>
            <dt>Client ID</dt>
            <dd>
              <code data-client={v.environment}>{v.clientId}</code>
            </dd>
          </>
        )}
        {v.reason && (
          <>
            <dt>审核意见</dt>
            <dd>{v.reason}</dd>
          </>
        )}
      </dl>
      <small>版本摘要 · {v.digest.slice(0, 16)}</small>
      {!admin && !paused && (v.status === "active" || v.status === "rejected") && (
        <RevisionEditor appId={v.appId} demo={demo} source={v} />
      )}
      {v.status === "active" && <Quota v={v} editable={quotaAdmin && !paused} />}
      {!admin && v.status === "active" && !paused && v.clientId && (
        <div className="row">
          <Link
            className="sub-link"
            to={`/developer/debug?client_id=${encodeURIComponent(v.clientId)}`}
          >
            接入调试台 <ArrowUpRight />
          </Link>
          <Link
            className="sub-link"
            to={`/developer/usage?client_id=${encodeURIComponent(v.clientId)}`}
          >
            查看用量 <ArrowUpRight />
          </Link>
        </div>
      )}
      {!admin && v.status === "draft" && !paused && (
        <>
          {v.challenge && (
            <p className="notice">
              请在 {v.challenge.record} 添加 TXT 记录 <code>{v.challenge.value}</code>
            </p>
          )}
          <Action path="developer/submit" title="提交审核" values={values} />
        </>
      )}
      {admin && v.status === "pending" && !paused && (
        <>
          <Changes v={v} base={base} />
          <Decision path="admin/reviews" values={values} />
        </>
      )}
      {!admin && v.status === "active" && (v.kind === "web" || v.kind === "machine") && !paused && (
        <>
          {v.credentialVersion === 0 && (
            <Action path="developer/claim" values={values} title="领取一次性密钥" />
          )}
          <details>
            <summary>轮换密钥 · 已轮换 {v.credentialVersion} 次</summary>
            <p>
              新密钥仅显示一次。旧密钥立即停用，Client ID
              和已签发令牌不变。请在切换后更新服务端配置。
            </p>
            <Action
              path="developer/rotate"
              values={{ ...values, credentialVersion: v.credentialVersion }}
              title="确认轮换"
              confirm="确认立即停用旧密钥？此操作无法撤回。"
            >
              <Field name="clientId" title="输入 Client ID 确认" />
            </Action>
          </details>
        </>
      )}
    </article>
  );
}
function Decision({ path, values }: { path: string; values: Record<string, unknown> }) {
  return (
    <Action path={path} values={values} title="通过" second="驳回">
      <Field name="reason" title="审核意见" />
    </Action>
  );
}
export function Applications({
  data,
  admin,
  team,
}: {
  data: Snapshot;
  admin: boolean;
  team?: Team;
}) {
  const profile = data.profiles[0];
  const publisher = developerPublisher(data.role, profile);
  if (!admin && !publisher)
    return (
      <section className="sheet narrow">
        <h2>
          <Blocks />
          开发者申请
        </h2>
        {profile && (
          <p className="notice">
            {status[profile.status]} {profile.reason}
          </p>
        )}
        {profile?.status !== "pending" && (
          <Action path="developer/apply" title="提交申请">
            <Field name="publisher" title="开发者名称" placeholder="显示在用户授权页" />
            <Field name="contact" title="联系邮箱" type="email" value={data.me.email} />
          </Action>
        )}
      </section>
    );
  return (
    <>
      {admin ? (
        <section className="sheet">
          <h2>
            <ClipboardCheck />
            开发者申请
          </h2>
          {!data.profiles.some((p) => p.status === "pending") && <p>当前没有待审核的开发者。</p>}
          {data.profiles
            .filter((p) => p.status === "pending")
            .map((p) => (
              <div key={p.submission} className="entry">
                <strong>{p.publisher}</strong>
                <p>{p.contact}</p>
                <Decision path="admin/developers" values={{ submission: p.submission }} />
              </div>
            ))}
        </section>
      ) : (
        <section className="sheet">
          <h2>
            <Plus />
            创建应用
          </h2>
          {data.role === "admin" && (
            <p>发布方为「{publisher}」。应用版本仍需由其他管理员或审核员审核。</p>
          )}
          <Action path="developer/apps" title="创建应用">
            <Field name="name" title="应用名称" placeholder="授权时向用户显示的名称" />
          </Action>
        </section>
      )}
      {team && <Shared team={team} data={data} />}
      {data.applications.map((app) => (
        <section className="sheet" key={app.id} data-app={app.name}>
          <div className="row">
            <h2>
              <Blocks />
              {app.name}
            </h2>
            <span className="pill">
              {app.archivedAt ? "已归档" : app.paused ? "已暂停" : app.publisher}
            </span>
          </div>
          {app.reason && <p>{app.reason}</p>}
          {app.archivedAt ? (
            <p className="notice">
              归档于 {new Date(app.archivedAt).toLocaleDateString("zh-CN")}
              。客户端和授权已撤销，仅保留历史记录。
            </p>
          ) : admin ? (
            data.role === "admin" && (
              <details key={app.paused ? "resume" : "pause"}>
                <summary>{app.paused ? "恢复应用" : "暂停应用"}</summary>
                <Action
                  path="admin/status"
                  title={app.paused ? "确认恢复" : "确认暂停"}
                  values={{ appId: app.id, paused: !app.paused }}
                >
                  <Field name="reason" title="操作原因" />
                </Action>
              </details>
            )
          ) : (
            <>
              {!app.paused && <Editor app={app} data={data} />}
              {team && <ManageTeam app={app} team={team} />}
            </>
          )}
          <div className="versions">
            {data.versions
              .filter((v) => v.appId === app.id)
              .map((v) => (
                <VersionCard
                  key={v.id}
                  v={v}
                  admin={admin}
                  paused={app.paused}
                  demo={data.demo}
                  quotaAdmin={admin && data.role === "admin"}
                  base={
                    admin && v.status === "pending"
                      ? data.versions.find(
                          (x) =>
                            x.appId === app.id &&
                            x.environment === v.environment &&
                            x.status === "active",
                        )
                      : undefined
                  }
                />
              ))}
          </div>
          {!admin && !app.archivedAt && (
            <details className="archive-action">
              <summary>归档应用</summary>
              <p>
                归档后无法恢复。测试和正式客户端、已有授权、协作关系、转交邀请和 Webhook
                都将停用。审核记录会保留。仅已开启两步验证的负责人可归档。
              </p>
              <Action
                path="developer/archive"
                title="确认归档"
                values={{ appId: app.id }}
                confirm={`确定永久归档「${app.name}」并停用所有客户端？`}
              >
                <Field name="confirm" title="输入完整应用名称" placeholder={app.name} />
                <Field name="reason" title="归档原因" />
              </Action>
            </details>
          )}
        </section>
      ))}
    </>
  );
}
function Shared({ team, data }: { team: Team; data: Snapshot }) {
  return (
    <>
      {team.incoming.map((item) => (
        <section className="sheet" key={item.id}>
          <h2>接收应用 · {item.name}</h2>
          <p>
            来自 {item.from}，有效期至 {new Date(item.expires).toLocaleString("zh-CN")}
            。接收后旧客户端、授权、协作者和 Webhook 将失效。请重新提交版本。
          </p>
          <Action
            title="确认接收"
            path="team/accept"
            confirm="确定接收应用并使原来的接入失效？"
            values={{ id: item.id, appId: item.appId }}
          />
        </section>
      ))}
      {team.shared.map((app) => (
        <section key={app.id} className="sheet">
          <div className="row">
            <h2>{app.name}</h2>
            <span className="pill">{app.role === "editor" ? "协作编辑" : "只读成员"}</span>
          </div>
          {team.versions
            .filter((v) => v.appId === app.id)
            .map((v, i) => (
              <p className="brand-pair" key={String(i) + v.callback + v.status}>
                <AppMark icon={v.icon} />
                {env(v.environment)} · {status[v.status]} · {v.scopes.join(" · ")}
              </p>
            ))}
          {app.role === "editor" && !app.paused && (
            <>
              <p>可起草新版本，提交审核由负责人完成。</p>
              <Editor app={app} data={data} shared />
            </>
          )}
        </section>
      ))}
    </>
  );
}
const eventNames: Record<string, string> = {
  "subscription.ready": "订阅已创建",
  "revision.approved": "版本审核通过",
  "revision.rejected": "版本审核驳回",
  "app.paused": "应用已暂停",
  "app.resumed": "应用已恢复",
};
function ManageTeam({ app, team }: { app: App; team: Team }) {
  const appId = app.id;
  const offer = team.outgoing.find((x) => x.appId === appId);
  const hook = team.hooks.find((x) => x.appId === appId);
  return (
    <>
      <details>
        <summary>团队与转交</summary>
        <p>仅接受已审核开发者。管理团队、转交和订阅需要账号已开启两步验证。</p>
        {team.members
          .filter((m) => m.appId === appId)
          .map((m) => (
            <div className="row" key={m.id}>
              <span>
                {m.email} · {m.role === "editor" ? "编辑" : "只读"}
              </span>
              <Action path="team/remove" values={{ appId, id: m.id }} title="移除协作" subtle />
            </div>
          ))}
        {!app.paused && (
          <Action path="team/invite" values={{ appId }} title="添加或更新成员">
            <Field name="email" title="协作者邮箱" type="email" />
            <label>
              团队角色
              <select name="role">
                <option value="viewer">只读</option>
                <option value="editor">编辑草稿</option>
              </select>
            </label>
          </Action>
        )}
        <p className="transfer-hint">
          转交请求有效期为 24 小时。对方接收后，现有接入全部失效，须重新提审。
        </p>
        {offer ? (
          <div className="row">
            {offer.email}
            <Action path="team/cancel" values={{ appId, id: offer.id }} title="取消转交" subtle />
          </div>
        ) : (
          !app.paused && (
            <Action
              path="team/offer"
              values={{ appId }}
              title="发起转交"
              confirm="确认向这个开发者发出应用转交请求？"
            >
              <Field name="email" title="新负责人邮箱" type="email" />
            </Action>
          )
        )}
      </details>
      <details>
        <summary>Webhook 订阅</summary>
        <p>
          向平台允许的同源 HTTPS
          地址发送版本审核与暂停、恢复事件。重新订阅会轮换签名密钥并取消旧任务。
        </p>
        {hook && (
          <div className="entry">
            <code>{hook.endpoint}</code>
            <Action
              path="team/unsubscribe"
              title="取消订阅"
              values={{ appId }}
              confirm="取消订阅并清除该订阅的投递记录？"
              subtle
            />
          </div>
        )}
        {!app.paused && (
          <Action
            path="team/subscribe"
            title={hook ? "更换订阅" : "创建订阅"}
            values={{ appId }}
            confirm={hook ? "确认轮换密钥并清除原投递记录？" : undefined}
          >
            <Field
              name="endpoint"
              title="接收地址"
              type="url"
              placeholder="https://app.example.com/events"
            />
          </Action>
        )}
        {team.attempts
          .filter((x) => x.appId === appId)
          .map((x) => (
            <div className="row activity" key={x.id}>
              <span data-event={x.event}>
                {eventNames[x.event] ?? x.event} ·{" "}
                {x.state === "sent" ? "已送达" : x.state === "failed" ? "投递失败" : "等待投递"} ·{" "}
                {x.attempts} 次
              </span>
              {x.status ? <small>HTTP {x.status}</small> : null}
              {x.state === "failed" && (
                <Action path="team/retry" values={{ id: x.id, appId }} title="重新投递" />
              )}
            </div>
          ))}
      </details>
    </>
  );
}
function Quota({ v, editable }: { v: Snapshot["versions"][number]; editable: boolean }) {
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
export function CatalogLink() {
  return (
    <Link className="sub-link" to="/docs#catalog">
      查看资源与权限目录
    </Link>
  );
}
