import { Activity, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import "./workspace.css";

type Sample = { identity: boolean; worker: boolean; mail: boolean; at: number };
export default function Status() {
  const [sample, set] = useState<Sample | null | undefined>();
  const [key, refresh] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    async function check() {
      try {
        const r = await fetch("/api/v1/status", {
          signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(6500)]),
          cache: "no-store",
        });
        if (!r.ok) throw Error();
        const s = await r.json();
        if (!ctl.signal.aborted) set(s);
      } catch {
        if (!ctl.signal.aborted) set(null);
      }
    }
    if (key > 0) set(undefined);
    check();
    const timer = setInterval(check, 60000);
    return () => {
      ctl.abort();
      clearInterval(timer);
    };
  }, [key]);
  const ok = sample?.identity && sample.worker && sample.mail;
  return (
    <main className="workspace">
      <header>
        <div className="wrap row">
          <Link to="/" className="brand">
            <span className="symbol" />
            iOA
          </Link>
          <button type="button" className="actions" onClick={() => refresh((v) => v + 1)}>
            <RefreshCw />
            刷新
          </button>
        </div>
      </header>
      <div className="wrap">
        <div className="intro">
          <p className="eyebrow">SERVICE STATUS</p>
          <h1>
            {sample === undefined
              ? "正在检查…"
              : sample === null
                ? "暂时无法读取状态"
                : ok
                  ? "各项服务运行正常"
                  : "部分服务异常"}
          </h1>
          <p>每分钟检查一次。邮件状态反映内部队列，不代表每封邮件都会送达。</p>
        </div>
        <section className="sheet">
          <h2>
            <Activity />
            服务状态
          </h2>
          {(
            [
              ["identity", "账号与登录"],
              ["worker", "后台任务"],
              ["mail", "邮件队列"],
            ] as const
          ).map(([k, name]) => (
            <div className="row py-4 border-b border-slate-200" key={k}>
              <strong>{name}</strong>
              <span className={`pill ${sample?.[k] ? "active" : "rejected"}`}>
                {!sample ? "未知" : sample[k] ? "正常" : "异常"}
              </span>
            </div>
          ))}
          {sample && <p className="mt-4">检查时间 {new Date(sample.at).toLocaleString("zh-CN")}</p>}
        </section>
        <Link to="/info/privacy">隐私说明</Link> · <Link to="/docs">开发者文档</Link>
      </div>
    </main>
  );
}
