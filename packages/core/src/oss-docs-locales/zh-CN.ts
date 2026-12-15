import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const ZH_CN_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "云托管平台",
    editionOssLabel: "自托管版（源码可用）",
    ossHeroBadge: "源码可用 · ELv2 + MIT SDK",
    ossHeroHeading: "在您自己的 Cloudflare 边缘网络上私有部署 OpenFiliate。",
    ossHeroBody:
      "面向单一品牌自托管场景的系统架构、Wrangler / cf 部署指南、首日安全加固、BYOK 直连打款、D1 时间旅行备份以及离线内网 MCP 文档。",
    ossAiPromptTitle: "一键生成自托管 DevOps AI 助手部署提示词",
    ossAiPromptSubtitle:
      "生成包含完整基础设施编排与安全加固检查项的提示词，让 Claude Code、Cursor 或 Antigravity 端到端为您创建并部署自托管 OpenFiliate Worker。",
    ossDeployTargetLabel: "自托管部署工作流",
    ossRepoLinkLabel: "GitHub 代码仓库与 MIT SDK",
  },
  categories: {
    "oss-overview": "开源概览与系统架构",
    "oss-deploy": "生产部署与安全加固",
    "oss-operations": "日常运维、打款与 AI",
    "oss-community": "本地开发、安全披露与迁移",
  },
  guides: {
    "oss-quickstart": {
      title: "5 分钟私有自托管快速上手（CLI 与 Cloudflare Workers）",
      shortTitle: "自托管快速上手",
      summary:
        "在 5 分钟内基于 Cloudflare Workers、D1、SQLite Durable Objects 与 Workflows 初始化、验证并部署您专属的单租户 OpenFiliate 实例。",
      callouts: [
        {
          title: "自托管模式零人为功能阉割",
          body: "OpenFiliate 自托管版直接运行在您自己的 Cloudflare 账户中，针对您自有品牌的产品与商城提供零转化笔数上限、零合作伙伴数量限制，且平台打款手续费为 0%。",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. 环境准备与 Doctor 自检工具",
          paragraphs: [
            "OpenFiliate 自托管版原生运行在 Cloudflare 开发者平台上，无需维护任何 Docker 容器、Postgres 服务器或 Redis 集群。在部署前，请确保本地已安装 **Node.js >= 22.18**、**pnpm >= 10**，并拥有已开通 Workers Paid 计划（基础费用 $5/月，用于启用 SQLite Durable Objects 与 Queues）的 Cloudflare 账户。",
            "运行 `create-openfiliate` 内置的环境自检命令，验证本地 Node.js 运行时以及 Cloudflare CLI（`cf` 或 `wrangler`）登录凭证：",
          ],
        },
        "provision-and-deploy": {
          heading: "2. 创建 D1 数据库、配置密钥并部署至边缘",
          paragraphs: [
            "OpenFiliate 会在首次启动时自动初始化 D1 中的全部关系型数据表（`autoInitSchema: true`），并通过 Worker 迁移标签自动配置基于 SQLite 的 `ProgramLedgerDO`、`CouponCoordinatorDO` 与 `LiveStreamDO` Durable Objects。",
          ],
          steps: [
            "创建 D1 数据库（`npx wrangler d1 create my-affiliates-db`）、R2 存储桶（`my-affiliates-assets`）与队列（`my-affiliates-events`），然后将生成的 `database_id` 填入 `wrangler.jsonc`（或使用 `cloudflare.config.ts` 配合 `cf deploy` 自动绑定资源）。",
            "设置高熵的生产环境 `SIGNING_SECRET`（至少 32 个字符）。使用 `cf`：将 `SIGNING_SECRET=...` 写入 `apps/self-host/.env.production`（已被 Git 忽略），并用 `npx cf deploy --secrets-file .env.production` 部署，这样密钥不会留在 shell 历史中。使用 Wrangler：`npx wrangler secret put SIGNING_SECRET`（会提示输入值）。",
            "可选：部署前将 `OF_PUBLIC_ORIGIN` 设为你的公开地址（例如 `OF_PUBLIC_ORIGIN=https://partners.example.com`）。关于待审申请和暂扣待审销售的每日提醒邮件会用它生成按钮；未设置时邮件不含链接。",
            "在仓库根目录运行 `pnpm run deploy` 部署（单独的 `pnpm deploy` 是 pnpm 的内置命令，不是这个脚本），或运行 `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`。",
            "获取安装令牌。在创建第一个所有者之前，在公网主机名上注册需要一个只有你知道的令牌。可以自行设置 `SETUP_TOKEN`（写入 `.env.production`，或 `npx wrangler secret put SETUP_TOKEN`），或从签名密钥推导：`SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`。在 `localhost` 上不会要求令牌。",
            "在浏览器访问 `https://your-worker.workers.dev/auth/signup` 注册初始 `owner` 管理员账号，创建首个推广计划（`prg_...`），并签发 `of_pk_live_...` 与 `of_sk_live_...` 密钥。",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "开源自托管版与云平台功能对比矩阵及开源协议（ELv2 + MIT）",
      shortTitle: "版本对比与开源协议",
      summary:
        "全面透明对比 OpenFiliate 自托管版与 OpenFiliate Cloud 的内置能力差异，并详解服务端 ELv2 许可协议与客户端 SDK 的 MIT 授权机制。",
      callouts: [
        {
          title: "如何选择私有自托管与 OpenFiliate Cloud",
          body: "当严格的数据驻留合规要求每一行 D1 数据与 Durable Object 账本都必须保存在您自己的 Cloudflare 账户内时，请选择自托管版；如果您希望获得Stripe 和 Shopify 应用、合并单张发票全球统付、Cloudflare for SaaS 自动化自定义域名以及零日常运维体验，请选择 OpenFiliate Cloud。",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "核心能力逐项对比矩阵",
          paragraphs: [
            "OpenFiliate 在自托管版中绝不阉割核心归因引擎、反欺诈风控或复式记账财务账本。两个版本的差异仅源于“单租户自主运维”与“多租户托管网络基础设施”的形态区别：",
          ],
          table: {
            headers: ["功能模块", "开源自托管版（`openfiliate`）", "OpenFiliate 云平台（`openfiliate.com`）"],
            rows: [
              ["第一方网页追踪（`of.js` < 4 KB）与 Safari ITP 中间件", "✅ 完整内置（点击量无上限）", "✅ 完整内置（超额点击费 $0）"],
              ["网页与移动端达人优惠码（`StoreKit 2`、`Play Billing`、`RevenueCat`）", "✅ 完整内置（支持扣除 15%/30% 商店抽成净额核算）", "✅ 完整内置"],
              ["串行化复式记账账本（`ProgramLedgerDO`）与原子级优惠码配额控制", "✅ 完整内置", "✅ 完整内置（租户级隔离单元）"],
              ["13 款官方 SDK + 追踪脚本（TS、React Native、Python、Go、PHP、Ruby、Java、C#、Rust、Swift、Kotlin、Flutter）", "✅ MIT 协议开源（统一支持 `baseUrl` 覆盖）", "✅ MIT 协议开源"],
              ["远程 MCP v2.2（`/v1/mcp`）、OpenAPI 3.1 与 `llms.txt`", "✅ 在您自有域名下完整内置", "✅ 完整内置 + 托管式 OAuth 2.1 动态客户端注册（DCR）"],
              ["W-9 / W-8BEN / DAC7 AES-256-GCM 加密税务金库与 1099-NEC 导出", "✅ 完整内置", "✅ 完整内置 + 跨品牌税务资料复用"],
              ["合作伙伴佣金打款", "BYOK 自有密钥直连 API（Stripe/Wise/PayPal/USDC）+ 批量打款 CSV", "BYOK 直连（$0 手续费）+ 单张发票合并统付（Consolidated Payouts）"],
              ["计费系统与 RevOps 生态集成", "签名 Webhook（`whsec_...`）与 API 密钥", "另有 Stripe 应用、Shopify 应用和 WordPress 插件，从 Cloud 控制台连接（应用商店上架审核中）"],
              ["自定义域名与白标 SSL 证书", "在您自己的 Cloudflare 站点 / Worker 路由上配置", "基于 Cloudflare for SaaS 自动签发 CNAME + 自定义 SPF/DKIM 发信域名"],
              ["达人通行证（Creator Passport）与公开招募广场", "每次部署对应单一品牌 `/portal` 门户", "跨品牌达人通行证（`/passport`）与经核验 EPC 品牌招募广场"],
              ["数据备份、版本升级与 SLA 保障", "通过 Wrangler D1 Time-Travel 自主运维管理", "全托管零停机升级；99.99% 可用性仅在 Enterprise 合同中保证"],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "ELv2 服务端许可证与 MIT SDK 许可证",
          paragraphs: [
            "OpenFiliate 服务端核心引擎（`packages/*`、`apps/self-host` 以及 `sdks/` 以外的所有代码）采用未经修改的标准 **Elastic License 2.0 (ELv2)** 许可证发布：",
          ],
          bullets: [
            "**允许的场景（免版税）**：自由使用、复制、修改、分发和自托管 OpenFiliate。",
            "**禁止的场景**：将 OpenFiliate 作为托管或代管服务提供给他人，使其能够使用相当一部分功能；规避其许可证密钥功能；删除其许可或版权声明。",
            "**`sdks/*` 采用 MIT 许可证**：`sdks/` 下的全部内容，即 13 款 SDK 与追踪脚本（`@openfiliate/tracking-script`、`@openfiliate/sdk-web`、`@openfiliate/sdk-server`、`@openfiliate/sdk-mobile` 以及 Python、Go、PHP、Ruby、Java、.NET、Rust、Swift、Kotlin、Flutter），均采用 **MIT** 许可证（`sdks/LICENSE`），您可以将其打包并分发到任何应用中，包括闭源商业应用。",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "自托管系统架构：Workers、D1、SQLite Durable Objects 与 Workflows",
      shortTitle: "系统架构解析",
      summary:
        "深入了解 OpenFiliate 如何借助 Cloudflare Workers、D1 关系型存储、单线程 SQLite Durable Objects 与持久化 Workflows 彻底消除并发竞态与容器运维负担。",
      sections: {
        "package-layering": {
          heading: "整洁六边形架构模块分层（`openfiliate/`）",
          paragraphs: [
            "`openfiliate` 代码仓库采用严格的依赖倒置 TypeScript Monorepo 结构，确保纯粹的财务核算与归因算法绝不依赖任何 HTTP 框架或数据库全局对象：",
          ],
          table: {
            headers: ["工作区子包（Workspace Package）", "核心职责"],
            rows: [
              ["`@openfiliate/core`", "零 IO 领域核心：银行家舍入法、微单位汇率换算、10 规则归因矩阵、反欺诈启发式算法、OKLCH 对比度令牌、AES-256-GCM / HMAC 加密算法、10 语言国际化词典与 OpenAPI 3.1 规范。"],
              ["`@openfiliate/db`", "幂等的 D1 SQLite 数据库结构迁移（`applyDataPlaneSchema`）与强类型数据行模型。"],
              ["`@openfiliate/durable-objects`", "`ProgramLedgerDO`（串行化复式记账账本 + 事务型发件箱）、`CouponCoordinatorDO`（原子级 `max_redemptions` 兑换上限门控）以及 `LiveStreamDO`（WebSocket 实时事件推送）。"],
              ["`@openfiliate/integrations`", "针对 Stripe、Shopify、Apple V2 JWS（`x5c`）、Google Play RTDN、RevenueCat、Adapty、Paddle、Polar、Lemon Squeezy 与 WooCommerce 的密码学 Webhook 验签器与事件标准化器。"],
              ["`@openfiliate/auth`", "PBKDF2-SHA256 / Better Auth 会话管理、细粒度 `of_pk_` / `of_sk_` API 密钥以及 6 角色 RBAC 权限控制（`owner`、`admin`、`partner_manager`、`finance`、`developer`、`viewer`）。"],
              ["`@openfiliate/api-engine`", "Hono HTTP 路由引擎、BYOK 批量打款执行器（`executeMerchantByokBatch`）以及 Streamable HTTP 远程 MCP v2.2 服务端。"],
              ["`@openfiliate/ui` 与 `@openfiliate/web-app`", "共享的 React 19 + TanStack Router 商家控制台（`/app`）、合作伙伴门户（`/portal`）与文档中心（`/docs`），并提供无静态资源时的 SSR 降级渲染。"],
              ["`apps/self-host`", "单租户 Cloudflare Worker 入口应用，统一绑定 D1、R2、KV、Queues、3 个 Durable Objects 与 4 个 Cloudflare Workflows。"],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "为什么 SQLite Durable Objects 能保证零负余额并发竞态",
          paragraphs: [
            "传统基于 Postgres/MySQL 构建的自托管联盟营销系统，在面对高并发计费 Webhook、退款冲正与提现请求同时到达时，极易发生经典的 `SELECT SUM(...) -> INSERT payout` 并发超付竞态漏洞。",
            "在 OpenFiliate 中，某个推广计划下的每一笔财务变更都会路由至以 `programId` 为键的单线程 **`ProgramLedgerDO`** 实例。在 Durable Object 内嵌的 SQLite 存储中，系统以原子事务强制校验 `SUM(debits) === SUM(credits)` 借贷平衡与子账本非负水位线护栏（`pending`、`payable`、`locked`），随后写入事务发件箱（Outbox）并幂等刷入 D1（`DB`），兼顾绝对账务安全与毫秒级多合伙人 SQL 报表查询。",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Cloudflare 生产环境部署指南（`cf` CLI 与 `wrangler.jsonc`）",
      shortTitle: "Cloudflare 生产部署",
      summary:
        "使用 `cloudflare.config.ts`（`cf deploy`）或 `wrangler.jsonc`（`wrangler deploy`）完成包含 D1、R2、Queues、Workflows 及第一方自定义域名的生产级部署。",
      sections: {
        "bindings-reference": {
          heading: "必选与可选 Cloudflare 资源绑定参考",
          paragraphs: [
            "OpenFiliate 的 `SelfHostEnv`（`apps/self-host/src/index.ts`）采用渐进式增强设计：仅需绑定 `DB`、`COUPON_DO`、`LEDGER_DO`、`LIVE_DO` 与 `SIGNING_SECRET` 即可完整运行核心归因、门户、控制台与复式账本；在此基础上启用 Queues、Workflows、KV 与 R2 即可解锁后台自动化任务与推广素材托管：",
          ],
          table: {
            headers: ["绑定名称（Binding）", "资源类型", "是否必选", "用途说明"],
            rows: [
              ["`DB`", "D1 数据库", "必选", "核心关系型存储，保存推广计划、合作伙伴、点击记录、转化明细、税务档案及账本投影视图。"],
              ["`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`", "SQLite Durable Objects", "必选", "串行化复式记账核算、原子级优惠码额度门控以及实时 SSE/WebSocket 事件广播。"],
              ["`ASSETS`", "Workers 静态资源", "推荐配置", "托管编译后的 React 19 单页应用（`/app`、`/portal`、`/docs`）；未绑定时自动优雅降级至 SSR HTML。"],
              ["`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`", "Cloudflare Workflows", "推荐配置", "持久化多步骤工作流，负责冻结期满解冻结算、打款批次导出、合作伙伴入驻通知及 Webhook 指数退避重试。"],
              ["`EVENTS_QUEUE`", "Cloudflare Queue", "可选", "异步点击与 Webhook 削峰写入缓冲队列，内置死信队列（`*-dlq`）兜底保护。"],
              ["`ASSETS_R2` 与 `CACHE_KV`", "R2 存储桶与 KV", "可选", "媒体素材包（Media Kit）图片托管，以及低延迟短链与配置边缘缓存。"],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "执行部署并绑定第一方自定义域名",
          paragraphs: [
            "为最大化 Safari ITP / Firefox ETP 下的归因 Cookie 存活周期并避免广告拦截器干扰，强烈建议将自托管 Worker 绑定至您主域名下的第一方子域名（例如 `affiliates.yourdomain.com` 或 `partners.yourdomain.com`）：",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "环境变量、机密管理与首日（Day-1）安全加固指南",
      shortTitle: "密钥管理与安全加固",
      summary:
        "在将自托管实例暴露至公网流量之前，全面掌握 SelfHostEnv 环境变量配置规范与强制性生产环境安全加固清单。",
      callouts: [
        {
          title: "严禁使用默认占位 SIGNING_SECRET 部署生产环境",
          body: "SIGNING_SECRET 用于签发商家/合作伙伴会话 JWT、客户端转化令牌，并派生 AES-256-GCM 加密密钥以保护 W-9/W-8BEN 纳税人识别号及 BYOK 打款凭证。OpenFiliate 生产运行时会在公网域名下主动拦截弱密钥或默认占位密钥。",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "完整的 `SelfHostEnv` 机密与环境变量参考表",
          paragraphs: [
            "不要把密钥写进配置文件：使用 `cf` 时，将它们写入被 Git 忽略的 `.env.production`，并通过 `cf deploy --secrets-file .env.production` 传入；使用 Wrangler 时，用 `wrangler secret put`。切勿把密钥提交到 `cloudflare.config.ts` 或 `wrangler.jsonc` 的 `vars` 中：",
          ],
          table: {
            headers: ["变量 / 机密名称", "是否必选", "用途与说明"],
            rows: [
              ["`SIGNING_SECRET`", "必选（Secret）", "32 字节以上的高熵随机密钥（`openssl rand -hex 32`），用于 HMAC 会话令牌签名与 AES-256-GCM 机密金库加密。"],
              ["`SETUP_TOKEN`", "可选（Secret）", "在公网主机名上创建第一个 `owner` 时所需的一次性令牌。未设置时由 `SIGNING_SECRET` 推导（见快速开始）。所有者创建后不再生效。"],
              ["`OF_PUBLIC_ORIGIN`", "可选（Text）", "你的公开地址，例如 `https://partners.yourdomain.com`。每日提醒邮件（待审申请、暂扣的销售）用它生成按钮。运行 `cf deploy` 时在环境中设置。"],
              ["`BRAND_NAME`", "可选（Text）", "默认工作区与合作伙伴门户显示名称（默认值为 `\"OpenFiliate Self-Hosted\"`）。"],
              ["`RESEND_API_KEY`", "可选（Secret）", "Resend（或兼容 Resend HTTP API 服务）的 Bearer 密钥，用于发送合作伙伴审核通过、新佣金入账及打款回执邮件。"],
              ["`EMAIL_FROM`", "可选（Text）", "已完成域名验证的发件人地址，例如 `\"Acme Partners <partners@yourdomain.com>\"`。"],
              ["`EMAIL_API_BASE`", "可选（Text）", "自定义兼容 Resend 协议的邮件 API 地址（默认为 `https://api.resend.com`）。"],
              ["`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`", "可选（Text）", "仅在本地或沙盒联调 Mock 服务器时用于覆盖上游打款渠道 API 域名。"],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "生产上线强制性 6 项安全加固清单",
          paragraphs: [
            "在正式邀请外部联盟伙伴入驻前，请逐一核验以下 6 项安全控制措施：",
          ],
          steps: [
            "将 `SIGNING_SECRET` 轮换为至少 256 位密码学随机熵（`of_sec_` 加 64 位十六进制字符），并在团队密码管理器中离线备份（后续一旦变更该密钥，现有登录会话将立即失效且需重新保存加密的 BYOK 打款密钥）。",
            "仅通过 Cloudflare TLS 1.2+ 强制使用 HTTPS 对外提供服务，确保 `Secure; HttpOnly; SameSite=Lax` 会话 Cookie 属性与 HSTS 策略严格生效。",
            "在 Cloudflare WAF 中针对 `/api/auth/*`、`/portal/api/auth/*` 与 `/v1/sdk/coupons/redeem` 配置速率限制规则（例如单 IP 每分钟 60 次请求），与应用层内置限流形成双重防护。",
            "遵循最小权限原则签发 `of_sk_live_...` API 密钥，按 RBAC 权限范围精准授权（收银台后端仅授予 `conversions:write`；只读 BI 或 MCP 客户端仅授予 `programs:read` + `conversions:read`）—— 严禁在业务服务器中使用通配符 `*` 密钥。",
            "为 Google Play RTDN 接口配置 `oidc:<service-account-email>` 身份校验，并在每个 Stripe、Shopify、Paddle 与 Polar Webhook 路由上配置并验证独立的 `whsec_...` 签名密钥。",
            "保持 `apps/self-host/src/index.ts` 中的入口请求头清洗逻辑完好无损 —— 它会自动剥离外部不可信请求伪造的 `X-OpenFiliate-Edge-Verified` 与 `X-OpenFiliate-Restricted-Program` 内部信任头。",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "将全部 14 款官方 SDK、Stripe 与移动端内购 Webhook 指向自托管实例",
      shortTitle: "SDK 与 Webhook 对接",
      summary:
        "所有 OpenFiliate SDK 与计费 Webhook 解析器均采用 100% 宿主无关设计 —— 只需覆盖单个 baseUrl 或 data-endpoint 属性，即可将全部业务流量路由至您的自托管 Worker。",
      sections: {
        "sdk-baseurl-override": {
          heading: "Web、后端与移动端 SDK 统一的 `baseUrl` 配置方式",
          paragraphs: [
            "您的业务集成代码在 OpenFiliate 自托管版与 OpenFiliate Cloud 之间完全通用 —— 唯一需要调整的只有接口源站地址（`{{API_ORIGIN}}`）：",
          ],
        },
        "inbound-webhook-routes": {
          heading: "自托管入站计费与应用商店 Webhook 接收端点",
          paragraphs: [
            "请在对应的支付服务商或应用商店开发者后台注册您的自托管 Webhook URL，并在 `/app` 控制台的「推广计划设置」中保存匹配的签名验证密钥：",
          ],
          table: {
            headers: ["计费 / 商店服务商", "自托管 Webhook 接收 URL", "签名校验机制"],
            rows: [
              ["Stripe Billing", "`{{API_ORIGIN}}/v1/ingest/stripe/:token`", "`Stripe-Signature`（基于原始字节的 `t=...,v1=...` HMAC-SHA256 验签）"],
              ["Shopify", "`{{API_ORIGIN}}/v1/ingest/shopify/:token`", "`X-Shopify-Hmac-Sha256`（Base64 HMAC-SHA256；自动剔除 `gift_card: true` 礼品卡商品）"],
              ["Paddle Billing v2", "`{{API_ORIGIN}}/v1/ingest/paddle/:token`", "`Paddle-Signature`（`ts=...;h1=...` HMAC-SHA256 验签）"],
              ["Polar.sh / Lemon Squeezy", "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`", "Standard Webhooks 规范 / `X-Signature` HMAC-SHA256 验签"],
              ["Apple App Store V2", "`{{API_ORIGIN}}/v1/ingest/apple/:token`", "Apple Root G3 X.509 `x5c` 证书链校验 + ES256 JWS（`signedPayload`）"],
              ["Google Play RTDN", "`{{API_ORIGIN}}/v1/ingest/google_play/:token`", "Google Cloud Pub/Sub RS256 OIDC JWT 验签（`oidc:<service-account>`）"],
              ["RevenueCat / Adapty", "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`", "恒定时间 `Authorization: Bearer <secret>` 比对 + `SANDBOX` 沙盒流量隔离"],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "复式记账账本运维、BYOK 直连打款与税务合规金库",
      shortTitle: "账本、BYOK 打款与税务",
      summary:
        "管理佣金冻结期自动解冻定时任务、通过 Stripe Connect / Wise / PayPal / USDC 执行零手续费 BYOK 直连打款、导出批量付款 CSV，并核验 W-9 / W-8BEN / DAC7 税表。",
      sections: {
        "maturation-and-workflows": {
          heading: "每小时佣金解冻 Cron 与持久化工作流（Workflows）",
          paragraphs: [
            "自托管 Worker 内置的每小时定时触发器（`0 * * * *`）会自动扫描已满退款冻结期（`holdDays`，默认 30 天）的待结算佣金，重新核查反欺诈状态，在 `ProgramLedgerDO` 内原子执行 `pending -> payable` 资金状态流转，并自动评估合作伙伴 VIP 等级晋升。",
            "您也可以随时通过携带鉴权密钥的 REST API 按需手动触发工作流：",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "BYOK API 自动直连打款 vs. 批量付款 CSV 结算",
          paragraphs: [
            "自托管部署支持两种平台零抽成（0% 平台费）的佣金发放工作流：",
          ],
          bullets: [
            "**自动化 BYOK 直连 API（`executeMerchantByokBatch`）**：将您自有的 Stripe 受限密钥（`rk_live_...`；Connect 账户、账户链接和转账为写入，余额为读取）、Wise API 令牌与 RSA Webhook 公钥、PayPal Payouts OAuth 凭证、Circle USDC 密钥或自定义签名财务系统 Webhook 存入 AES-256-GCM 加密金库。每笔转账均附带确定性幂等键 `Idempotency-Key`，确保网络超时重试绝不会造成重复打款。",
            "**批量付款 CSV 导出与手工核销**：在「控制台 -> 佣金打款」中一键生成 Wise 批量模板、PayPal MassPay 模板或通用财务记账 CSV 文件，上传至企业网银或支付后台完成付款后标记批次已结清，使 `ProgramLedgerDO` 中的资金从 `locked -> paid` 正式核销。",
            "**税务门控与 24% 备用预扣税（Backup Withholding）**：可强制要求合作伙伴在提现前通过 W-9 / W-8BEN / 欧盟 DAC7 税务档案审核，按规自动将 24% 美国国税局（IRS）备用预扣税划入独立预扣科目，并在年末一键导出 1099-NEC（适配 2026+ OBBBA 法案 $2,000 申报门槛）与欧盟 DAC7 报表。",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "自托管远程 MCP 服务（`/v1/mcp`）、OpenAPI 3.1 与离线内网 AI 文档",
      shortTitle: "自托管 MCP 与 AI 能力",
      summary:
        "每一个自托管 OpenFiliate Worker 实例均在您自己的域名下原生内置完整的 MCP v2.2 服务端（`2025-11-25`）、OpenAPI 3.1 规范及多语言 `llms.txt` / `.md` 文档接口。",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "将 Claude Code、Cursor 与 Antigravity 连接至您的自托管 Worker",
          paragraphs: [
            "不同于将 AI / MCP 网关锁进高价企业版云套餐的传统 SaaS 工具，`@openfiliate/api-engine` 直接在您的自托管 Worker 内部集成了包含全部 24 个工具的 Streamable HTTP MCP v2.2 服务器（`POST /v1/mcp` 与 `/mcp`）、`skill://` Skills-over-MCP 技能资源以及 SEP-1865 Program Pulse 可视化分析界面。",
            "只需在 `/app` 控制台签发一枚最小权限范围的 `of_sk_live_...` API 密钥（例如授予 `programs:read`、`affiliates:read`、`conversions:read`、`ledger:read`），然后将您的 MCP 客户端指向 `{{API_ORIGIN}}/v1/mcp` 即可：",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Day-2 日常运维：D1 时间旅行备份、账本审计与零停机安全升级",
      shortTitle: "数据备份与平滑升级",
      summary:
        "利用 Cloudflare D1 Time Travel 实现分钟级时间点恢复，结合带密码学校验和的 JSON 快照导出、账本不变量审计与零停机 Worker 升级流程。",
      sections: {
        "backups-and-pitr": {
          heading: "自动化 D1 时间旅行（Time Travel）与可移植校验快照",
          paragraphs: [
            "生产级财务归因数据需要两层互补的备份保障：基础设施层的 SQLite 任意时间点恢复（PITR），以及应用层带哈希校验的可移植业务快照：",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "零停机版本升级标准核查清单",
          paragraphs: [
            "`@openfiliate/db` 中的数据库迁移脚本严格遵循只增不减与幂等原则（采用 `CREATE TABLE IF NOT EXISTS` 与列存在性检查），且 Durable Object 类在 Worker 代码重新部署时会完整保留其内嵌 SQLite 状态：",
          ],
          steps: [
            "在升级主版本或次版本前，先执行可移植快照导出（`create-openfiliate export`）与完整 SQL 备份（`wrangler d1 export`）。",
            "拉取最新正式发布标签（`git fetch --tags && git checkout vX.Y.Z`），随后在本地运行 `pnpm install && pnpm typecheck && pnpm test` 验证构建通过。",
            "切勿删除或重命名 `wrangler.jsonc` 中已有的 `migrations[].new_sqlite_classes` 条目 —— 仅在版本发布说明明确引入全新 Durable Object 类时追加新的迁移 `tag`。",
            "执行 `npx cf deploy --mode production` 或 `npx wrangler deploy` 发布更新，随后调用 MCP 的 `audit_program_ledger` 工具（或请求 `GET /v1/programs/:id/ledger/audit`）确认所有推广计划均返回 `balanced: true`。",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "本地离线开发、500 生命周期账本模糊测试与自定义连接器扩展",
      shortTitle: "本地开发与二次扩展",
      summary:
        "借助 Node.js 原生 SQLite 与 Vitest 完全离线运行整个 OpenFiliate Monorepo，编写自定义计费 Webhook 解析器，并定制 OKLCH 品牌主题与 10 语言词典。",
      sections: {
        "running-tests-and-dev": {
          heading: "运行全量工作区与基于属性的账本模糊测试（Fuzz Testing）",
          paragraphs: [
            "OpenFiliate 的自动化测试套件无需任何外部网络依赖即可在 2 秒内跑完：它使用 Node 原生内置的 `node:sqlite`（`DatabaseSync(\":memory:\")`）在内存中模拟 D1，并直接驱动真实的 `ProgramLedgerDO` 与 `CouponCoordinatorDO` 核心逻辑：",
          ],
        },
        "extending-openfiliate": {
          heading: "编写自定义计费解析器与热更新多语言文案覆盖",
          paragraphs: [
            "由于 `@openfiliate/integrations` 将所有第三方支付渠道统一标准化为单一判别联合类型（`NormalizedBillingEvent`：`payment_succeeded` | `refund_or_dispute` | `ignored`），接入公司自研计费系统通常只需约 30 行纯 TypeScript 代码，完全无需触碰底层账本或佣金计算逻辑。对于前端界面文案定制，可直接前往「控制台 -> 计划设置 -> 多语言本地化」（`i18n_overrides_json`）上传按语种定制的 JSON 覆盖字典，无需重新编译前端资源。",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "开源贡献指南、财务账本不变量与安全漏洞披露政策（`SECURITY.md`）",
      shortTitle: "贡献指南与安全披露",
      summary:
        "了解提交 Pull Request 的工程规范、不可妥协的财务与密码学核心不变量，以及负责任的安全漏洞私密披露流程。",
      callouts: [
        {
          title: "负责任的安全漏洞披露准则",
          body: "请切勿在公开的 GitHub Issues 中提交涉及身份认证绕过、SSRF、Webhook 签名伪造或财务账本记账漏洞的报告。请将安全发现私密发送至 security@openfiliate.com（我们承诺在 24 小时内响应确认）。",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "贡献者必须坚守的 5 大财务与安全不变量",
          paragraphs: [
            "任何修改 `@openfiliate/core`、`@openfiliate/durable-objects`、`@openfiliate/integrations` 或 `@openfiliate/api-engine` 的 Pull Request，都必须通过 CI 严格校验并保持以下五大核心不变量：",
          ],
          bullets: [
            "**强制使用最小整数货币单位**：严禁对金额计算使用 IEEE-754 浮点数运算；必须统一使用 `roundHalfToEven` 银行家舍入法与 `fxRateMicros` 整数微单位汇率缩放。",
            "**借贷必相等的复式记账分录**：每一笔 `ProgramLedgerDO` 账务事务都必须严格满足 `SUM(debits) === SUM(credits)`，且绝不允许将 `pending`、`payable` 或 `locked` 子账户余额扣减至负数。",
            "**基于原始字节的恒定时间 Webhook 验签**：必须在解析 JSON 之前，直接基于 `request.arrayBuffer()` 原始字节流并使用恒定时间摘要比较函数验证 HMAC / RSA / ECDSA 签名。",
            "**符合 RFC 6890 的出站 SSRF 防护**：所有出站 Webhook 投递请求必须通过 `isSafePublicHttpUrl` 校验目标 URL（拦截本地回环、RFC 1918 私网段、链路本地元数据地址 `169.254.169.254`、IPv4 映射 IPv6、NAT64 `64:ff9b::/96` 及 Teredo 隧道地址）。",
            "**10 语种文案键完整对齐**：任何新增至 `en.json` 的界面词条，都必须同步补齐全部 10 个语种词典（`zh-CN`、`zh-TW`、`ja`、`ko`、`es`、`fr`、`de`、`pt-BR`、`ar`）。",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "开源自托管版与 OpenFiliate Cloud 之间的无损双向迁移",
      shortTitle: "开源 ↔ 云端无损迁移",
      summary:
        "利用经过 SHA-256 完整性校验的数据快照包，在数分钟内从开源自托管平滑迁入 OpenFiliate Cloud（或从云端导出），全程零推广链接失效、零达人余额丢失。",
      sections: {
        "export-and-import-cloud": {
          heading: "通过 `create-openfiliate` 两步命令完成经校验迁移",
          paragraphs: [
            "如果您的团队最初使用开源自托管版起步，后续随着业务增长希望启用单张发票合并全球统付、Stripe 和 Shopify 应用或公开达人招募广场，您可以零损耗地完成数据迁移，无需更改任何一位达人的推广标识 `referral_handle` 或专属优惠码 `code`：",
          ],
          bullets: [
            "**导入阶段严格守护安全边界**：OpenFiliate Cloud 会校验快照包的 SHA-256 `checksum`，以幂等方式导入推广计划、合作伙伴档案、推广短链标识、优惠码以及账本期初余额，并主动剥离原始 `password_hash` 字段，杜绝导入记录劫持全局达人通行证（Creator Passport）的任何风险。",
            "**推广链接零停机无缝切换**：在沙盒与正式模式下核验导入后的云端工作区无误后，只需修改自定义追踪/短链域名的 DNS CNAME 记录（将 `affiliates.yourdomain.com` 指向 `cname.openfiliate.com`）即可平滑完成流量切流。",
          ],
        },
      },
    },
  },
};
