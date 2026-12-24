import { useState } from "react";
import { Link } from "react-router";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { factor } from "./lib/factors";
import { afterLogin } from "./lib/session";
export default function MFA() {
  const [backup, setBackup] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <p className="eyebrow">iOA</p>
      <h1>两步验证</h1>
      <p className="lead">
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
            location.assign(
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
          required
        />
        {message && <p role="alert">{message}</p>}
        <Button type="submit" className="mt-5" disabled={busy}>
          验证登录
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
      <Link to="/login" className="sub-link">
        返回登录
      </Link>
    </>
  );
}
