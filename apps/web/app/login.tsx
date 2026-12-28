import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Challenge, LoadError, useFormSettings } from "./components/challenge";
import { useLanguage } from "./components/language";
import { ProviderIcon } from "./components/provider-icon";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { ApiError, post, socialLabels, socialProviders } from "./lib/api";
import { keyLogin } from "./lib/factors";
import { prepareWorkspace } from "./lib/initial";
import { hintedChallenge, loginOptions, preloadChallenge } from "./lib/login-options";
import { afterLogin, session, submit } from "./lib/session";

export default function Login() {
  const { t, toggle } = useLanguage();
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const { settings, loadFailed, retrySettings, nonce, waiting, setVerified, refreshChallenge } =
    useFormSettings("login");
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [signedIn, setSignedIn] = useState<boolean>();
  const sessionVersion = useRef(0);
  const [sessionFailed, setSessionFailed] = useState(false);
  const [hints] = useState(loginOptions);
  const [reserveChallenge] = useState(hintedChallenge);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (import.meta.env.VITE_IOA_PRODUCTION && !location.search) preloadChallenge();
    setMounted(true);
    function restored(event: PageTransitionEvent) {
      if (event.persisted) setBusy(false);
    }
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);
  const refreshSession = useCallback(async () => {
    const request = ++sessionVersion.current;
    setSignedIn(undefined);
    setSessionFailed(false);
    const active = await session().then(Boolean, () => undefined);
    if (request === sessionVersion.current) {
      setSignedIn(active);
      setSessionFailed(active === undefined);
    }
  }, []);
  useEffect(() => {
    // 带授权请求的登录页由原 OAuth 流程决定是否需要重新登录。
    if (search) return;
    function visible(event: Event) {
      if (event instanceof PageTransitionEvent && !event.persisted) return;
      if (document.visibilityState === "visible") void refreshSession();
    }
    void refreshSession();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pageshow", visible);
    return () => {
      sessionVersion.current++;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pageshow", visible);
    };
  }, [search, refreshSession]);
  const providers =
    search || loadFailed
      ? []
      : settings
        ? socialProviders.filter((name) => settings[name] === true)
        : hints;
  const [message, setMessage] = useState<string>();
  const notice =
    message ??
    (mounted && hash === "#social-failed"
      ? t(
          "未能登录。请先用原方式登录，在安全设置绑定外部账号。",
          "Sign in with your original method and link the account under Security first.",
        )
      : "");
  if (!search && signedIn) {
    return (
      <>
        {toggle}
        <p className="eyebrow">iOA</p>
        <h1>{t("已登录 iOA", "Signed in to iOA")}</h1>
        <p className="lead">
          {hash === "#social-failed"
            ? t(
                "外部授权没有完成，当前账号仍已登录。请在同一浏览器的安全设置中重新发起绑定。",
                "Authorization didn't finish. You're still signed in. Restart linking in Security in this browser.",
              )
            : t(
                "添加登录方式请前往安全设置。要换账号，请先退出或使用无痕窗口。",
                "Add a sign-in method in Security. To switch accounts, sign out or use a private window.",
              )}
        </p>
        <Link className="main-link" to="/security">
          {t("绑定或管理外部账号", "Link or manage external accounts")}
        </Link>
        <Button
          className="mt-3"
          variant="outline"
          onClick={() => window.location.assign(afterLogin("/account"))}
        >
          {hash === "#admin"
            ? t("进入管理后台", "Open admin")
            : t("继续使用当前账号", "Continue with this account")}
        </Button>
        <Link className="sub-link" to="/">
          {t("查看当前账号或退出登录", "View account or sign out")}
        </Link>
      </>
    );
  }
  return (
    <>
      {toggle}
      <p className="eyebrow">iOA</p>
      <h1>{t("登录 iOA", "Sign in to iOA")}</h1>
      <p className="lead">
        {mounted && hash === "#email-updated"
          ? "登录邮箱已更改，请用新邮箱重新登录。"
          : mounted && hash === "#password-updated"
            ? "密码已修改，请用新密码重新登录。"
            : t("使用邮箱和密码继续。", "Continue with your email and password.")}
      </p>
      <form
        method="post"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || waiting) return;
          const fields = new FormData(e.currentTarget);
          if (settings?.siteKey && !fields.get("challenge")) return;
          setBusy(true);
          setMessage("");
          const query = window.location.search.slice(1);
          try {
            await submit("sign-in/email", {
              email: fields.get("email"),
              password: fields.get("password"),
              challenge: fields.get("challenge"),
              ...(query ? { oauth_query: query } : {}),
            });
          } catch (err) {
            refreshChallenge();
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
        {!settings && !loadFailed && reserveChallenge && (
          <div aria-hidden="true" data-ioa-slot="" className="my-4 h-[65px]" />
        )}
        <Challenge
          key={nonce}
          siteKey={settings?.siteKey}
          action="login"
          t={t}
          onRetry={refreshChallenge}
          onReadyChange={setVerified}
        />
        {(loadFailed || (sessionFailed && !search)) && (
          <LoadError
            t={t}
            session={sessionFailed && !search}
            settings={loadFailed}
            retry={() => {
              if (loadFailed) void retrySettings();
              if (sessionFailed && !search) void refreshSession();
            }}
          />
        )}
        {notice && <p role="alert">{notice}</p>}
        <Button className="mt-7" type="submit" disabled={busy || waiting}>
          {busy
            ? t("正在登录…", "Signing in…")
            : waiting && !loadFailed
              ? t("等待安全验证…", "Waiting for verification…")
              : t("登录并继续", "Sign in")}{" "}
          <ArrowRight size={18} />
        </Button>
        {providers.length > 0 && (
          <fieldset
            className="social-options"
            aria-label={t("第三方登录", "Sign in with")}
            aria-busy={waiting || signedIn !== false}
          >
            {providers.map((provider) => (
              <Button
                key={provider}
                data-provider={provider}
                aria-label={t(
                  `使用 ${socialLabels[provider]} 登录`,
                  `Sign in with ${socialLabels[provider]}`,
                )}
                type="button"
                variant="outline"
                className="px-2 text-sm"
                disabled={busy || waiting || signedIn !== false}
                onClick={async (e) => {
                  const form = e.currentTarget.closest("form");
                  if (!form || busy || waiting || signedIn !== false || !settings?.[provider])
                    return;
                  const deadline = AbortSignal.timeout(12000);
                  setBusy(true);
                  setMessage("");
                  try {
                    // 跨标签会话变化由同一次 POST 判定。服务端在消费验证令牌前返回 409。
                    const challenge = new FormData(form).get("challenge");
                    if (!form.isConnected || (settings?.siteKey && !challenge)) {
                      setBusy(false);
                      return;
                    }
                    const start = post("social/start", { provider, challenge }, deadline);
                    prepareWorkspace();
                    const { url } = await start;
                    location.assign(url);
                  } catch (err) {
                    if (err instanceof ApiError && err.code === "already_signed_in") {
                      sessionVersion.current++;
                      setSignedIn(true);
                      setBusy(false);
                      return;
                    }
                    refreshChallenge();
                    // 响应头到达后读正文超时，浏览器也可能抛出 AbortError。
                    setMessage(
                      deadline.aborted
                        ? t(
                            "登录请求超时，请重新验证后再试。",
                            "Sign-in timed out. Verify and try again.",
                          )
                        : err instanceof ApiError
                          ? err.message
                          : t("暂时无法登录，请稍后重试。", "Unable to sign in. Please try again."),
                    );
                    setBusy(false);
                  }
                }}
              >
                <ProviderIcon name={provider} />
                {socialLabels[provider]}
              </Button>
            ))}
          </fieldset>
        )}
      </form>
      <Button
        className="mt-3"
        variant="outline"
        disabled={busy || !mounted}
        onClick={async () => {
          setBusy(true);
          try {
            prepareWorkspace();
            await keyLogin();
            if (location.search) window.location.assign(`/consent${location.search}`);
            else await navigate(afterLogin("/account"), { replace: true });
          } catch {
            setMessage("未完成通行密钥验证，可使用密码登录。");
            setBusy(false);
          }
        }}
      >
        {t("使用通行密钥登录", "Sign in with a passkey")}
      </Button>
      <div className="flex justify-between">
        <Link
          className="sub-link"
          to="/recover"
          state={!search && settings?.mailAvailable ? "email-draft" : null}
        >
          {t("忘记密码", "Forgot password")}
        </Link>
        <Link
          className="sub-link"
          to={`/register${search}`}
          state={!search && settings?.mailAvailable ? "email-draft" : null}
        >
          {t("注册账号", "Create account")}
        </Link>
      </div>
    </>
  );
}
