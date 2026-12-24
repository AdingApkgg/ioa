import { BookUser, CircleUserRound, Fingerprint, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useLoaderData } from "react-router";
import type { AppIcon } from "../../../packages/auth/app-icons";
import { scopeInfo } from "../../../packages/auth/catalog";
import { AppMark } from "./components/app-icon";
import { Button } from "./components/ui/button";
import { submit } from "./lib/session";

const scopes = {
  openid: [Fingerprint, ...scopeInfo.openid],
  profile: [CircleUserRound, ...scopeInfo.profile],
  "grant:read": [BookUser, ...scopeInfo["grant:read"]],
  "account:read": [BookUser, ...scopeInfo["account:read"]],
  offline_access: [RefreshCw, ...scopeInfo.offline_access],
} as const;
type Details = {
  icon: AppIcon;
  name: string;
  host: string;
  publisher: string;
  purpose: string;
  homepage: string;
  privacy: string;
  environment: string;
  email: string;
  scopes: (keyof typeof scopes)[];
  query: string;
};
export async function clientLoader({ request }: { request: Request }): Promise<Details | null> {
  const res = await fetch(`/api/v1/consent${new URL(request.url).search}`, { cache: "no-store" });
  return res.ok ? res.json() : null;
}
export default function Consent() {
  const details = useLoaderData<typeof clientLoader>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (!details)
    return (
      <>
        <h1>授权请求已失效</h1>
        <p className="lead">请回到原应用，重新发起登录。</p>
      </>
    );
  const decide = async (accept: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await submit("oauth2/consent", {
        accept,
        oauth_query: details.query,
        scope: details.scopes.filter((s) => !excluded.includes(s)).join(" "),
      });
    } catch {
      setMessage("授权未能完成，请返回原应用重试。");
      setBusy(false);
    }
  };
  return (
    <>
      <p className="eyebrow">应用授权 · {details.environment === "test" ? "测试" : "正式"}环境</p>
      <h1 className="brand-pair">
        <AppMark icon={details.icon} />
        {details.name} 请求访问
      </h1>
      <p className="lead">
        <a
          className="text-primary underline"
          href={details.homepage}
          target="_blank"
          rel="noreferrer"
        >
          {details.publisher}
        </a>{" "}
        · 返回地址 · {details.host}
        <br />
        {details.purpose} ·{" "}
        <a
          className="text-primary underline"
          href={details.privacy}
          target="_blank"
          rel="noreferrer"
        >
          隐私政策
        </a>
      </p>
      <p className="mb-4 flex gap-2 items-center justify-between text-sm">
        {details.email}
        <button
          type="button"
          className="text-primary shrink-0"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await fetch("/api/auth/sign-out", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              });
              if (!r.ok) throw new Error();
              window.location.replace(`/login?${details.query}`);
            } catch {
              setBusy(false);
              setMessage("切换失败，请重试。");
            }
          }}
        >
          切换账号
        </button>
      </p>
      <ul className="permissions">
        {details.scopes.map((scope) => {
          const [Icon, title, hint] = scopes[scope];
          return (
            <li key={scope}>
              <Icon size={20} />
              <div>
                <strong>{title}</strong>
                <p>{hint}</p>
              </div>
              {scope === "openid" ? (
                <span className="ml-auto text-xs text-slate-500">必选</span>
              ) : (
                <input
                  type="checkbox"
                  aria-label={title}
                  className="ml-auto mt-1 size-5 shrink-0 accent-primary"
                  disabled={busy}
                  checked={!excluded.includes(scope)}
                  onChange={(e) =>
                    setExcluded(
                      e.target.checked ? excluded.filter((s) => s !== scope) : [...excluded, scope],
                    )
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
      {message && <p role="alert">{message}</p>}
      <div className="flex gap-3">
        <Button variant="outline" onClick={() => decide(false)} disabled={busy}>
          拒绝
        </Button>
        <Button onClick={() => decide(true)} disabled={busy}>
          允许访问
        </Button>
      </div>
    </>
  );
}
