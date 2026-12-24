import { useState } from "react";
import { Link, useLoaderData, useSearchParams } from "react-router";
import type { AppIcon } from "../../../packages/auth/app-icons";
import { AppMark } from "./components/app-icon";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { post } from "./lib/api";
import { session } from "./lib/session";

export const clientLoader = () => session();
type Device = {
  icon: AppIcon;
  name: string;
  publisher: string;
  environment: string;
  purpose: string;
  scopes: string[];
  privacy: string;
};
const labels: Record<string, string> = {
  openid: "确认身份",
  profile: "查看基本资料",
  "account:read": "读取账号摘要",
  "grant:read": "查看本次授权",
};
export default function DevicePage() {
  const current = useLoaderData<typeof clientLoader>();
  const [query] = useSearchParams();
  const [code, setCode] = useState(query.get("user_code")?.slice(0, 32) ?? "");
  const [detail, setDetail] = useState<Device>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState("");
  async function act(action: string) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await post(`device/${action}`, { code: code.trim() });
      if (action === "inspect") setDetail(data);
      else setDone(action === "approve" ? "授权成功，可返回设备继续。" : "已拒绝这次设备授权。");
    } catch (e) {
      setMessage((e as Error).message);
      setDetail(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="eyebrow">iOA · 设备连接</p>
      <h1>设备授权</h1>
      {done ? (
        <p role="status" className="lead">
          {done}
        </p>
      ) : !current ? (
        <>
          <p className="lead">请先登录，然后确认自己设备上显示的验证码。</p>
          <Link
            className="main-link"
            to="/login"
            onClick={() => sessionStorage.setItem("ioa.device", String(Date.now()))}
          >
            登录后继续
          </Link>
        </>
      ) : !detail ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act("inspect");
          }}
        >
          <p className="lead">只输入你正在操作的设备显示的验证码。请勿使用他人发来的验证码。</p>
          <label htmlFor="user-code">设备验证码</label>
          <Input
            id="user-code"
            name="code"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            autoComplete="off"
            required
            minLength={6}
            maxLength={32}
          />
          <Button type="submit" className="mt-6" disabled={busy}>
            核对设备
          </Button>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act("approve");
          }}
        >
          <p className="lead">
            {current.user.email} · {detail.environment === "test" ? "测试环境" : "正式环境"}
          </p>
          <h2 className="device-app brand-pair">
            <AppMark icon={detail.icon} />
            {detail.name} · {detail.publisher}
          </h2>
          <p>{detail.purpose}</p>
          <ul className="my-4 list-inside list-disc">
            {detail.scopes.map((scope) => (
              <li key={scope}>{labels[scope] ?? scope}</li>
            ))}
          </ul>
          <a className="sub-link" href={detail.privacy} target="_blank" rel="noreferrer">
            查看隐私政策
          </a>
          <label className="device-match">
            <input type="checkbox" required />
            <span>
              我已核对设备上的验证码 <strong data-device-code>{code}</strong>
            </span>
          </label>
          <div className="flex gap-3">
            <Button variant="outline" type="button" disabled={busy} onClick={() => act("deny")}>
              拒绝
            </Button>
            <Button type="submit" disabled={busy}>
              授权此设备
            </Button>
          </div>
        </form>
      )}
      {message && <p role="alert">{message}</p>}
      <Link to="/account" className="sub-link">
        返回账号中心
      </Link>
    </>
  );
}
