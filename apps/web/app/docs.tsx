import { ArrowLeft, Blocks, BookOpen, UserRound } from "lucide-react";
import { Link } from "react-router";
import { catalog } from "../../../packages/auth/catalog";
import "./workspace.css";
export default function Docs() {
  return (
    <main className="workspace">
      <div className="wrap guide">
        <Link to="/" className="eyebrow inline-flex items-center gap-2">
          <ArrowLeft />
          iOA / 开发者文档
        </Link>
        <h1>用 iOA 登录并读取账号摘要</h1>
        <nav aria-label="开发者文档目录" className="doc-nav">
          <a href="#catalog">权限目录</a>
          <a href="#errors">错误码</a>
          <a href="#report">举报应用</a>
          <Link to="/info/changelog">版本记录</Link>
        </nav>
        <section className="sheet">
          <h2>1 · 注册应用</h2>
          <p>
            验证邮箱后，在开发者中心申请开发者身份。申请通过后创建应用，填写回调和用途，再提交版本审核。领取机密应用密钥需要账号已开启两步验证。每个环境都有独立的
            Client ID。测试环境仅限负责人和测试成员。
          </p>
          <p>
            应用图标随版本审核。可复制生效版本或修订驳回版本，另存草稿后重新提交。通过后只替换同一环境的客户端，需更新
            Client ID 并重新授权。负责人归档应用将永久停用两个环境。
          </p>
          <Link className="sub-link" to="/developer">
            进入开发者中心 →
          </Link>
          <Link className="sub-link" to="/developer/debug">
            接入调试台 · 核对参数和请求 ID →
          </Link>
        </section>
        <section className="sheet">
          <h2>2 · 发起授权</h2>
          <Link className="sub-link" to="/developer/playground">
            打开 API 调试台 →
          </Link>
          <p>
            从本站发现文档读取授权、令牌和 JWKS 地址。使用授权码流程，每次生成独立的
            state、nonce、PKCE verifier。回调地址需要与审核版本逐字匹配。
          </p>
          <a className="sub-link" href="/api/auth/.well-known/openid-configuration">
            查看 OIDC 发现文档
          </a>
          <pre>{`response_type=code
client_id=<Client ID>
redirect_uri=<已审核回调>
scope=openid profile account:read offline_access
resource=<本站源地址>/open/v1
state=<随机值>
nonce=<随机值>
code_challenge_method=S256
code_challenge=<verifier 的 SHA-256 摘要，Base64URL 无填充>`}</pre>
        </section>
        <section className="sheet">
          <h2>3 · 换码与调用</h2>
          <p>
            先校验 state 和 iss。用户拒绝时结束流程。在 60 秒内向令牌端点提交表单，包含
            grant_type=authorization_code、client_id、redirect_uri、code、code_verifier 和相同的
            resource。机密客户端由服务端额外传 client_secret。
          </p>
          <p>
            验证 ID Token 的签名、签发者、受众、有效期和 nonce。读取账号摘要需要带 account:read
            的访问令牌。
          </p>
          <pre>{`GET /open/v1/me
Authorization: Bearer <access_token>

{"sub":"example","name":"小星","image":null}`}</pre>
          <a className="sub-link" href="/open/v1/openapi.json">
            查看 OpenAPI 3.1 契约 →
          </a>
          <p>
            SDK 的 read 方法根据接口名推断返回类型。以下示例在服务端运行，accessToken 来自换码结果。
          </p>
          <pre>{`import { createClient } from "@ioa/sdk";
const client = await createClient({ issuer, clientId });
const account = await client.read("me", accessToken);
console.log(account.name);`}</pre>
          <p>
            机密应用负责人可在开发者中心轮换密钥。Client ID
            保持不变，旧密钥立即失效，已签发的令牌按原规则到期。
          </p>
          <p>
            401 表示令牌无效、应用暂停或授权已撤销。403 表示缺少权限。使用 offline_access
            时，每次刷新都要替换旧刷新令牌。
          </p>
        </section>
        <section className="sheet">
          <h2>4 · 原生应用与设备</h2>
          <p>
            原生应用在系统浏览器中打开授权页，用 PKCE 和已关联的 HTTPS
            回调接收授权码。设备应用用表单向 /api/auth/device/code 提交 client_id、scope 和
            resource，将用户引导至设备授权页核对验证码。
          </p>
          <Link to="/device" className="sub-link">
            输入设备验证码 →
          </Link>
          <p>
            按 interval 轮询令牌端点，携带 device_code、client_id、resource 和以下授权类型。遇到
            authorization_pending 继续等待，收到 slow_down 增加 5 秒轮询间隔。拒绝或过期立即停止。
          </p>
          <pre>grant_type=urn:ietf:params:oauth:grant-type:device_code</pre>
        </section>
        <section className="sheet">
          <h2>5 · 资源与机器授权</h2>
          <p>
            用户授予 grant:read 后，可用 GET /open/v1/grant
            查看当前应用的授权范围。机器应用从服务端发送
            client_credentials、client_id、client_secret、scope 和
            resource，仅能访问自己的应用信息和统计。
          </p>
          <pre>{`app:read    GET  /open/v1/app
usage:read  GET  /open/v1/usage
撤销本次令牌 POST /open/v1/app/revoke`}</pre>
          <p>
            团队编辑者可保存草稿，由负责人提交审核。应用转交后需重新申请客户端。Webhook
            接收地址须在平台白名单内，按签名校验原始请求体并按事件 ID 去重。
          </p>
        </section>
        <section className="sheet" id="catalog">
          <h2>
            <BookOpen />
            资源与权限目录
          </h2>
          <p>
            资源地址为本站源地址加 <code>{catalog.resource}</code>
            。每个应用在测试和正式环境分别计数，每分钟默认可读取 {catalog.quotaDefaults.test} 次和{" "}
            {catalog.quotaDefaults.production} 次。负责人可在
            <Link to="/developer/usage" className="text-primary">
              用量与错误趋势
            </Link>
            查看实际配额，区分限流、客户端错误和服务错误。
          </p>
          {(["user", "machine"] as const).map((type) => (
            <div className="scope-grid" key={type}>
              <h3>
                {type === "user" ? (
                  <>
                    <UserRound />
                    用户授权
                  </>
                ) : (
                  <>
                    <Blocks />
                    机器授权
                  </>
                )}
              </h3>
              {catalog[type].map((item) => (
                <div className="scope-row" key={item.scope}>
                  <code>{item.scope}</code>
                  <div>
                    <strong>{item.title}</strong>
                    <small>{item.description}</small>
                  </div>
                </div>
              ))}
            </div>
          ))}
          <p>
            用户登录必须申请 openid。设备码客户端不能申请
            offline_access。申请额外权限须说明用途，并让用户重新确认。机器应用只能申请机器权限。
          </p>
          <a className="sub-link" href="/api/v1/catalog">
            下载权限目录 JSON
          </a>
        </section>
        <section className="sheet" id="errors">
          <h2>错误码与排查</h2>
          <p>
            收到错误时保存响应头 X-Request-Id 和状态码。在调试台按请求 ID
            排查。不要记录密钥、令牌、授权码或完整回调链接。
          </p>
          {[
            ["invalid_client", "检查 Client ID、环境和密钥。密钥轮换后立即更新服务端配置。"],
            ["invalid_grant", "授权码可能过期或已用。重新发起授权，核对回调地址和 PKCE verifier。"],
            ["access_denied", "用户拒绝或无权访问。停止本次流程，等待用户主动重试。"],
            ["invalid_token · 401", "检查资源、令牌类型、有效期及应用状态。已撤销的令牌无法恢复。"],
            ["insufficient_scope · 403", "核对已审批和用户实际同意的权限。"],
            [
              "rate_limited · 429",
              "按 Retry-After 等待，降低调用频率。读取配额用尽时仍可单独撤销机器令牌。",
            ],
            ["service_unavailable · 503", "稍后再试。提交结果不确定时，先查询当前状态。"],
          ].map(([code, hint]) => (
            <div className="entry" key={code}>
              <code>{code}</code>
              <p>{hint}</p>
            </div>
          ))}
        </section>
        <section className="sheet" id="report">
          <h2>举报应用</h2>
          <p>
            如果已授权的应用诱导授权、冒充其他机构、发送骚扰信息或超范围使用数据，在账号中心找到对应应用，选择举报类型。提交后可在“我的举报”查看进度。需要停止访问时，请同时撤销授权。
          </p>
          <Link to="/account" className="sub-link">
            管理授权和举报 →
          </Link>
        </section>
        <nav className="doc-nav" aria-label="平台说明">
          <Link to="/info/privacy">隐私说明</Link>
          <Link to="/info/terms">服务说明</Link>
          <Link to="/info/changelog">版本记录</Link>
        </nav>
      </div>
    </main>
  );
}
