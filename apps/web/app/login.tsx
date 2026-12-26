import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { Challenge } from "./components/challenge";
import { useLanguage } from "./components/language";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { post, registrationStatus, socialLabels, socialProviders } from "./lib/api";
import { keyLogin } from "./lib/factors";
import { submit } from "./lib/session";

export default function Login() {
  const { t, toggle } = useLanguage();
  const { search, hash } = useLocation();
  const [nonce, reset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [settings, load] = useState<Awaited<ReturnType<typeof registrationStatus>>>();
  useEffect(() => {
    registrationStatus()
      .then(load)
      .catch(() => {});
  }, []);
  const providers = search ? [] : socialProviders.filter((name) => settings?.[name] === true);
  const [message, setMessage] = useState(
    hash === "#social-failed"
      ? t(
          "未能登录。请先用原方式登录，在安全设置绑定外部账号。",
          "Sign in with your original method and link the account under Security first.",
        )
      : "",
  );
  return (
    <>
      {toggle}
      <p className="eyebrow">iOA</p>
      <h1>{t("登录 iOA", "Sign in to iOA")}</h1>
      <p className="lead">
        {hash === "#email-updated"
          ? "登录邮箱已更改，请用新邮箱重新登录。"
          : hash === "#password-updated"
            ? "密码已修改，请用新密码重新登录。"
            : t("使用邮箱和密码继续。", "Continue with your email and password.")}
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setMessage("");
          const fields = new FormData(e.currentTarget);
          const query = window.location.search.slice(1);
          try {
            await submit("sign-in/email", {
              email: fields.get("email"),
              password: fields.get("password"),
              challenge: fields.get("challenge"),
              ...(query ? { oauth_query: query } : {}),
            });
          } catch (err) {
            reset((v) => v + 1);
            setMessage(err instanceof Error ? err.message : "请检查网络后重试。");
            setBusy(false);
          }
        }}
      >
        <label htmlFor="email">{t("邮箱", "Email")}</label>
        <Input
          id="email"
          type="email"
          name="email"
          autoComplete="username"
          placeholder="name@example.com"
          required
        />
        <label htmlFor="password">{t("密码", "Password")}</label>
        <div className="relative">
          <Input
            id="password"
            className="pr-12"
            name="password"
            autoComplete="current-password"
            type={reveal ? "text" : "password"}
            required
          />
          <button
            type="button"
            aria-label={reveal ? "隐藏密码" : "显示密码"}
            className="absolute right-0 top-0 grid h-12 w-12 place-items-center text-slate-500"
            onClick={() => setReveal(!reveal)}
          >
            {reveal ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        <Challenge key={nonce} siteKey={settings?.siteKey} action="login" />
        {message && <p role="alert">{message}</p>}
        <Button className="mt-7" type="submit" disabled={busy}>
          {busy ? t("正在登录…", "Signing in…") : t("登录并继续", "Sign in")}{" "}
          <ArrowRight size={18} />
        </Button>
        {providers.length > 0 && (
          <div className="social-options">
            {providers.map((provider) => (
              <Button
                key={provider}
                type="button"
                variant="outline"
                className="px-2 text-sm"
                disabled={busy}
                onClick={async (e) => {
                  const form = e.currentTarget.closest("form");
                  if (!form || busy) return;
                  setBusy(true);
                  setMessage("");
                  try {
                    const { url } = await post("social/start", {
                      provider,
                      challenge: new FormData(form).get("challenge"),
                    });
                    location.assign(url);
                  } catch (err) {
                    reset((n) => n + 1);
                    setMessage(
                      err instanceof Error ? err.message : t("登录失败", "Sign-in failed"),
                    );
                    setBusy(false);
                  }
                }}
              >
                {t(`使用 ${socialLabels[provider]} 登录`, `Sign in with ${socialLabels[provider]}`)}
              </Button>
            ))}
          </div>
        )}
      </form>
      <Button
        className="mt-3"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await keyLogin();
          } catch {
            setMessage("未完成通行密钥验证，可使用密码登录。");
            setBusy(false);
          }
        }}
      >
        {t("使用通行密钥登录", "Sign in with a passkey")}
      </Button>
      <div className="flex justify-between">
        <Link className="sub-link" to="/recover">
          {t("忘记密码", "Forgot password")}
        </Link>
        <Link className="sub-link" to={`/register${search}`}>
          {t("注册账号", "Create account")}
        </Link>
      </div>
    </>
  );
}
