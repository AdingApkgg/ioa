import { useState } from "react";
import { Link } from "react-router";
import { Button } from "./components/ui/button";
import "./workspace.css";

const paths = [
  "/api/auth/.well-known/openid-configuration",
  "/api/auth/jwks",
  "/api/v1/catalog",
  "/open/v1/openapi.json",
  "/api/v1/status",
] as const;
export default function Playground() {
  const [index, select] = useState(0);
  const [output, show] = useState("选择接口，发送一次实时请求。");
  const [busy, set] = useState(false);
  async function request() {
    set(true);
    const started = performance.now();
    try {
      const r = await fetch(paths[index] ?? paths[0], {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      const body = await r.json();
      show(
        `HTTP ${r.status} · ${Math.round(performance.now() - started)} ms\n\n${JSON.stringify(body, null, 2)}`,
      );
    } catch {
      show("请求未完成，请稍后重试。");
    } finally {
      set(false);
    }
  }
  return (
    <main className="workspace">
      <div className="wrap guide">
        <Link className="eyebrow" to="/docs">
          ← iOA 开发者文档
        </Link>
        <h1>API 调试台</h1>
        <p>直接读取本站的公开接口。请求不携带登录 Cookie，也无需粘贴任何密钥。</p>
        <section className="sheet">
          <label htmlFor="endpoint">GET</label>
          <select
            className="w-full my-4"
            id="endpoint"
            value={index}
            disabled={busy}
            onChange={(e) => {
              select(Number(e.target.value));
              show("等待请求");
            }}
          >
            {paths.map((path, i) => (
              <option key={path} value={i}>
                {path}
              </option>
            ))}
          </select>
          <Button disabled={busy} type="button" onClick={request}>
            {busy ? "请求中…" : "发送请求"}
          </Button>
          <pre aria-live="polite" className="overflow-auto max-h-[55vh]">
            {output}
          </pre>
        </section>
      </div>
    </main>
  );
}
