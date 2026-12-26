import { useEffect, useRef, useState } from "react";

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
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (window.turnstile ? ok(window.turnstile) : fail());
    s.onerror = () => {
      loader = undefined;
      fail();
    };
    document.head.append(s);
  });
  return loader;
}
export function Challenge({
  siteKey,
  action,
  onReadyChange,
}: {
  siteKey?: string;
  action: "register" | "recover" | "login";
  onReadyChange?: (ready: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!siteKey) return;
    let mounted = true,
      id: string | undefined;
    function change(value: string, error = false) {
      if (!mounted) return;
      setToken(value);
      setFailed(error);
      onReadyChange?.(!!value);
    }
    widget()
      .then((api) => {
        if (mounted && ref.current)
          id = api.render(ref.current, {
            sitekey: siteKey,
            action,
            size: "flexible",
            theme: "auto",
            "response-field": false,
            callback: (value: string) => change(value),
            "expired-callback": () => change(""),
            "timeout-callback": () => change(""),
            "error-callback": () => change("", true),
            "unsupported-callback": () => change("", true),
          });
      })
      .catch(() => {
        change("", true);
      });
    return () => {
      mounted = false;
      if (id) window.turnstile?.remove(id);
    };
  }, [siteKey, action, onReadyChange]);
  if (!siteKey) return null;
  return (
    <>
      <div className="my-4" ref={ref} />
      <input type="hidden" name="challenge" value={token} />
      {failed && <p role="alert">安全验证加载失败，请刷新后重试。</p>}
    </>
  );
}
