import { useCallback, useEffect, useRef, useState } from "react";
import { formSettings, socialProviders } from "../lib/api";
import { challengeScript, rememberLoginOptions } from "../lib/login-options";
import type { useLanguage } from "./language";
import { Button } from "./ui/button";

// 表单可以先接受本地输入，提交必须等配置和本次人机验证都就绪。
export function useFormSettings(page: "login" | "registration" = "registration") {
  const [settings, load] = useState<Awaited<ReturnType<typeof formSettings>>>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [nonce, reset] = useState(0);
  const [verified, setVerified] = useState(false);
  const refreshChallenge = useCallback(() => {
    setVerified(false);
    reset((n) => n + 1);
  }, []);
  const version = useRef(0);
  const retrySettings = useCallback(async () => {
    const request = ++version.current;
    setLoadFailed(false);
    try {
      const data = await formSettings(page);
      if (request !== version.current) return;
      rememberLoginOptions(
        [...socialProviders.filter((p) => data[p]), ...(data.siteKey ? ["challenge"] : [])].join(
          " ",
        ),
      );
      load(data);
    } catch {
      if (request === version.current) setLoadFailed(true);
    }
  }, [page]);
  useEffect(() => {
    void retrySettings();
    return () => {
      version.current++;
    };
  }, [retrySettings]);
  useEffect(() => {
    function restored(event: PageTransitionEvent) {
      if (event.persisted) refreshChallenge();
    }
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [refreshChallenge]);
  const waiting = !settings || (!!settings.siteKey && !verified);
  return { settings, loadFailed, retrySettings, nonce, waiting, setVerified, refreshChallenge };
}

type Translate = ReturnType<typeof useLanguage>["t"];
export function LoadError({
  retry,
  session = false,
  settings = true,
  t,
}: {
  retry: () => void;
  session?: boolean;
  settings?: boolean;
  t: Translate;
}) {
  return (
    <div role="alert">
      {session && settings
        ? t("无法加载登录配置和会话。", "Could not load sign-in settings or session.")
        : session
          ? t("无法确认登录状态。", "Could not check your session.")
          : t("配置加载失败。", "Could not load settings.")}
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        {t("重新加载", "Retry")}
      </Button>
    </div>
  );
}

type Widget = {
  render: (el: HTMLElement, settings: Record<string, unknown>) => string;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Widget;
  }
}
let loader: Promise<Widget> | undefined;
function widget() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loader ??= new Promise<Widget>((ok, fail) => {
    const s = document.createElement("script");
    s.src = challengeScript;
    s.async = true;
    function finish() {
      clearTimeout(timer);
      s.onload = s.onerror = null;
      if (window.turnstile) ok(window.turnstile);
      else {
        s.remove();
        document.querySelector("link[data-ioa-challenge]")?.remove();
        loader = undefined;
        fail(new Error("验证组件加载失败"));
      }
    }
    const timer = setTimeout(finish, 8000);
    s.onload = s.onerror = finish;
    document.head.append(s);
  });
  return loader;
}
export function Challenge({
  siteKey,
  action,
  t,
  onRetry,
  onReadyChange,
}: {
  siteKey?: string;
  action: "register" | "recover" | "login";
  t: Translate;
  onRetry: () => void;
  onReadyChange?: (ready: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState(false);
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!siteKey) return;
    let mounted = true,
      id: string | undefined;
    // 脚本已下载但组件始终没有回调时允许手动重试，保留正在进行的验证。
    let timer: number | undefined;
    function watch() {
      timer = window.setTimeout(() => setDelayed(true), 12000);
    }
    function change(value: string, error = false) {
      if (!mounted) return;
      clearTimeout(timer);
      setDelayed(false);
      if (!value && !error) watch();
      setToken(value);
      setFailed(error);
      onReadyChange?.(!!value);
    }
    widget()
      .then((api) => {
        if (mounted && ref.current) {
          watch();
          id = api.render(ref.current, {
            sitekey: siteKey,
            action,
            size: "flexible",
            theme: "auto",
            "response-field": false,
            callback: (value: string) => change(value),
            "expired-callback": () => change(""),
            "timeout-callback": () => change("", true),
            "error-callback": () => change("", true),
            "unsupported-callback": () => change("", true),
          });
        }
      })
      .catch(() => {
        change("", true);
      });
    return () => {
      mounted = false;
      clearTimeout(timer);
      if (id) window.turnstile?.remove(id);
    };
  }, [siteKey, action, onReadyChange]);
  if (!siteKey) return null;
  return (
    <>
      <div className={action === "login" ? "check-host" : "my-4"} ref={ref} />
      <input type="hidden" name="challenge" value={token} />
      {(failed || delayed) && (
        <div role={failed ? "alert" : "status"}>
          {failed
            ? t("安全验证未完成。", "Verification incomplete.")
            : t("仍在等待验证。", "Still waiting for verification.")}
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            {t("重试验证", "Retry verification")}
          </Button>
        </div>
      )}
    </>
  );
}
