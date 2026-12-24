import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { Link, useLoaderData } from "react-router";
import { Button } from "./components/ui/button";
import { session, submit } from "./lib/session";
export const clientLoader = () => session();
export default function Home() {
  const account = useLoaderData<typeof clientLoader>();
  const [error, setError] = useState(false);
  return (
    <>
      <p className="eyebrow">iOA</p>
      <h1>{account ? "已登录" : "欢迎使用 iOA"}</h1>
      <p className="lead">
        {account ? account.user.email : "使用你的 iOA 账号登录，管理与应用的连接。"}
      </p>
      {account ? (
        <>
          <Link to="/account" className="main-link mb-3">
            进入账号中心
          </Link>
          <Button
            variant="outline"
            onClick={() => submit("sign-out", {}).catch(() => setError(true))}
          >
            退出登录
          </Button>
        </>
      ) : (
        <Link className="main-link" to="/login">
          登录 iOA
        </Link>
      )}
      {error && <p role="alert">退出失败，请重试。</p>}
      <Link className="sub-link" to="/docs">
        开发者接入文档
      </Link>
      <nav aria-label="平台说明" className="public-links">
        <Link to="/info/privacy">隐私说明</Link>
        <Link to="/info/terms">服务说明</Link>
        <Link to="/docs#report">举报应用</Link>
      </nav>
      {!import.meta.env.VITE_IOA_PRODUCTION && (
        <a className="sub-link" href={import.meta.env.VITE_DEMO_ORIGIN || "http://127.0.0.1:28671"}>
          打开 Orbit 示例应用 <ArrowUpRight size={16} />
        </a>
      )}
    </>
  );
}
