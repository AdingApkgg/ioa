import { ShieldCheck } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Link, Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation } from "react-router";
import { preparePublicLinks } from "./lib/initial";
import "./style.css";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <meta name="theme-color" content="#f5f6fa" />
        <link rel="icon" type="image/svg+xml" href="/icon.svg" />
        <meta name="application-name" content="iOA" />
        <meta property="og:site_name" content="iOA" />
        <title>iOA</title>
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}
export function HydrateFallback() {
  return (
    <p className="loading" role="status">
      正在连接 iOA…
    </p>
  );
}
export function ErrorBoundary() {
  return (
    <main className="loading">
      <h1>页面不可用</h1>
      <a href="/">返回 iOA</a>
    </main>
  );
}
export default function Root() {
  const { pathname, search, hash } = useLocation();
  useEffect(() => {
    if (!search && !hash) return preparePublicLinks(pathname);
  }, [pathname, search, hash]);
  if (
    /^\/(status|account|security|developer(?:\/(?:debug|usage|playground))?|admin|docs|info\/[^/]+)\/?$/.test(
      pathname,
    )
  )
    return <Outlet />;
  return (
    <main className="shell">
      <section className="panel">
        <aside className="scene" aria-label="iOA 账号服务">
          <div className="brand">
            <span className="symbol" aria-hidden="true" />
            <span>iOA</span>
          </div>
          <div className="scene-copy">
            <p>IDENTITY &amp; ACCESS</p>
            <h2>
              一个账号，
              <br />
              由你决定如何连接。
            </h2>
          </div>
        </aside>
        <section className="content">
          <div className="inner">
            <Outlet />
          </div>
          <footer>
            <ShieldCheck size={15} />
            <Link to="/status">服务状态</Link> · <Link to="/info/privacy">隐私</Link> ·{" "}
            <Link to="/info/terms">条款</Link> ·{" "}
            <a href="https://github.com/AdingApkgg/ioa">源码</a>
            <span aria-hidden="true">·</span>
            {import.meta.env.VITE_IOA_PRODUCTION ? "账号安全" : "本地测试环境"}
          </footer>
        </section>
      </section>
    </main>
  );
}
