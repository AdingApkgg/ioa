import {
  ArrowUpRight,
  Blocks,
  BookOpen,
  ClipboardCheck,
  Fingerprint,
  LogOut,
  UserRound,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link, NavLink, redirect } from "react-router";
import { labels, permissions } from "../../../packages/auth/staff";
import type { myReports, reportQueue } from "../../api/governance";
import type { Snapshot } from "../../api/management";
import { initialGet } from "./lib/initial";
import { submit } from "./lib/session";
import "./workspace.css";

type Section = "account" | "developer" | "admin" | "security";

// 各路由直接声明自己的数据源，不从地址栏拼接任意接口。
export async function loadWorkspace(section: Section) {
  const response = await initialGet(`/api/v1/workspace/${section}`);
  if (response.status === 401) throw redirect(section === "admin" ? "/login#admin" : "/login");
  if (response.status === 403) {
    const problem = await response.json().catch(() => null);
    if (section === "admin" && problem?.error === "mfa_required") throw redirect("/mfa#admin");
    if (section === "admin" && problem?.error === "mfa_setup_required")
      throw redirect("/security#mfa");
    if (section === "developer" && problem?.error === "staff_only") throw redirect("/admin");
    if (section !== "security") throw redirect("/security");
  }
  if (!response.ok) throw new Error("读取失败");
  const { data, extra, panel, mine = [], queue = [] } = await response.json();
  return {
    section,
    data: data as Snapshot,
    extra,
    panel,
    mine: mine as Awaited<ReturnType<typeof myReports>>,
    queue: queue as Awaited<ReturnType<typeof reportQueue>>,
  };
}

export function Workspace({
  section,
  data,
  children,
}: {
  section: Section;
  data: Snapshot;
  children: ReactNode;
}) {
  const admin = section === "admin";
  const can = permissions(data.role);
  return (
    <main className="workspace">
      <header>
        <div className="wrap row">
          <Link to="/" className="brand">
            <span className="symbol" aria-hidden="true" />
            iOA
          </Link>
          <nav>
            <NavLink to="/account">
              <UserRound />
              账号中心
            </NavLink>
            <NavLink to="/security">
              <Fingerprint />
              安全设置
            </NavLink>
            {(!data.role || data.role === "admin") && (
              <NavLink to="/developer">
                <Blocks />
                开发者
              </NavLink>
            )}
            {data.staff && (
              <NavLink to="/admin">
                <ClipboardCheck />
                管理后台
              </NavLink>
            )}
            <Link to="/docs">
              <BookOpen />
              接入文档
            </Link>
          </nav>
          <button type="button" className="row" onClick={() => submit("sign-out", {})}>
            <LogOut />
            退出登录
          </button>
        </div>
      </header>
      <div className="wrap">
        <div className="intro">
          <p className="eyebrow">iOA · 身份与访问</p>
          <h1>
            {section === "security"
              ? "安全设置"
              : admin
                ? can.review
                  ? "应用审核"
                  : can.service
                    ? "服务状态"
                    : "审计记录"
                : section === "developer"
                  ? "开发者中心"
                  : "账号中心"}
          </h1>
          <p>
            {admin
              ? `${data.role ? labels[data.role] : ""} · ${can.review ? "核对版本差异和权限用途。" : "查看授权范围内的服务与事件。"} 本次登录已验证。`
              : section === "developer"
                ? "测试和正式环境分别申请，每个版本独立审核。"
                : "管理你的登录设备和应用访问权限。"}
          </p>
        </div>
        {children}
        <Link to="/docs" className="sub-link">
          查看接入说明
          <ArrowUpRight />
        </Link>
      </div>
    </main>
  );
}
