# iOA

[AGPL-3.0-only](LICENSE) · [账号与运维](docs/受邀运行.md) · [服务状态](https://ioa.saop.cc/status) · [在线调试](https://ioa.saop.cc/developer/playground)

iOA 是面向第三方应用的 OAuth 与 OpenID Connect 开放平台。从 [P1 受邀联调](docs/P1-受邀接入.md)、[P2 账号安全与发布演练](docs/P2-运行与发布.md) 扩展到 [P3 多终端、团队与 SDK](docs/P3-扩展接入.md)、[P4 接入调试、AstroDX 联调与发布恢复](docs/P4-联调与交付.md)、[P5 凭据、后台分权与开放接口](docs/P5-开放平台.md)、[P6 资源配额、应用举报与公开说明](docs/P6-应用治理.md)、[P7 账号管理](docs/P7-账号管理.md)、[P8 应用发布与归档](docs/P8-应用发布与归档.md) 和 [P9 用量与错误趋势](docs/P9-用量与错误趋势.md)。通过注册、申请、审核、授权和撤销的完整流程，用独立的 Orbit 客户端读取账号摘要。产品设计、生产目录与 CI/CD 规划见[功能与架构规划](docs/iOA-功能与架构规划.md)。

[iOA 生产站点](https://ioa.saop.cc/)已在 Arch 上线。当前可查看[开发者文档](https://ioa.saop.cc/docs)和发现接口。当前仅开放受邀注册，普通访客不能自行创建账号。已部署的发信服务用于邮箱验证、密码找回和安全通知。

邮件 worker 支持六家 HTTP API，按收件邮箱组的实测投递质量、配置顺序和剩余额度选路。已关联的硬退信和投诉触发跨通道停发。也可使用单 SMTP 或四家 SMTP 预设。对端邮件服务器接收不保证进收件箱。免费额度、评分和隔离验收见[邮件通道](docs/邮件通道.md)，各家密钥及回调订阅见[邮件服务商配置](docs/邮件服务商.md)。

## 一条命令运行隔离验收

完整 [P10 受邀发布与恢复](docs/P10-受邀发布与恢复.md) 运行 `bun run p10`。先按[联调与交付](docs/P4-联调与交付.md)准备隔离社区构建、上版归档和清单摘要。`bun run test:p7` 在 P0 至 P2 的临时环境中测试头像、改密和双邮箱换绑，截图写入 `.p7/`。`bun run test:p9` 启动扩展栈，包含 P3 至 P6 回归、P8 应用发布与归档、P9 用量查询、错误趋势、导出与转交隔离。提供 `IOA_COMMUNITY_DIR` 时还会用轮换后的密钥联调社区，截图写入 `.p4/`、`.p5/`、`.p6/`、`.p8/` 和 `.p9/`。应用负责人在 `/developer/usage` 查看用量和限流，在 `/developer/debug` 核对参数和查看脱敏请求。

下面的命令可独立执行到 P3。

在独立 Linux 构建机准备 Bun 1.4.5、支持 `!override` 的 Docker Compose、Buildx、OpenSSL、GnuPG、jq、curl、rsync、GNU timeout、flock 和 Chromium。仓库不包含固定密码、测试令牌或私钥。

```bash
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
bun run p3
```

脚本从仓库根目录启动。使用 `bun.lock`，依次执行 Biome、RR8 类型生成、TypeScript、Vitest、Bun Test、Bun 打包、临时 Compose、数据库迁移和 Playwright。`bun run p3` 先跑 `bun run p2`，再以全新的数据库和本地 OIDC、Webhook 模拟服务执行 P3。仅验证新增流程时运行 `bun run test:p3`。`bun run p2` 包含 P0 和 P1 回归、账号安全与运维演练。`bun run p1` 只跑前两个阶段。仅验证底层协议时可单独执行 `bun run p0`。桌面和移动截图保存在 `.p0/`、`.p1/`、`.p2/`、`.p3/`。自动化结束时停止示例客户端和该次 Compose 栈。PG、Valkey 数据在内存文件系统，栈结束即失效，勿连接真实数据库或复用生产凭据。

- iOA 使用 `http://localhost:28670`。Orbit 使用 `http://127.0.0.1:28671`。不同主机名隔离 Cookie。P0 回调为 `/callback`，P1 测试和正式演练分别使用 `/test/callback`、`/production/callback`。回环客户端按原生公共客户端注册，使用 PKCE S256。仅支持本机访问。
- 如端口或网络冲突，在启动前指定空闲的 `IOA_PORT`、`DEMO_PORT`、`IOA_PEER_PORT`（P3 模拟站默认 28672）或 `IOA_P0_SUBNET`。默认测试子网为 `10.252.86.0/28`，应先核对当前主机路由，不能与共享网络重叠。
- `bun run test:unit` 使用 Vitest 检查纯策略和前端组件。服务端检查使用 `bun run test:server`。浏览器验收依赖临时环境和动态账号，由 `scripts/p0.sh` 按验收阶段统一编排。
- `tests/seed.ts` 只为新建的隔离库创建测试用户。两名管理员分别创建和修改同一个客户端，普通用户尝试相同操作必须失败。P1 额外验证受邀邮箱注册、版本审核、机密客户端一次性交付、跨用户隔离、测试成员换码限制和自有资源实时撤权。
- `examples/oidc-client/` 仅依赖发现文档、公开端点与 jose。运行期间客户端只在内存保存令牌，验证授权回调、ID Token、API 访问令牌、刷新和撤销。P1 用经人工审核流程签发的 Client ID 读取 `/open/v1/me`。用户可缩小权限或在账号中心主动撤销授权。
- API 重启时 PG 和 Valkey 保持运行。测试用同一浏览器会话和重启前的令牌进行校验。该测试不代替数据库备份、恢复和生产故障演练。

- `bun run build:sdk` 输出 `dist/sdk/ioa-sdk-0.2.0.tgz` 和 SHA-256 清单。P5 对照 `/open/v1/openapi.json` 与归档内的 OpenAPI 3.1 契约，校验生成类型，解开归档后按包名加载并运行[服务端用量示例](examples/sdk-usage.ts)和[客户端示例](packages/sdk/README.md)覆盖的协议流程。
- `bun run rehearse` 在已有依赖的独立目录构建生产镜像，启动一次性生产配置栈，使用本地 TLS SMTP 和 HTTPS 模拟服务检查 worker 与回调处理，所有邮件仅投到隔离收件服务。
- `bun run bench` 执行 30 分钟混合负载，`bun run ramp` 在新栈中逐级加压。二者均使用合成账号。执行前核对机器负载和网络范围，不连接生产服务。

## 开发和发布边界

`apps/web` 为 React Router v8 的 SPA，使用 shadcn/ui 的 Base UI 组件与 Tailwind。Caddy 提供静态资源并代理 Hono。Better Auth 的身份数据、客户端、会话和公钥材料由 PostgreSQL 持久化，Valkey 提供限流。容器中的应用进程为 Bun。

数据库结构变更时，在已有的隔离开发环境设置与测试脚本相同的必要变量，执行 `bun run db:generate`，复核并提交生成的 Drizzle 结构和 SQL。生产发布不自动生成迁移。

`.github/workflows/ci.yml` 提供受信任 main 分支的 P9 全量验收与生产配置演练入口，需要专用 `ioa-p0` Runner 标签和受保护分支。外部 PR、版本发布与生产审批策略详见规划。隔离镜像包含测试初始化程序，禁止发布到生产。
