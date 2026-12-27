import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  RefreshCw,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { Link, redirect, useLoaderData, useRevalidator, useSearchParams } from "react-router";
import {
  actions,
  diagnose,
  hints,
  type Trace,
  usesCallback,
} from "../../../packages/auth/diagnostics";
import type { Snapshot } from "../../api/management";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import "./workspace.css";
export async function clientLoader({ request }: { request: Request }) {
  const r = await fetch("/api/v1/me", { cache: "no-store", signal: request.signal });
  if (r.status === 401) throw redirect("/login");
  if (!r.ok) throw new Error("读取失败");
  const me: Snapshot = await r.json();
  const versions = me.versions.flatMap((v) => {
    const app = me.applications.find((a) => a.id === v.appId);
    return app && !app.paused && v.status === "active" && v.clientId
      ? [{ ...v, name: app.name, clientId: v.clientId }]
      : [];
  });
  const selected = new URL(request.url).searchParams.get("client_id");
  const current = selected ? versions.find((v) => v.clientId === selected) : versions[0];
  const response = current
    ? await fetch(
        `/api/v1/developer/traces?${new URLSearchParams({ client_id: current.clientId })}`,
        { cache: "no-store", signal: request.signal },
      )
    : null;
  const rows: Trace[] = response?.ok ? (await response.json()).rows : [];
  return { current, versions, rows, failed: response && !response.ok };
}
type Client = NonNullable<Awaited<ReturnType<typeof clientLoader>>["current"]>;
function Parameters({ client }: { client: Client }) {
  const site = location.origin;
  const callback = usesCallback(client.kind);
  const defaults = {
    issuer: `${site}/api/auth`,
    resource: `${site}/open/v1`,
    callback: client.callback,
    scope: client.scopes.join(" "),
    pkce: "S256",
  };
  const [fields, set] = useState(defaults);
  const [checked, check] = useState(false);
  const errors = diagnose(client, site, fields);
  const field = (key: keyof typeof fields, label: string) => (
    <label htmlFor={key}>
      {label}
      <Input
        id={key}
        autoComplete="off"
        spellCheck={false}
        value={fields[key]}
        onChange={(e) => {
          set({ ...fields, [key]: e.target.value });
          check(false);
        }}
      />
    </label>
  );
  return (
    <section className="sheet">
      <h2>
        <SlidersHorizontal />
        接入参数
      </h2>
      <p>在浏览器内比对审核配置。请勿填入密钥或令牌。</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          check(true);
        }}
      >
        {field("issuer", "签发者 issuer")}
        {field("resource", "资源地址 resource")}
        {callback && (
          <>
            {field("callback", "回调地址 redirect_uri")}
            {field("pkce", "PKCE 方法")}
          </>
        )}
        {field("scope", "权限 scope")}
        <div className="actions">
          <Button type="submit" size="sm">
            检查配置
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => {
              set(defaults);
              check(false);
            }}
          >
            恢复审核值
          </Button>
        </div>
      </form>
      {checked &&
        (errors.length ? (
          <ul role="alert" className="notice">
            {errors.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        ) : (
          <p role="status" className="notice row">
            <CheckCircle2 />
            参数与审核配置一致
          </p>
        ))}
      <details>
        <summary>查看请求示例</summary>
        <p>按审核配置生成。占位符请在接入方运行时生成，表单参数需编码。</p>
        <pre>
          {callback
            ? `GET /api/auth/oauth2/authorize\nresponse_type=code\nredirect_uri=${client.callback}\ncode_challenge_method=S256\ncode_challenge=<随机 verifier 的 S256 摘要>\nstate=<随机值>\nnonce=<随机值>`
            : client.kind === "machine"
              ? "POST /api/auth/oauth2/token\ngrant_type=client_credentials\nclient_secret=<仅服务端>"
              : "POST /api/auth/device/code"}
          {`\nclient_id=${client.clientId}\nresource=${defaults.resource}\nscope=${defaults.scope}`}
        </pre>
      </details>
    </section>
  );
}
function Requests({ rows, failed }: { rows: Trace[]; failed: boolean }) {
  const refresh = useRevalidator();
  const [query, filter] = useState("");
  const [errors, only] = useState(false);
  const shown = rows.filter(
    (r) => (!errors || r.issue) && r.id.includes(query.trim().toLowerCase()),
  );
  return (
    <section className="sheet">
      <div className="row">
        <h2>
          <Activity />
          请求追踪
        </h2>
        <div className="actions">
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={refresh.state === "loading"}
            onClick={() => refresh.revalidate()}
          >
            <RefreshCw />
            刷新
          </Button>
        </div>
      </div>
      <p>最近 1 小时内最多 60 条。使用响应头 X-Request-Id 查找。</p>
      <label htmlFor="request-id">
        请求 ID
        <Input
          id="request-id"
          autoComplete="off"
          value={query}
          onChange={(e) => filter(e.target.value)}
          placeholder="输入完整 ID 或片段"
        />
      </label>
      <div className="checks">
        <label>
          <input type="checkbox" checked={errors} onChange={(e) => only(e.target.checked)} />
          仅看异常
        </label>
        <small aria-live="polite">{shown.length} 条</small>
      </div>
      {failed ? (
        <p role="alert">暂时无法读取记录，请稍后刷新。</p>
      ) : !shown.length ? (
        <p className="notice">
          {rows.length ? "没有匹配的记录。" : "暂无可归属的请求。完成一次接入后刷新查看。"}
        </p>
      ) : (
        <div className="request-list">
          {shown.map((row) => (
            <article key={row.id} className="activity">
              <div className="row">
                <strong>{actions[row.action]}</strong>
                <small>
                  {new Date(row.at).toLocaleTimeString("zh-CN", { hour12: false })} · {row.ms} ms
                </small>
                <span className={`pill ${row.issue ? "rejected" : "active"}`}>
                  HTTP {row.status}
                </span>
              </div>
              <code>{row.id}</code>
              {row.issue && (
                <p>
                  <TriangleAlert aria-hidden="true" />
                  <b>{row.issue}</b> · {hints[row.issue]}
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
export default function Debug() {
  const { current, versions, rows, failed } = useLoaderData<typeof clientLoader>();
  const [, change] = useSearchParams();
  return (
    <main className="workspace debug">
      <header>
        <div className="wrap row">
          <Link className="brand" to="/developer">
            <ArrowLeft />
            开发者中心
          </Link>
          <Link to="/docs">接入文档 ↗</Link>
        </div>
      </header>
      <div className="wrap">
        <div className="intro">
          <p className="eyebrow">iOA · DEVELOPER</p>
          <h1>接入调试台</h1>
          <p>核对接入参数，按请求 ID 排查授权和 API 错误。</p>
        </div>
        {versions.length ? (
          <section className="sheet chooser">
            <label>
              当前客户端
              <select
                value={current?.clientId ?? ""}
                onChange={(e) => change({ client_id: e.target.value })}
              >
                {!current && (
                  <option value="" disabled>
                    请选择可用版本
                  </option>
                )}
                {versions.map((v) => (
                  <option key={v.id} value={v.clientId}>
                    {v.name} · {v.environment === "test" ? "测试" : "正式"} · {v.kind}
                  </option>
                ))}
              </select>
            </label>
            {current && (
              <div>
                <small>Client ID</small>
                <code>{current.clientId}</code>
              </div>
            )}
          </section>
        ) : null}
        {current ? (
          <div className="columns">
            <Parameters key={current.id} client={current} />
            <Requests key={`requests-${current.id}`} rows={rows} failed={Boolean(failed)} />
          </div>
        ) : (
          <section className="sheet">
            仅负责人可查看已生效且未暂停的客户端。
            <Link className="sub-link" to="/developer">
              返回应用列表
            </Link>
          </section>
        )}
      </div>
    </main>
  );
}
