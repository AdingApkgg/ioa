import {
  Activity,
  ChevronDown,
  FileDown,
  Fingerprint,
  History,
  KeyRound,
  Mail,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, useRevalidator } from "react-router";
import { alertText } from "../../../packages/auth/health";
import {
  failureActions,
  type LoginFailure,
  loginReasons,
  loginSteps,
} from "../../../packages/auth/login-failure";
import { permissions, type StaffRole } from "../../../packages/auth/staff";
import type { links } from "../../api/external";
import type { operations, securityOverview } from "../../api/security";
import { ProviderIcon } from "./components/provider-icon";
import { parseTotpSetup, TotpSetup } from "./components/totp-setup";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { ApiError, post, type SocialProvider, socialLabels, socialProviders } from "./lib/api";
import { factor, registerKey } from "./lib/factors";

export type Overview = Awaited<ReturnType<typeof securityOverview>>;
export type Ops = Awaited<ReturnType<typeof operations>>;
const date = (at: Date) => new Date(at).toLocaleString("zh-CN", { hour12: false });
function Task({
  title,
  run,
  children,
  password = false,
  refresh = true,
}: {
  title: string;
  run: (values: Record<string, string>) => Promise<unknown>;
  children?: ReactNode;
  password?: boolean;
  refresh?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const validator = useRevalidator();
  return (
    <form
      className="task"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const form = e.currentTarget;
        setBusy(true);
        setError("");
        setDone(false);
        try {
          await run(Object.fromEntries(new FormData(form)) as Record<string, string>);
          form.reset();
          if (refresh) await validator.revalidate();
          setDone(true);
        } catch (e) {
          setError(e instanceof DOMException ? "验证已取消。" : (e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
      {password && (
        <Input
          aria-label="当前密码"
          placeholder="当前密码"
          autoComplete="current-password"
          required
          type="password"
          name="password"
        />
      )}
      <div className="actions">
        <Button type="submit" size="sm" disabled={busy}>
          {title}
        </Button>
        {done && <small role="status">已完成</small>}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
const actions: Record<string, string> = {
  "/sign-in/email": "密码登录",
  "/passkey/verify-authentication": "通行密钥登录",
  "/two-factor/enable": "开始设置两步验证",
  "/two-factor/disable": "关闭两步验证",
  "/two-factor/verify-totp": "动态码验证",
  "/two-factor/verify-backup-code": "使用恢复码",
  "/two-factor/generate-backup-codes": "更新恢复码",
  "/passkey/verify-registration": "添加通行密钥",
  "/passkey/delete-passkey": "删除通行密钥",
  "/oauth2/consent": "处理授权申请",
  "app.archive": "归档应用",
  "account.export": "导出个人资料",
  "avatar.change": "更新头像",
  "password.change": "修改密码",
  "email.start": "申请换绑邮箱",
  "email.confirm": "换绑邮箱验证失败",
  "email.change": "更改登录邮箱",
  "alias.start": "申请添加备用邮箱",
  "alias.confirm": "备用邮箱验证失败",
  "alias.add": "添加备用邮箱",
  "alias.remove": "移除备用邮箱",
  "alias.settings": "更新找回密码和安全通知邮箱",
  "password.reset": "重设密码",
  "identity.unlink": "解绑外部账号",
  "device.approve": "允许设备访问",
  "device.deny": "拒绝设备访问",
  "account.closing": "申请注销",
};
function actionLabel({
  action,
  provider,
  result,
  failure,
  step = failure?.step,
}: {
  action: string;
  provider?: SocialProvider;
  result: string;
  failure?: LoginFailure;
  step?: LoginFailure["step"];
}) {
  const name = provider ? socialLabels[provider] : "外部账号";
  if (action === failureActions.login) {
    const method = step && step !== "start" && step !== "callback" ? loginSteps[step] : "";
    if (!provider) return method ? `${method}失败` : "外部账号登录失败";
    return `${name} 登录失败${method ? `（${method}）` : ""}`;
  }
  if (action === failureActions.link) return `绑定 ${name} 失败`;
  if (action === failureActions.callback) return `${name} 授权回调失败`;
  if (action === "identity.link") return provider ? `绑定 ${name}` : "绑定外部账号";
  if (action === "identity.challenge") return `${name} 登录发起两步验证`;
  if (action === "identity.login") return `${name} 登录成功`;
  const label = actions[action] ?? action;
  return result === "denied" && !label.endsWith("失败") ? `${label}失败` : label;
}

function Credentials({ email }: { email: string }) {
  const [pending, setPending] = useState<{ id: string; address: string } | null>(null);
  return (
    <section className="sheet" id="credentials">
      <h2>
        <KeyRound />
        密码与邮箱
      </h2>
      <p>修改密码或主邮箱需要验证当前密码。修改成功后，所有设备都将退出，应用需要重新授权。</p>
      <details>
        <summary>修改密码</summary>
        <Task
          refresh={false}
          title="保存新密码并退出"
          run={async (d) => {
            if (d.newPassword !== d.repeat) throw new Error("两次输入的新密码不一致。");
            await post("security/password", { password: d.password, newPassword: d.newPassword });
            location.replace("/login#password-updated");
          }}
        >
          <label htmlFor="change-current-password">
            当前密码
            <Input
              id="change-current-password"
              type="password"
              name="password"
              required
              autoComplete="current-password"
              maxLength={128}
            />
          </label>
          <label htmlFor="change-replacement">
            新密码
            <Input
              id="change-replacement"
              type="password"
              autoComplete="new-password"
              name="newPassword"
              required
              minLength={12}
              maxLength={128}
              placeholder="12 至 128 个字符"
            />
          </label>
          <label htmlFor="change-repeat">
            再次输入新密码
            <Input
              id="change-repeat"
              type="password"
              autoComplete="new-password"
              name="repeat"
              required
              minLength={12}
              maxLength={128}
            />
          </label>
        </Task>
      </details>
      <details>
        <summary>换绑登录邮箱</summary>
        {pending ? (
          <>
            <p role="status">
              请在当前浏览器中输入发往两个邮箱的验证码。有效期 10 分钟，输错后需重新发送。
            </p>
            <Task
              key="confirm"
              refresh={false}
              title="确认换绑并退出"
              run={async (d) => {
                await post("security/email-confirm", {
                  id: pending.id,
                  email: pending.address,
                  oldCode: d.oldCode,
                  newCode: d.newCode,
                });
                location.replace("/login#email-updated");
              }}
            >
              <label htmlFor="change-original-code">
                原邮箱验证码 · {email}
                <Input
                  id="change-original-code"
                  name="oldCode"
                  autoComplete="off"
                  required
                  inputMode="numeric"
                  pattern="[0-9]{8}"
                  placeholder="8 位验证码"
                />
              </label>
              <label htmlFor="change-target-code">
                新邮箱验证码 · {pending.address}
                <Input
                  id="change-target-code"
                  name="newCode"
                  autoComplete="off"
                  required
                  inputMode="numeric"
                  pattern="[0-9]{8}"
                  placeholder="8 位验证码"
                />
              </label>
            </Task>
            <button type="button" className="sub-link" onClick={() => setPending(null)}>
              更换地址或重新发送
            </button>
          </>
        ) : (
          <>
            <p>当前登录邮箱为 {email}。你需要能接收两个邮箱的邮件。换绑不会更改开发者联系邮箱。</p>
            <Task
              key="start"
              refresh={false}
              title="向两个邮箱发送验证码"
              run={async (d) => {
                const { id } = await post("security/email-start", d);
                setPending({ id, address: d.email ?? "" });
              }}
            >
              <label htmlFor="change-target-address">
                新邮箱
                <Input
                  id="change-target-address"
                  type="email"
                  name="email"
                  autoComplete="email"
                  maxLength={254}
                  required
                  placeholder="name@example.com"
                />
              </label>
              <label htmlFor="change-email-password">
                当前密码
                <Input
                  id="change-email-password"
                  type="password"
                  name="password"
                  required
                  autoComplete="current-password"
                  maxLength={128}
                />
              </label>
            </Task>
          </>
        )}
      </details>
    </section>
  );
}

type AliasAction =
  { kind: "start" | "remove"; email: string } | { kind: "confirm"; email: string; id: string };

function Aliases({ email, info }: { email: string; info: Overview }) {
  const { aliases, aliasLogin, recoveryEmail, notificationEmail } = info;
  const [action, setAction] = useState<AliasAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const validator = useRevalidator();
  function select(next: AliasAction | null) {
    setAction(next);
    setError("");
    setStatus("");
  }
  return (
    <section className="sheet" id="aliases">
      <div className="row">
        <h2>
          <Mail />
          备用邮箱
        </h2>
        <span className="pill">{aliases.length} / 5</span>
      </div>
      <p>
        主邮箱 · <strong>{email}</strong>
      </p>
      <p>找回密码时请始终填写主邮箱。单点登录时，应用只能获取主邮箱。</p>
      <p>
        {aliasLogin
          ? "备用邮箱可以用本账号的密码登录。已开启两步验证时，仍需完成验证。"
          : "当前未开放备用邮箱登录。"}
        已注册的账号不会自动合并。
      </p>
      {aliases.map((address, index) => (
        <div className="row entry" key={address}>
          <strong id={`alias-address-${index}`}>{address}</strong>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-auto"
            aria-describedby={`alias-address-${index}`}
            disabled={busy || !!action}
            onClick={() => select({ kind: "remove", email: address })}
          >
            移除
          </Button>
        </div>
      ))}
      {status && <p role="status">{status}</p>}
      {!action && (
        <div className="actions">
          {aliases.length < 5 ? (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => select({ kind: "start", email: "" })}
            >
              添加备用邮箱
            </Button>
          ) : (
            <p>已绑定 5 个备用邮箱。请先移除一个，再添加新地址。</p>
          )}
        </div>
      )}
      {action && (
        <form
          key={action.kind}
          className="task entry"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            const form = event.currentTarget;
            const fields = new FormData(form);
            form.reset();
            setBusy(true);
            setError("");
            try {
              const address = action.email.trim().toLowerCase();
              if (action.kind === "start") {
                const { id } = await post("security/alias-start", {
                  email: address,
                  password: fields.get("password"),
                });
                select({ kind: "confirm", email: address, id });
                return;
              }
              if (action.kind === "confirm") {
                await post("security/alias-confirm", {
                  id: action.id,
                  email: address,
                  oldCode: fields.get("oldCode"),
                  newCode: fields.get("newCode"),
                });
              } else {
                await post("security/alias-remove", {
                  email: address,
                  password: fields.get("password"),
                });
              }
              await validator.revalidate();
              select(null);
              setStatus(action.kind === "confirm" ? "已添加备用邮箱。" : "已移除备用邮箱。");
            } catch (e) {
              if (e instanceof ApiError) {
                if (["invalid_code", "email_unavailable"].includes(e.code)) {
                  setAction({ kind: "start", email: action.email });
                } else if (["alias_not_found", "alias_limit"].includes(e.code)) {
                  setAction(null);
                  await validator.revalidate();
                }
              }
              setError(e instanceof ApiError ? e.message : "操作未完成，请刷新后查看。");
            } finally {
              setBusy(false);
            }
          }}
        >
          {action.kind === "confirm" ? (
            <>
              <p role="status">请在当前浏览器中输入两个验证码。10 分钟内有效，输错后需重新发送。</p>
              {(
                [
                  ["oldCode", "主邮箱验证码", email],
                  ["newCode", "备用邮箱验证码", action.email],
                ] as const
              ).map(([name, label, address]) => (
                <label key={name} htmlFor={`alias-${name}`}>
                  {label} · {address}
                  <Input
                    id={`alias-${name}`}
                    name={name}
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    pattern="[0-9]{8}"
                    maxLength={8}
                    placeholder="8 位验证码"
                    required
                    disabled={busy}
                  />
                </label>
              ))}
            </>
          ) : (
            <>
              <p>请输入当前密码，确认本次邮箱变更。</p>
              {action.kind === "start" ? (
                <>
                  <p>每 60 秒可发送一次。发送后，上次添加备用邮箱或换绑主邮箱的验证码将失效。</p>
                  <label htmlFor="alias-address">
                    备用邮箱地址
                    <Input
                      id="alias-address"
                      name="email"
                      type="email"
                      value={action.email}
                      onChange={(e) => setAction({ kind: "start", email: e.target.value })}
                      autoComplete="off"
                      maxLength={254}
                      required
                      disabled={busy}
                    />
                  </label>
                </>
              ) : (
                <p>
                  确认从本账号移除 {action.email}
                  ？使用此地址的收件设置将恢复为主邮箱，已发出的密码重置链接也会失效。
                </p>
              )}
              <label htmlFor="alias-password">
                当前密码
                <Input
                  id="alias-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={128}
                  required
                  disabled={busy}
                />
              </label>
            </>
          )}
          <div className="actions">
            <Button type="submit" size="sm" disabled={busy}>
              {action.kind === "start"
                ? "向两个邮箱发送验证码"
                : action.kind === "confirm"
                  ? "确认添加"
                  : "确认移除"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => select(null)}
            >
              取消
            </Button>
          </div>
          {action.kind === "confirm" && (
            <button
              type="button"
              className="sub-link"
              disabled={busy}
              onClick={() => select({ kind: "start", email: action.email })}
            >
              更换地址或重新发送
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      )}
      {aliases.length > 0 && (
        <form
          key={[email, recoveryEmail, notificationEmail, ...aliases].join(" ")}
          className="task entry"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || action) return;
            const form = event.currentTarget;
            const fields = new FormData(form);
            const password = form.elements.namedItem("password");
            if (password instanceof HTMLInputElement) password.value = "";
            setBusy(true);
            setStatus("");
            setError("");
            try {
              await post("security/alias-settings", {
                password: fields.get("password"),
                recoveryEmail: fields.get("recoveryEmail"),
                notificationEmail: fields.get("notificationEmail"),
              });
              await validator.revalidate();
              setStatus("已保存收件设置。");
            } catch (e) {
              if (e instanceof ApiError && e.code === "alias_not_found")
                await validator.revalidate();
              setError(e instanceof ApiError ? e.message : "操作未完成，请刷新后查看。");
            } finally {
              setBusy(false);
            }
          }}
        >
          <h3>收件设置</h3>
          <p>
            重置密码的链接和安全通知会分别发送到所选邮箱。变更账号安全设置时，主邮箱也可能收到确认通知。
          </p>
          {(
            [
              ["recoveryEmail", "找回密码邮箱", recoveryEmail],
              ["notificationEmail", "安全通知邮箱", notificationEmail],
            ] as const
          ).map(([name, label, address]) => (
            <div key={name}>
              <label htmlFor={name}>{label}</label>
              <select
                id={name}
                name={name}
                defaultValue={aliases.includes(address) ? address : email}
                disabled={busy || !!action}
                onChange={() => {
                  setStatus("");
                  setError("");
                }}
              >
                <option value={email}>默认主邮箱 · {email}</option>
                {aliases.map((alias) => (
                  <option key={alias} value={alias}>
                    {alias}
                  </option>
                ))}
              </select>
            </div>
          ))}
          {!action && (
            <>
              <label htmlFor="alias-settings-password">收件设置验证密码</label>
              <Input
                id="alias-settings-password"
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="当前密码"
                maxLength={128}
                required
                disabled={busy}
              />
              <div className="actions">
                <Button type="submit" size="sm" disabled={busy}>
                  保存收件设置
                </Button>
              </div>
            </>
          )}
        </form>
      )}
      {!action && error && <p role="alert">{error}</p>}
    </section>
  );
}

function SocialBinding({ providers }: { providers: SocialProvider[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="task"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget;
        const button = (event.nativeEvent as SubmitEvent).submitter;
        const provider = providers.find((name) => name === button?.getAttribute("value"));
        if (!provider) return;
        setBusy(true);
        setError("");
        try {
          const { url } = await post("external/start", {
            provider,
            password: new FormData(form).get("password"),
          });
          form.reset();
          location.assign(url);
        } catch (e) {
          setError((e as Error).message);
          setBusy(false);
        }
      }}
    >
      <label htmlFor="social-password">当前密码</label>
      <Input
        id="social-password"
        type="password"
        name="password"
        autoComplete="current-password"
        required
      />
      <div className="social-options">
        {providers.map((name) => (
          <Button
            key={name}
            type="submit"
            value={name}
            variant="outline"
            size="sm"
            className="px-2"
            disabled={busy}
          >
            <ProviderIcon name={name} /> 绑定 {socialLabels[name]}
          </Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export function Security({
  info,
  email,
  external,
}: {
  info: Overview;
  email: string;
  external: Awaited<ReturnType<typeof links>> & { providers?: { name: string; issuer: string }[] };
}) {
  const result = new URLSearchParams(location.search).get("link");
  const providers = socialProviders.filter((name) =>
    external.providers?.some(
      (p) => p.name === name && !external.rows.some((row) => row.issuer === p.issuer),
    ),
  );
  const [codes, setCodes] = useState<string[]>([]);
  const [setup, setSetup] = useState<ReturnType<typeof parseTotpSetup> | null>(null);
  return (
    <div className="columns">
      <div>
        <section className="sheet" id="mfa">
          <div className="row">
            <h2>
              <ShieldCheck />
              两步验证
            </h2>
            <span className="pill">
              {info.enabled ? (info.confirmed ? "已验证" : "已开启") : "未开启"}
            </span>
          </div>
          <p>
            开启后，用密码登录时需输入动态码或恢复码。使用通行密钥或已绑定的外部账号登录，可直接进入账号中心和有权限的管理后台。
          </p>
          {info.enabled && !info.confirmed && (
            <p className="notice">
              当前会话缺少验证记录。可在此验证一次，或退出后用通行密钥或已绑定的外部账号登录。
            </p>
          )}
          {!info.enabled && !setup && (
            <Task
              password
              refresh={false}
              title="设置两步验证"
              run={async (data) => {
                const result = await factor("two-factor/enable", data);
                setSetup(parseTotpSetup(result.totpURI, email));
                setCodes(result.backupCodes);
              }}
            />
          )}
          {setup && !info.enabled && <TotpSetup setup={setup} />}
          {(setup || (info.enabled && !info.confirmed)) && (
            <Task
              title="验证动态码"
              run={async (data) => {
                await factor("two-factor/verify-totp", data);
                setSetup(null);
              }}
            >
              <Input
                aria-label="动态码"
                inputMode="numeric"
                name="code"
                required
                placeholder="6 位动态码"
                pattern="[0-9]{6}"
                autoComplete="one-time-code"
              />
            </Task>
          )}
          {!setup && codes.length > 0 && (
            <div className="notice">
              请离线保存以下一次性恢复码。<code data-secret="backup">{codes.join(" ")}</code>
              <button type="button" onClick={() => setCodes([])}>
                已保存，隐藏恢复码
              </button>
            </div>
          )}
          {info.enabled && (
            <details>
              <summary>管理两步验证</summary>
              <Task
                password
                title="重新生成恢复码"
                run={async (d) =>
                  setCodes((await factor("two-factor/generate-backup-codes", d)).backupCodes)
                }
              />
              <Task
                password
                title="关闭两步验证"
                run={async (d) => {
                  await factor("two-factor/disable", d);
                  setCodes([]);
                }}
              />
            </details>
          )}
        </section>
        <Credentials email={email} />
        <Aliases email={email} info={info} />
        <section className="sheet">
          <h2>
            <Fingerprint />
            通行密钥
          </h2>
          <p>可使用设备解锁或安全密钥登录。管理凭据前请确认密码。</p>
          {info.keys.map((k) => (
            <div key={k.id} className="entry">
              <strong>{k.name || "通行密钥"}</strong>
              <p>{k.lastUsed ? `上次使用 ${date(k.lastUsed)}` : "近 90 天无登录记录"}</p>
              <details>
                <summary>移除密钥</summary>
                <Task
                  title="确认移除"
                  password
                  run={(d) => factor("passkey/delete-passkey", { id: k.id, ...d })}
                />
              </details>
            </div>
          ))}
          <Task
            password
            title="添加通行密钥"
            run={(d) => registerKey(d.name ?? "", d.password ?? "")}
          >
            <Input
              name="name"
              maxLength={45}
              aria-label="设备名称"
              placeholder="设备名称"
              required
            />
          </Task>
          <Link to="/device" className="sub-link">
            输入设备验证码 →
          </Link>
        </section>
        <section className="sheet" id="external">
          <h2>外部账号</h2>
          {info.enabled && !info.confirmed && (
            <p className="notice">
              绑定或解绑前，请先<a href="#mfa">验证动态码</a>，再回到这里操作。
            </p>
          )}
          <p>
            先验证当前密码，再到外部平台确认绑定。只有已绑定的账号才能用于登录，邮箱相同不会自动合并。
          </p>
          {result === "failed" && <p role="alert">未能绑定，请检查账号归属或重新发起。</p>}
          {!external.issuer && !providers.length && !external.rows.length && (
            <p>暂未开放新的绑定。</p>
          )}
          {providers.length > 0 && <SocialBinding providers={providers} />}
          {external.rows.map((row) => {
            const name = socialProviders.find((provider) =>
              external.providers?.some((p) => p.name === provider && p.issuer === row.issuer),
            );
            return (
              <details key={row.id}>
                <summary>
                  {name && <ProviderIcon name={name} />}
                  {name ? socialLabels[name] : row.issuer} · 已绑定
                </summary>
                <Task
                  title="解绑外部账号"
                  password
                  run={(data) => post("external/unlink", { ...data, id: row.id })}
                />
              </details>
            );
          })}
          {external.issuer && !external.rows.some((row) => row.issuer === external.issuer) && (
            <>
              <p>{external.issuer}</p>
              <Task
                title="绑定外部账号"
                password
                run={async (data) => {
                  const { url } = await post("external/start", data);
                  location.assign(url);
                }}
              />
            </>
          )}
        </section>
      </div>
      <div>
        <section className="sheet">
          <h2>
            <History />
            最近安全记录
          </h2>
          {info.activity.map((a, i) => (
            <div key={String(a.at) + a.action + String(i)} className="row activity">
              <span>{actionLabel(a)}</span>
              <small>{date(a.at)}</small>
            </div>
          ))}
          {!info.activity.length && <p>暂无记录。</p>}
        </section>
        <section className="sheet">
          <h2>
            <FileDown />
            资料与隐私
          </h2>
          <p>验证当前密码后可导出资料、设备、授权和应用信息。安全日志保留 90 天。</p>
          <Task
            title="导出个人数据"
            password
            run={async (d) => {
              const data = await post("security/export", d);
              const a = document.createElement("a");
              a.download = "ioa-export.json";
              a.href = URL.createObjectURL(
                new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
              );
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 10000);
            }}
          />
          <details>
            <summary>注销账号</summary>
            <p>
              确认后立即冻结账号、退出所有设备并撤回授权。7
              天内可联系管理员恢复。到期清理登录凭据和身份资料，保留必要的审计记录。有应用的账号须先处理归属。
            </p>
            <Task
              password
              title="确认注销"
              run={async (d) => {
                await post("security/close", d);
                location.replace("/");
              }}
            >
              <Input
                required
                name="confirm"
                type="email"
                aria-label="确认邮箱"
                placeholder="输入当前邮箱以确认"
              />
            </Task>
          </details>
        </section>
      </div>
    </div>
  );
}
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

export function Operations({ data, role }: { data: Ops; role: StaffRole }) {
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
