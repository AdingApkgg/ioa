import { useState } from "react";
import { Link } from "react-router";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { factor } from "./lib/factors";
import { adminLogin, afterLogin } from "./lib/session";
export default function MFA() {
  const admin = adminLogin();
  const [backup, setBackup] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <p className="eyebrow">iOA</p>
      <h1>{admin ? "验证管理员身份" : "两步验证"}</h1>
      <p className="lead">
        {admin && "本次登录只需验证一次，完成后自动进入管理后台。"}
        {backup ? "每个恢复码仅可使用一次。" : "请打开身份验证器，输入当前的 6 位验证码。"}
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          const code = new FormData(e.currentTarget).get("code");
          try {
            await factor(backup ? "two-factor/verify-backup-code" : "two-factor/verify-totp", {
              code,
            });
            location.replace(
              location.search ? `/consent${location.search}` : afterLogin("/account"),
            );
          } catch (e) {
            setMessage((e as Error).message);
            setBusy(false);
          }
        }}
      >
        <label htmlFor="code">{backup ? "恢复码" : "动态验证码"}</label>
        <Input
          key={String(backup)}
          id="code"
          name="code"
          autoComplete="one-time-code"
          inputMode={backup ? "text" : "numeric"}
          maxLength={backup ? undefined : 6}
          pattern={backup ? undefined : "[0-9]{6}"}
          required
        />
        {message && <p role="alert">{message}</p>}
        <Button type="submit" className="mt-5" disabled={busy}>
          {admin ? "验证并进入后台" : "验证登录"}
        </Button>
      </form>
      <button
        type="button"
        className="sub-link mx-auto"
        onClick={() => {
          setBackup(!backup);
          setMessage("");
        }}
      >
        {backup ? "使用动态验证码" : "使用恢复码"}
      </button>
      <Link to={admin ? "/login#admin" : "/login"} className="sub-link">
        返回登录
      </Link>
    </>
  );
}
