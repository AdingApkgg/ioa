import { useState } from "react";
import { Link, useLocation } from "react-router";
import { Challenge, LoadError, useFormSettings } from "./components/challenge";
import { useLanguage } from "./components/language";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { post } from "./lib/api";
export default function Register() {
  const { t, toggle } = useLanguage();
  const { settings, loadFailed, retrySettings, nonce, waiting, setVerified, refreshChallenge } =
    useFormSettings();
  const { open, mailAvailable, siteKey, invitations } = settings ?? {};
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const { search, hash, state } = useLocation();
  // 路由提示只允许提前编辑，不代表已获邀请或注册已开放。
  if (!settings && (state !== "email-draft" || search || hash)) {
    if (loadFailed) return <LoadError retry={retrySettings} t={t} />;
    return <p role="status">{t("正在检查注册状态…", "Checking registration…")}</p>;
  }
  if (settings && (!mailAvailable || (!open && !invitations)))
    return (
      <>
        {toggle}
        <h1>{t("注册尚未开放", "Registration is closed")}</h1>
        <p className="lead">
          {t("iOA 暂不接受新账号注册。", "New accounts are currently unavailable.")}
        </p>
        <Link className="main-link" to={`/login${search}`}>
          {t("返回登录", "Back to sign in")}
        </Link>
      </>
    );
  return (
    <>
      {toggle}
      <p className="eyebrow">
        iOA ·{" "}
        {!settings
          ? t("注册账号", "Create account")
          : open
            ? t("邮箱注册", "Email registration")
            : t("受邀注册", "Invitation only")}
      </p>
      <h1>
        {done ? t("账号已创建", "Account created") : t("创建 iOA 账号", "Create your iOA account")}
      </h1>
      {loadFailed ? (
        <LoadError retry={retrySettings} t={t} />
      ) : (
        <p className="lead">
          {!settings
            ? t(
                "正在检查注册状态，可先填写邮箱。",
                "Checking availability. You can enter your email now.",
              )
            : done
              ? t("邮箱已验证，使用新账号登录即可继续。", "Email verified. Sign in to continue.")
              : sent
                ? t(
                    "验证码已申请，10 分钟内有效，请查收。",
                    "Check your email. The code expires in 10 minutes.",
                  )
                : open
                  ? t("使用你的邮箱注册。", "Register with your email.")
                  : t(
                      "使用收到邀请的邮箱获取验证码。",
                      "Use your invited email to request a code.",
                    )}
        </p>
      )}
      {!done && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !settings || (!sent && waiting)) return;
            const data = Object.fromEntries(new FormData(e.currentTarget));
            if (!sent && siteKey && !data.challenge) return;
            setBusy(true);
            setError("");
            try {
              if (sent) {
                await post("register/confirm", data);
                setDone(true);
              } else {
                await post("register/send", { email, challenge: data.challenge });
                setSent(true);
              }
            } catch (e) {
              refreshChallenge();
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label htmlFor="email">{t("邮箱", "Email")}</label>
          <Input
            id="email"
            name="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            readOnly={sent}
            autoComplete="email"
            required
          />
          {!sent && (
            <Challenge
              key={nonce}
              siteKey={siteKey}
              action="register"
              t={t}
              onRetry={refreshChallenge}
              onReadyChange={setVerified}
            />
          )}
          {sent && (
            <>
              <label htmlFor="code">{t("验证码", "Verification code")}</label>
              <Input
                name="code"
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                pattern="[0-9]{8}"
              />
              <label htmlFor="name">{t("昵称", "Display name")}</label>
              <Input id="name" name="name" required maxLength={40} />
              <label htmlFor="password">{t("密码", "Password")}</label>
              <Input
                name="password"
                id="password"
                type="password"
                required
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                placeholder="至少 12 个字符"
              />
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <Button type="submit" className="mt-6" disabled={busy || (!sent && waiting)}>
            {sent ? t("验证并注册", "Verify and register") : t("获取验证码", "Send code")}
          </Button>
          {sent && (
            <button
              type="button"
              className="sub-link mx-auto"
              onClick={() => {
                setError("");
                refreshChallenge();
                setSent(false);
              }}
            >
              {t("更换邮箱或重新获取", "Change email or resend")}
            </button>
          )}
        </form>
      )}
      <Link className={done ? "main-link" : "sub-link"} to={`/login${search}`}>
        {t("返回登录", "Back to sign in")}
      </Link>
    </>
  );
}
