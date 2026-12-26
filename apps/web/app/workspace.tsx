import {
  ArrowUpRight,
  Blocks,
  BookOpen,
  ClipboardCheck,
  Fingerprint,
  LaptopMinimal,
  LogOut,
  Plus,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Link, NavLink, redirect, useLoaderData, useRevalidator } from "react-router";
import { appIcons } from "../../../packages/auth/app-icons";
import { avatarPath, avatars } from "../../../packages/auth/avatars";
import { changeLabels, compareVersion } from "../../../packages/auth/changes";
import { allowedScopes, machineScopes } from "../../../packages/auth/policy";
import { developerPublisher, labels, permissions } from "../../../packages/auth/staff";
import type { teamOverview } from "../../api/team";
import { AppMark, IconPicker } from "./components/app-icon";

type Team = Awaited<ReturnType<typeof teamOverview>>;

import type { myReports, reportQueue } from "../../api/governance";
import type { Snapshot } from "../../api/management";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { type Clients, UsageSummary } from "./components/usage-summary";
import { CatalogLink, MyReports, Quota, ReportForm, ReportQueue } from "./governance";
import { post } from "./lib/api";
import { submit } from "./lib/session";
import { Operations, type Ops, type Overview, Security } from "./security";

export async function clientLoader({ params }: { params: Record<string, string | undefined> }) {
  const section = params.section ?? "";
  if (!["account", "developer", "admin", "security"].includes(section)) throw redirect("/");
  async function load(path: string) {
    const response = await fetch(`/api/v1/${path}`, { cache: "no-store" });
    if (response.status === 401) throw redirect(section === "admin" ? "/login#admin" : "/login");
    if (response.status === 403) {
      // 验证状态可能在加载面板时过期。权限不足不能作为再次验证的入口。
      const problem = await response.json().catch(() => null);
      if (path.startsWith("admin/") && problem?.error === "mfa_required")
        throw redirect("/mfa#admin");
      throw redirect("/security");
    }
    if (!response.ok) throw new Error("读取失败");
    return response.json();
  }
  let data: Snapshot = await load("me");
  const can = permissions(data.role);
  if (section === "developer" && data.role && data.role !== "admin") throw redirect("/admin");
  if (section === "admin") {
    if (!data.role) throw redirect("/security");
    const security: Overview = await load("security");
    if (!security.enabled) throw redirect("/security#mfa");
    if (!security.staffVerified) throw redirect("/mfa#admin");
    if (can.review) data = await load("admin/reviews");
  }
  const extra =
    section === "admin"
      ? can.audit || can.service
        ? "admin/operations"
        : ""
      : section === "developer"
        ? "developer/usage"
        : section === "security"
          ? "security"
          : "";
  const details = extra
    ? await load(extra).catch((error) => {
        if (section !== "developer" || error instanceof Response) throw error;
        return null;
      })
    : null;
  const more = section === "security" ? "external" : section === "developer" ? "team" : null;
  const panel = more ? await fetch(`/api/v1/${more}`, { cache: "no-store" }) : null;
  if (panel && !panel.ok) throw new Error("读取失败");
  return {
    mine:
      section === "account"
        ? ((await load("me/reports")) as Awaited<ReturnType<typeof myReports>>)
        : [],
    queue:
      section === "admin" && can.review
        ? ((await load("admin/reports")) as Awaited<ReturnType<typeof reportQueue>>)
        : [],
    section,
    data,
    extra: details,
    panel: await panel?.json(),
  };
}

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
const env = (key: string) => (key === "test" ? "测试" : "正式");
function Action({
  path,
  values = {},
  children,
  title,
  subtle = false,
  confirm,
  second,
}: {
  path: string;
  values?: Record<string, unknown>;
  children?: ReactNode;
  title: string;
  subtle?: boolean;
  confirm?: string;
  second?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState("");
  const [done, setDone] = useState(false);
  const revalidator = useRevalidator();
  return (
    <form
      className={children ? "editor" : "quick"}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || (confirm && !window.confirm(confirm))) return;
        const form = e.currentTarget;
        const fields = new FormData(form);
        const button = (e.nativeEvent as SubmitEvent).submitter;
        const body: Record<string, unknown> = { ...Object.fromEntries(fields), ...values };
        if (second)
          body.decision = button?.getAttribute("value") === "reject" ? "reject" : "approve";
        if (fields.has("scopes")) body.scopes = fields.getAll("scopes");
        setBusy(true);
        if (path === "developer/rotate") setSecret("");
        setDone(false);
        setError("");
        try {
          const result = await post(path, body);
          if (result.secret) setSecret(result.secret);
          if (!["me/profile", "me/avatar", "developer/revisions"].includes(path)) form.reset();
          await revalidator.revalidate();
          setDone(true);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
      <div className="actions">
        <Button
          size="sm"
          type="submit"
          variant={subtle ? "outline" : "default"}
          value="approve"
          disabled={busy}
        >
          {title}
        </Button>
        {second && (
          <Button size="sm" type="submit" value="reject" variant="outline" disabled={busy}>
            {second}
          </Button>
        )}
        {done && <small role="status">已完成</small>}
      </div>
      {error && <p role="alert">{error}</p>}
      {secret && (
        <div className="notice">
          仅显示一次，请立即存入密钥库。<code>{secret}</code>
          <button type="button" onClick={() => setSecret("")}>
            隐藏密钥
          </button>
        </div>
      )}
    </form>
  );
}
function Field({
  name,
  title,
  value,
  placeholder,
  type = "text",
}: {
  name: string;
  title: string;
  value?: string;
  placeholder?: string;
  type?: string;
}) {
  const id = useId();
  return (
    <label htmlFor={id}>
      {title}
      <Input
        id={id}
        name={name}
        type={type}
        defaultValue={value}
        placeholder={placeholder}
        required
        maxLength={type === "url" ? 512 : name === "purpose" ? 250 : name === "reason" ? 150 : 180}
      />
    </label>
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
function Applications({ data, admin, team }: { data: Snapshot; admin: boolean; team?: Team }) {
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
                都将停用。审核记录会保留。请先在最近 10 分钟内登录并完成两步验证。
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
export default function Workspace() {
  const { section, data, extra, panel, mine, queue } = useLoaderData<typeof clientLoader>();
  const admin = section === "admin";
  const can = permissions(data.role);
  return (
    <main className="workspace">
      <header>
        <div className="wrap row">
          <Link to="/" className="brand">
            <span className="symbol" aria-hidden="true" />
            iOA
          </Link>
          <nav>
            <NavLink to="/account">
              <UserRound />
              账号中心
            </NavLink>
            <NavLink to="/security">
              <Fingerprint />
              安全设置
            </NavLink>
            {(!data.role || data.role === "admin") && (
              <NavLink to="/developer">
                <Blocks />
                开发者
              </NavLink>
            )}
            {data.staff && (
              <NavLink to="/admin">
                <ClipboardCheck />
                管理后台
              </NavLink>
            )}
            <Link to="/docs">
              <BookOpen />
              接入文档
            </Link>
          </nav>
          <button type="button" className="row" onClick={() => submit("sign-out", {})}>
            <LogOut />
            退出登录
          </button>
        </div>
      </header>
      <div className="wrap">
        <div className="intro">
          <p className="eyebrow">iOA · 身份与访问</p>
          <h1>
            {section === "security"
              ? "安全设置"
              : admin
                ? can.review
                  ? "应用审核"
                  : can.service
                    ? "服务状态"
                    : "审计记录"
                : section === "developer"
                  ? "开发者中心"
                  : "账号中心"}
          </h1>
          <p>
            {admin
              ? `${data.role ? labels[data.role] : ""} · ${can.review ? "核对版本差异和权限用途。" : "查看授权范围内的服务与事件。"} 本次登录已验证。`
              : section === "developer"
                ? "测试和正式环境分别申请，每个版本独立审核。"
                : "管理你的登录设备和应用访问权限。"}
          </p>
        </div>
        {admin && can.review && <ReportQueue rows={queue} admin={can.moderate} />}
        {section === "security" ? (
          <Security email={data.me.email} info={extra as Overview} external={panel} />
        ) : section === "account" ? (
          <>
            <Personal data={data} mine={mine} />
            <MyReports rows={mine} />
          </>
        ) : (
          (!admin || can.review) && (
            <Applications data={data} admin={admin} team={admin ? undefined : panel} />
          )
        )}
        {section === "developer" && <UsageSummary rows={extra as Clients | null} />}
        {(admin || section === "developer") && <CatalogLink />}
        {admin && extra && data.role && <Operations data={extra as Ops} role={data.role} />}
        <Link to="/docs" className="sub-link">
          查看接入说明
          <ArrowUpRight />
        </Link>
      </div>
    </main>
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
        <p>仅接受已审核开发者。管理团队、转交和订阅前，请先在安全设置中验证动态码。</p>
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
