import { Mail } from "lucide-react";
import { useState } from "react";
import { useRevalidator } from "react-router";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { ApiError, post } from "./lib/api";
import type { Overview } from "./security";

type AliasAction =
  { kind: "start" | "remove"; email: string } | { kind: "confirm"; email: string; id: string };

export function Aliases({ email, info }: { email: string; info: Overview }) {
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
