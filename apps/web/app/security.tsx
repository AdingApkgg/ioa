import { FileDown, Fingerprint, History, KeyRound, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link, useLoaderData } from "react-router";
import type { links } from "../../api/external";
import type { securityOverview } from "../../api/security";
import { Aliases } from "./aliases";
import { ProviderIcon } from "./components/provider-icon";
import { parseTotpSetup, TotpSetup } from "./components/totp-setup";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { post, type SocialProvider, socialLabels, socialProviders } from "./lib/api";
import { factor, registerKey } from "./lib/factors";
import { actionLabel, date, Task } from "./security-tasks";
import { loadWorkspace, Workspace } from "./workspace";

export const clientLoader = () => loadWorkspace("security");
export default function SecurityPage() {
  const { section, data, extra, panel } = useLoaderData<typeof clientLoader>();
  return (
    <Workspace section={section} data={data}>
      <Security email={data.me.email} info={extra as Overview} external={panel} />
    </Workspace>
  );
}
export type Overview = Awaited<ReturnType<typeof securityOverview>>;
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

function Security({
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
