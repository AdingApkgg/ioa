import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { registrationStatus } from "./lib/api";
import "./workspace.css";

const topics = {
  privacy: {
    title: "隐私说明",
    sections: [
      [
        "账号与设备",
        "iOA 保存账号标识、昵称、预设头像、邮箱、登录凭据的验证信息、已登记的设备和安全事件，用于登录、恢复和排查异常。站点使用会话 Cookie 保持登录状态。",
      ],
      [
        "安全验证与邮件",
        "注册、登录和找回密码时，Cloudflare Turnstile 可处理网络及浏览器环境信息，用于拦截自动请求。iOA 以设备及网络信息的摘要识别新登录。发送验证及安全邮件时，所选邮件服务商会处理收件地址、邮件正文及投递结果。服务商包括 Brevo、Resend、SMTP2GO、Mailtrap、Mailjet 和 AhaSend。",
      ],
      [
        "第三方能读取什么",
        "授权页展示应用、回调域名、用途和申请的权限。账号摘要接口只返回账号标识、昵称及头像。本次授权接口只返回当前应用、授权范围和确认时间。第三方已经取得的数据由其自行管理，请查看该应用的隐私政策。",
      ],
      [
        "管理你的数据",
        "在账号中心可退出其他设备、撤销授权和举报应用。举报只收集问题类别并关联本人和应用版本。应用方看不到举报人。安全设置支持修改密码、验证新旧邮箱后换绑、导出资料、查看登录活动和申请注销。",
      ],
      [
        "保存期限",
        "安全审计保留 90 天，邮件任务保留 30 天，已完成或失效的任务清空正文。申请注销后立即冻结账号，7 天内可联系管理员恢复。到期清理登录凭据并匿名化账号，保留必要的内部标识、举报和管理记录。",
      ],
    ],
  },
  terms: {
    title: "服务说明",
    sections: [
      [
        "账号使用",
        "妥善保存登录凭据和恢复码。不要出借账号或代他人确认设备码。发现可疑登录时，去安全设置检查登录活动，再退出异常会话并撤销相关授权。",
      ],
      [
        "应用接入",
        "填写真实的开发者资料、回调、用途和隐私政策，只申请业务所需权限。不得冒充其他机构、诱导授权或超出已说明的用途使用数据。不得把机密客户端密钥放进前端或公开仓库。",
      ],
      [
        "配额与处置",
        "测试和正式环境分别限流。应用遇到限流应按提示等待。平台可根据举报和审核结果暂停应用。恢复需由管理员复核，已撤销的授权不会自动恢复。",
      ],
      ["停止使用", "用户可随时撤销应用授权。开发者在注销账号前须处理名下应用的归属。"],
    ],
  },
  changelog: {
    title: "版本记录",
    sections: [
      [
        "P9 · 用量与错误趋势",
        "负责人可按当前生效客户端查看调用趋势、限流和服务错误，按时段筛选并导出汇总。应用转交后，新负责人无法查看原客户端的统计。",
      ],
      [
        "P8 · 应用发布与归档",
        "图标随应用版本审核。负责人可以复制生效版本、修订驳回版本，也可归档应用并撤销所有接入。",
      ],
      [
        "P7 · 账号管理",
        "可选择或清空预设头像，登录后修改密码、换绑邮箱。凭据变更后需重新登录和授权。",
      ],
      [
        "P6 · 应用治理",
        "新增权限目录、按应用和环境设置的资源读取配额，以及举报处理与反馈。机器令牌撤销使用独立限流。开放 API 路径和 SDK 版本保持不变。",
      ],
      [
        "P5 · SDK 0.2.0",
        "提供 OpenAPI 3.1 和 TypeScript 类型。负责人可轮换 Web 或机器应用密钥，后台分角色审核和运维。",
      ],
      ["P4 · 接入调试", "按客户端和请求 ID 排查问题，增加社区接入、冷恢复与回退演练。"],
      ["P3 · SDK 0.1.0", "增加原生应用、设备码、机器授权、团队协作、Webhook 和外部账号绑定。"],
      [
        "P0 至 P2 · 账号与授权",
        "提供登录、两步验证、通行密钥、授权码和 PKCE，支持开发者申请、分环境审核和授权撤销。",
      ],
    ],
  },
};
export default function Info() {
  const [settings, load] = useState<Awaited<ReturnType<typeof registrationStatus>>>();
  useEffect(() => {
    registrationStatus()
      .then(load)
      .catch(() => {});
  }, []);
  const { topic = "" } = useParams();
  const doc = Object.hasOwn(topics, topic) ? topics[topic as keyof typeof topics] : null;
  if (!doc) throw new Response(null, { status: 404 });
  return (
    <main className="workspace">
      <div className="wrap guide">
        <Link className="eyebrow inline-flex items-center gap-2" to="/">
          <ArrowLeft />
          iOA 账号服务
        </Link>
        <h1>{doc.title}</h1>
        {settings?.operator && (
          <p>
            运营方 {settings.operator}{" "}
            {settings.support && (
              <>
                {" "}
                · 支持{" "}
                <a
                  href={
                    settings.support.includes("@")
                      ? `mailto:${settings.support}`
                      : `https://${settings.support}/`
                  }
                >
                  {settings.support}
                </a>
              </>
            )}
          </p>
        )}
        <section className="sheet">
          {doc.sections.map(([title, text]) => (
            <article key={title} className="info-section">
              <h2>{title}</h2>
              <p>{text}</p>
            </article>
          ))}
        </section>
        <nav aria-label="相关页面" className="doc-nav">
          <Link to="/docs">接入文档</Link>
          <Link to="/docs#report">举报应用</Link>
          <Link to="/account">账号中心</Link>
        </nav>
      </div>
    </main>
  );
}
