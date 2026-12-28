import { ArrowRight, Eye, EyeOff, Fingerprint } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Challenge, LoadError, useFormSettings } from "./components/challenge";
import { useLanguage } from "./components/language";
import { ProviderIcon } from "./components/provider-icon";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { ApiError, post, type SocialProvider, socialLabels, socialProviders } from "./lib/api";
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
  const [pending, setPending] = useState<SocialProvider | "password" | "passkey">();
  const busy = pending !== undefined;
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
      if (event.persisted) setPending(undefined);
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
  const showChallenge = settings ? !!settings.siteKey : !loadFailed && reserveChallenge;
  function providerStatus() {
    if (pending && pending !== "password" && pending !== "passkey") {
      const name = socialLabels[pending];
      return t(`正在前往 ${name}…`, `Opening ${name}…`);
    }
    // 预渲染页会按配置裁剪验证框。提示要等配置返回，否则首屏文字不一致会重建表单。
    if (settings?.siteKey && waiting)
      return t("验证后可用第三方登录", "Verify to use social sign-in");
    if (!waiting && signedIn === undefined && !sessionFailed)
      return t("正在确认登录状态…", "Checking your session…");
    return t("第三方登录", "Sign in with");
  }
  return (
    <div className="login" lang={t("zh-CN", "en")}>
      <div className="login-head">
        <h1>{t("登录 iOA", "Sign in to iOA")}</h1>
        {toggle}
      </div>
      {mounted && hash === "#email-updated" && (
        <p role="status">
          {t("登录邮箱已更改，请用新邮箱重新登录。", "Use your new email to sign in.")}
        </p>
      )}
      {mounted && hash === "#password-updated" && (
        <p role="status">
          {t("密码已修改，请用新密码重新登录。", "Use your new password to sign in.")}
        </p>
      )}
      <form
        method="post"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || waiting) return;
          try {
            const fields = new FormData(e.currentTarget);
            if (settings?.siteKey && !fields.get("challenge")) return;
            setPending("password");
            setMessage("");
            const query = window.location.search.slice(1);
            await submit("sign-in/email", {
              email: fields.get("email"),
              password: fields.get("password"),
              challenge: fields.get("challenge"),
              ...(query ? { oauth_query: query } : {}),
            });
          } catch (err) {
            refreshChallenge();
            setMessage(err instanceof Error ? err.message : "请检查网络后重试。");
            setPending(undefined);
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
            aria-label={reveal ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
            className="absolute right-0 top-0 grid h-12 w-12 place-items-center text-slate-500"
            onClick={() => setReveal(!reveal)}
          >
            {reveal ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        {showChallenge && (
          <div data-ioa-slot="">
            <Challenge
              key={nonce}
              siteKey={settings?.siteKey}
              action="login"
              t={t}
              onRetry={refreshChallenge}
              onReadyChange={setVerified}
            />
            {waiting && (
              <span role="status" className="check-loading">
                {t("正在加载安全验证…", "Loading security check…")}
              </span>
            )}
          </div>
        )}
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
        {notice && (
          <p role="alert" tabIndex={-1} ref={focusError}>
            {notice}
          </p>
        )}
        <Button type="submit" aria-busy={pending === "password"} disabled={busy || waiting}>
          {pending === "password" ? t("正在登录…", "Signing in…") : t("登录并继续", "Sign in")}
          {pending !== "password" && <ArrowRight size={18} />}
        </Button>
        {providers.length > 0 && (
          <fieldset className="social-options" aria-label={t("第三方登录", "Sign in with")}>
            <legend>
              <span role="status">{providerStatus()}</span>
            </legend>
            {providers.map((provider) => (
              <Button
                key={provider}
                data-provider={provider}
                aria-busy={pending === provider}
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
                  const challenge = new FormData(form).get("challenge");
                  if (!form.isConnected || (settings.siteKey && !challenge)) return;
                  setPending(provider);
                  setMessage("");
                  try {
                    // 跨标签会话变化由同一次 POST 判定。服务端在消费验证令牌前返回 409。
                    const start = post("social/start", { provider, challenge }, deadline);
                    prepareWorkspace();
                    const { url } = await start;
                    location.assign(url);
                  } catch (err) {
                    if (err instanceof ApiError && err.code === "already_signed_in") {
                      sessionVersion.current++;
                      setSignedIn(true);
                      setPending(undefined);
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
                    setPending(undefined);
                  }
                }}
              >
                {pending !== provider && <ProviderIcon name={provider} />}
                {socialLabels[provider]}
              </Button>
            ))}
          </fieldset>
        )}
      </form>
      <Button
        className="passkey"
        aria-busy={pending === "passkey"}
        variant="outline"
        disabled={busy || !mounted}
        onClick={async () => {
          if (busy) return;
          setPending("passkey");
          setMessage("");
          try {
            prepareWorkspace();
            await keyLogin();
            if (location.search) window.location.assign(`/consent${location.search}`);
            else await navigate(afterLogin("/account"), { replace: true });
          } catch {
            setMessage(
              t(
                "未完成通行密钥验证，可使用密码登录。",
                "Passkey verification was cancelled or failed. Try your password.",
              ),
            );
            setPending(undefined);
          }
        }}
      >
        {pending !== "passkey" && <Fingerprint size={19} />}
        {pending === "passkey"
          ? t("正在验证通行密钥…", "Checking passkey…")
          : t("使用通行密钥登录", "Sign in with a passkey")}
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
    </div>
  );
}

// 提交按钮禁用后，键盘焦点可能回到页面起点。用户若已回到输入框则不要打断。
function focusError(el: HTMLParagraphElement | null) {
  if (el && document.activeElement === document.body) el.focus();
}
