import { useState } from "react";
import { Link, useLoaderData } from "react-router";
import { Challenge } from "./components/challenge";
import { useLanguage } from "./components/language";

import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { post, registrationStatus } from "./lib/api";
export const clientLoader = registrationStatus;

export default function Recover() {
  const { t, toggle } = useLanguage();
  const { mailAvailable, siteKey } = useLoaderData<typeof clientLoader>();
  const [token] = useState(() =>
    typeof window === "undefined"
      ? ""
      : /^[a-zA-Z0-9_-]{1,256}$/.test(location.hash.slice(1))
        ? location.hash.slice(1)
        : "",
  );
  const [error, setError] = useState("");
  const [nonce, reset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  if (!mailAvailable)
    return (
      <>
        {toggle}
        <h1>{t("暂时无法找回密码", "Recovery unavailable")}</h1>
        <p className="lead">
          {t(
            "邮件服务尚未开放，当前无法发送重设链接。",
            "Email recovery is currently unavailable.",
          )}
        </p>
        <Link to="/login" className="main-link">
          {t("返回登录", "Back to sign in")}
        </Link>
      </>
    );
  return (
    <>
      {toggle}
      <p className="eyebrow">iOA</p>
      <h1>{token ? t("重设密码", "Reset password") : t("找回密码", "Account recovery")}</h1>
      <p className="lead">
        {done
          ? token
            ? t("密码已更新，请重新登录。", "Your password has been updated. Sign in again.")
            : t(
                "如果邮箱已注册，将收到一封有效期 15 分钟的邮件。",
                "If registered, you will receive a link valid for 15 minutes.",
              )
          : token
            ? t(
                "修改后会退出所有设备并撤销应用授权。",
                "This signs you out of all devices and revokes app access.",
              )
            : t("输入注册时使用的邮箱。", "Enter your registered email.")}
      </p>
      {!done && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            setError("");
            try {
              const fields = Object.fromEntries(new FormData(e.currentTarget));
              await post(token ? "recover/reset" : "recover/request", { ...fields, token });
              setDone(true);
              if (token) history.replaceState(null, "", "/recover");
            } catch (e) {
              reset((v) => v + 1);
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label htmlFor="value">{token ? t("新密码", "New password") : "邮箱"}</label>
          <Input
            id="value"
            type={token ? "password" : "email"}
            name={token ? "password" : "email"}
            autoComplete={token ? "new-password" : "email"}
            required
            minLength={token ? 12 : undefined}
            placeholder={token ? "至少 12 个字符" : "name@example.com"}
          />
          {!token && <Challenge key={nonce} siteKey={siteKey} action="recover" />}
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={busy} className="mt-6">
            {token ? t("更新密码", "Update password") : t("发送重设链接", "Send reset link")}
          </Button>
        </form>
      )}
      <Link to="/login" className="sub-link">
        {t("返回登录", "Back to sign in")}
      </Link>
    </>
  );
}
