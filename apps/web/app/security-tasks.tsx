import { type ReactNode, useState } from "react";
import { useRevalidator } from "react-router";
import {
  failureActions,
  type LoginFailure,
  loginSteps,
} from "../../../packages/auth/login-failure";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { type SocialProvider, socialLabels } from "./lib/api";

export const date = (at: Date) => new Date(at).toLocaleString("zh-CN", { hour12: false });
export function Task({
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
export function actionLabel({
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
