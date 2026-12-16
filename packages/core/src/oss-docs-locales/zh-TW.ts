import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const ZH_TW_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "雲端託管平台",
    editionOssLabel: "自行架設版（原始碼公開）",
    ossHeroBadge: "原始碼公開 · ELv2 + MIT SDK",
    ossHeroHeading: "在您專屬的 Cloudflare 邊緣網路上自架 OpenFiliate。",
    ossHeroBody:
      "專為單一品牌私有自架設計的系統架構、Wrangler / cf 部署流程、首日資安強化、BYOK 直連撥款、D1 時間旅行備份，以及離線內網 MCP 技術文件。",
    ossAiPromptTitle: "一鍵產生自架 DevOps AI 助手部署提示詞",
    ossAiPromptSubtitle:
      "產生完整的基礎設施建置與資安強化提示詞，讓 Claude Code、Cursor 或 Antigravity 端對端自動佈建並部署您的自架 OpenFiliate Worker。",
    ossDeployTargetLabel: "自架部署工作流程",
    ossRepoLinkLabel: "GitHub 原始碼儲存庫與 MIT SDK",
  },
  categories: {
    "oss-overview": "開源概覽與系統架構",
    "oss-deploy": "正式環境部署與資安強化",
    "oss-operations": "日常維運、撥款與 AI",
    "oss-community": "本機開發、資安通報與遷移",
  },
  guides: {
    "oss-quickstart": {
      title: "5 分鐘私有自架快速入門（CLI 與 Cloudflare Workers）",
      shortTitle: "自架快速入門",
      summary:
        "在 5 分鐘內透過 Cloudflare Workers、D1、SQLite Durable Objects 與 Workflows 完成專屬單租戶 OpenFiliate 執行個體的建置、驗證與部署。",
      callouts: [
        {
          title: "自架模式零人為功能閹割",
          body: "OpenFiliate 自架版直接運作於您自己的 Cloudflare 帳戶內，針對自有品牌產品與網路商店提供零轉換筆數上限、零合作夥伴人數限制，且平台撥款手續費為 0%。",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. 環境準備與 Doctor 環境自我檢測",
          paragraphs: [
            "OpenFiliate 自架版原生執行於 Cloudflare 開發者平台，無須維運任何 Docker 容器、Postgres 伺服器或 Redis 叢集。在開始部署前，請確認已安裝 **Node.js >= 22.18**、**pnpm >= 10**，並備妥已啟用 Workers Paid 方案（基本月費 $5/月，用於支援 SQLite Durable Objects 與 Queues）的 Cloudflare 帳戶。",
            "執行 `create-openfiliate` 內建的環境檢測工具，確認本機 Node.js 執行環境與 Cloudflare CLI（`cf` 或 `wrangler`）登入憑證是否就緒：",
          ],
        },
        "provision-and-deploy": {
          heading: "2. 佈建 D1 資料庫、設定機密金鑰並部署至邊緣",
          paragraphs: [
            "OpenFiliate 會在首次啟動時自動初始化 D1 中的所有關聯式資料表（`autoInitSchema: true`），並透過 Worker 遷移標籤自動建立以 SQLite 為底層的 `ProgramLedgerDO`、`CouponCoordinatorDO` 與 `LiveStreamDO` Durable Objects。",
          ],
          steps: [
            "建立 D1 資料庫（`npx wrangler d1 create my-affiliates-db`）、R2 儲存貯體（`my-affiliates-assets`）與佇列（`my-affiliates-events`），接著將產生的 `database_id` 貼入 `wrangler.jsonc`（或透過 `cloudflare.config.ts` 搭配 `cf deploy` 自動綁定資源）。",
            "設定高熵的正式環境 `SIGNING_SECRET`（至少 32 個字元）。使用 `cf`：將 `SIGNING_SECRET=...` 寫入 `apps/self-host/.env.production`（已被 Git 忽略），並以 `npx cf deploy --secrets-file .env.production` 部署，這樣密鑰不會留在 shell 歷史紀錄中。使用 Wrangler：`npx wrangler secret put SIGNING_SECRET`（會提示輸入值）。",
            "選用：部署前將 `OF_PUBLIC_ORIGIN` 設為你的公開位址（例如 `OF_PUBLIC_ORIGIN=https://partners.example.com`）。關於待審申請與暫扣待審銷售的每日提醒郵件會用它產生按鈕；未設定時郵件不含連結。",
            "在儲存庫根目錄執行 `pnpm run deploy` 部署（單獨的 `pnpm deploy` 是 pnpm 的內建指令，不是這個腳本），或執行 `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`。",
            "取得安裝權杖。在建立第一位擁有者之前，在公開主機名稱上註冊需要一個只有你知道的權杖。可以自行設定 `SETUP_TOKEN`（寫入 `.env.production`，或 `npx wrangler secret put SETUP_TOKEN`），或從簽章密鑰推導：`SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`。在 `localhost` 上不會要求權杖。",
            "開啟 `https://your-worker.workers.dev/auth/signup` 建立初始 `owner` 管理員帳號、新增第一個推廣計畫（`prg_...`），並簽發您的 `of_pk_live_...` 與 `of_sk_live_...` 金鑰。",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "開源自架版與雲端平台功能對照表及授權條款（ELv2 + MIT）",
      shortTitle: "版本比較與授權條款",
      summary:
        "完整透明公開 OpenFiliate 自架版與 OpenFiliate Cloud 的內建功能差異，並深入說明 ELv2 伺服器授權與 MIT 客戶端 SDK 授權規範。",
      callouts: [
        {
          title: "何時該選擇私有自架 vs. OpenFiliate Cloud",
          body: "當嚴格的資料落地法規要求每一筆 D1 資料列與 Durable Object 帳本都必須留在您自己的 Cloudflare 帳戶內時，請選擇私有自架版；若您希望享有 Stripe 和 Shopify 應用程式、單一發票合併全球撥款、Cloudflare for SaaS 自動自訂網域以及零日常維運負擔，請選擇 OpenFiliate Cloud。",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "核心能力並排對照矩陣",
          paragraphs: [
            "OpenFiliate 在自架版本中絕不閹割核心歸因引擎、防詐風控或複式簿記財務帳本。兩者差異純粹反映「單租戶自主維運」與「多租戶託管網路基礎設施」的架構分工：",
          ],
          table: {
            headers: ["功能項目", "開源自架版（`openfiliate`）", "OpenFiliate 雲端平台（`openfiliate.com`）"],
            rows: [
              ["第一方網頁追蹤（`of.js` < 4 KB）與 Safari ITP 中介層", "✅ 完整內建（點擊數無上限）", "✅ 完整內建（超額點擊費 $0）"],
              ["網頁與行動端創作者折扣碼（`StoreKit 2`、`Play Billing`、`RevenueCat`）", "✅ 完整內建（支援扣除 15%/30% 商店平台抽成淨額計算）", "✅ 完整內建"],
              ["循序化複式簿記帳本（`ProgramLedgerDO`）與原子級折扣碼額度控管", "✅ 完整內建", "✅ 完整內建（獨立租戶隔離單元）"],
              ["13 款官方 SDK + 追蹤指令碼（TS、React Native、Python、Go、PHP、Ruby、Java、C#、Rust、Swift、Kotlin、Flutter）", "✅ MIT 授權（統一支援 `baseUrl` 覆寫）", "✅ MIT 授權"],
              ["遠端 MCP v2.2（`/v1/mcp`）、OpenAPI 3.1 與 `llms.txt`", "✅ 於您自有網域下完整內建", "✅ 完整內建 + 託管式 OAuth 2.1 動態用戶端註冊（DCR）"],
              ["W-9 / W-8BEN / DAC7 AES-256-GCM 加密稅務金庫與 1099-NEC 匯出", "✅ 完整內建", "✅ 完整內建 + 跨品牌稅務檔案複用"],
              ["合作夥伴獎金撥款", "BYOK 自備金鑰直連 API（Stripe/Wise/PayPal/USDC）+ 批次匯款 CSV", "BYOK 直連（$0 手續費）+ 單一發票合併撥款（Consolidated Payouts）"],
              ["帳務金流與 RevOps 整合", "數位簽章 Webhook（`whsec_...`）與 API 金鑰", "另有 Stripe 應用程式、Shopify 應用程式和 WordPress 外掛，從 Cloud 主控台連接（商店上架審核中）"],
              ["自訂網域與白標 SSL 憑證", "於您自己的 Cloudflare Zone / Worker 路由上設定", "透過 Cloudflare for SaaS 自動配置 CNAME + 自訂 SPF/DKIM 寄件網域"],
              ["創作者護照（Creator Passport）與公開招募市集", "每次部署對應單一品牌 `/portal` 入口網站", "跨品牌創作者護照（`/passport`）與經查核 EPC 公開品牌市集"],
              ["資料備份、版本升級與 SLA 保證", "透過 Wrangler D1 Time-Travel 自主維運管理", "全託管零停機升級；99.99% 可用性僅於 Enterprise 合約中保證"],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "ELv2 伺服器授權與 MIT SDK 授權",
          paragraphs: [
            "OpenFiliate 伺服器核心引擎（`packages/*`、`apps/self-host` 以及 `sdks/` 以外的所有程式碼）採用未經修改的標準 **Elastic License 2.0 (ELv2)** 授權釋出：",
          ],
          bullets: [
            "**允許的使用情境（免權利金）**：自由使用、複製、修改、散布及自行架設 OpenFiliate。",
            "**禁止的使用情境**：將 OpenFiliate 作為託管或代管服務提供給他人，使其能使用相當一部分功能；規避其授權金鑰功能；移除其授權或著作權聲明。",
            "**`sdks/*` 採用 MIT 授權**：`sdks/` 下的全部內容，即 13 款 SDK 與追蹤指令碼（`@openfiliate/tracking-script`、`@openfiliate/sdk-web`、`@openfiliate/sdk-server`、`@openfiliate/sdk-mobile`，以及 Python、Go、PHP、Ruby、Java、.NET、Rust、Swift、Kotlin 與 Flutter），均採用 **MIT** 授權（`sdks/LICENSE`），您可以將其封裝並發佈於任何應用程式中，包括專有商業應用程式。",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "自架系統架構：Workers、D1、SQLite Durable Objects 與 Workflows",
      shortTitle: "系統架構解析",
      summary:
        "解析 OpenFiliate 如何運用 Cloudflare Workers、D1 關聯式儲存、單執行緒 SQLite Durable Objects 與持久化 Workflows，徹底根除並行競爭條件與容器維運複雜度。",
      sections: {
        "package-layering": {
          heading: "乾淨六角形架構套件分層（`openfiliate/`）",
          paragraphs: [
            "`openfiliate` 原始碼儲存庫採用嚴格依賴反轉的 TypeScript Monorepo 設計，確保純粹的財務核算與歸因演算法絕不依賴 HTTP 或資料庫全域物件：",
          ],
          table: {
            headers: ["工作區套件（Workspace Package）", "核心職責"],
            rows: [
              ["`@openfiliate/core`", "零 IO 領域核心：銀行家捨入法、微單位匯率換算、10 規則歸因矩陣、防詐啟發式演算法、OKLCH 對比度色票、AES-256-GCM / HMAC 密碼學、10 語系國際化與 OpenAPI 3.1 規範。"],
              ["`@openfiliate/db`", "具備冪等性的 D1 SQLite 資料表遷移（`applyDataPlaneSchema`）與強型別資料列模型。"],
              ["`@openfiliate/durable-objects`", "`ProgramLedgerDO`（循序化複式簿記帳本 + 交易型發件匣）、`CouponCoordinatorDO`（原子級 `max_redemptions` 兌換上限閘門）與 `LiveStreamDO`（WebSocket 即時事件推播）。"],
              ["`@openfiliate/integrations`", "支援 Stripe、Shopify、Apple V2 JWS（`x5c`）、Google Play RTDN、RevenueCat、Adapty、Paddle、Polar、Lemon Squeezy 與 WooCommerce 的密碼學 Webhook 驗章器與標準化轉換器。"],
              ["`@openfiliate/auth`", "PBKDF2-SHA256 / Better Auth 工作階段管理、權限範圍化 `of_pk_` / `of_sk_` API 金鑰，以及 6 角色 RBAC 權限控管（`owner`、`admin`、`partner_manager`、`finance`、`developer`、`viewer`）。"],
              ["`@openfiliate/api-engine`", "Hono HTTP 路由器、BYOK 批次撥款執行器（`executeMerchantByokBatch`）以及 Streamable HTTP 遠端 MCP v2.2 伺服器。"],
              ["`@openfiliate/ui` 與 `@openfiliate/web-app`", "共用的 React 19 + TanStack Router 商家控制台（`/app`）、合作夥伴入口網（`/portal`）與文件中心（`/docs`），並具備 SSR 備援渲染能力。"],
              ["`apps/self-host`", "單租戶 Cloudflare Worker 進入點，負責綁定 D1、R2、KV、Queues、3 個 Durable Objects 與 4 個 Cloudflare Workflows。"],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "為何 SQLite Durable Objects 能保證零負餘額競爭風險",
          paragraphs: [
            "傳統建立在 Postgres/MySQL 上的自架聯盟行銷系統，在同時湧入多筆帳單 Webhook、退款沖銷與提領申請時，極容易發生典型的 `SELECT SUM(...) -> INSERT payout` 並行超額撥款漏洞。",
            "在 OpenFiliate 中，同一個推廣計畫下的每一筆財務異動都會路由至以 `programId` 為鍵值的單執行緒 **`ProgramLedgerDO`** 執行個體。在 Durable Object 內嵌的 SQLite 儲存引擎內，系統會以原子交易強制檢核 `SUM(debits) === SUM(credits)` 借貸平衡與子帳本非負底線護欄（`pending`、`payable`、`locked`），並寫入交易發件匣（Outbox）再以冪等方式同步至 D1（`DB`），兼顧絕對帳務正確性與高速跨夥伴 SQL 報表查詢。",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Cloudflare 正式環境部署指南（`cf` CLI 與 `wrangler.jsonc`）",
      shortTitle: "Cloudflare 正式部署",
      summary:
        "逐步示範如何使用 `cloudflare.config.ts`（`cf deploy`）或 `wrangler.jsonc`（`wrangler deploy`）完成涵蓋 D1、R2、Queues、Workflows 與自訂網域的正式環境部署。",
      sections: {
        "bindings-reference": {
          heading: "必要與選用的 Cloudflare 資源綁定說明",
          paragraphs: [
            "OpenFiliate 的 `SelfHostEnv`（`apps/self-host/src/index.ts`）支援漸進式功能擴充：僅需綁定 `DB`、`COUPON_DO`、`LEDGER_DO`、`LIVE_DO` 與 `SIGNING_SECRET` 即可運作核心歸因、入口網、控制台與帳本；進一步配置 Queues、Workflows、KV 與 R2 則可啟用背景自動化排程與行銷素材託管：",
          ],
          table: {
            headers: ["綁定名稱（Binding）", "資源類型", "是否必要", "用途說明"],
            rows: [
              ["`DB`", "D1 資料庫", "必要", "主要關聯式儲存空間，存放推廣計畫、合作夥伴、點擊紀錄、轉換明細、稅務檔案與帳本投影資料。"],
              ["`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`", "SQLite Durable Objects", "必要", "循序化複式簿記核算、原子級優惠碼額度上限控管，以及即時 SSE/WebSocket 事件廣播。"],
              ["`ASSETS`", "Workers 靜態資產", "建議啟用", "提供編譯後的 React 19 SPA 前端資源（`/app`、`/portal`、`/docs`）；若未綁定則自動平滑降級為 SSR HTML。"],
              ["`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`", "Cloudflare Workflows", "建議啟用", "持久化多步驟工作流程，負責保留期滿解凍結算、撥款批次匯出、合作夥伴開通知會與 Webhook 重試。"],
              ["`EVENTS_QUEUE`", "Cloudflare Queue", "選用", "非同步點擊與 Webhook 寫入緩衝佇列，內建死信佇列（`*-dlq`）保護機制。"],
              ["`ASSETS_R2` 與 `CACHE_KV`", "R2 儲存貯體與 KV", "選用", "媒體素材包（Media Kit）圖檔儲存，以及低延遲短網址與組態邊緣快取。"],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "執行部署並綁定第一方自訂網域",
          paragraphs: [
            "為了在 Safari ITP / Firefox ETP 限制下最大化 Cookie 存活天數並防止廣告阻擋器誤擋，強烈建議將自架 Worker 綁定至您主網域底下的第一方子網域（例如 `affiliates.yourdomain.com` 或 `partners.yourdomain.com`）：",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "環境變數、機密金鑰管理與首日（Day-1）資安強化",
      shortTitle: "機密金鑰與資安強化",
      summary:
        "SelfHostEnv 環境變數完整規格表，以及將自架執行個體開放至公開網際網路前必做的正式環境資安強化檢查項目。",
      callouts: [
        {
          title: "嚴禁使用預設範例 SIGNING_SECRET 部署至正式環境",
          body: "SIGNING_SECRET 負責簽署商家與合作夥伴 JWT、前端轉換憑證，並衍生 AES-256-GCM 金鑰以加密保護 W-9/W-8BEN 稅籍編號與 BYOK 撥款憑證。OpenFiliate 正式環境執行階段會在公開網域上主動拒絕過弱或預設的佔位金鑰。",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "完整的 `SelfHostEnv` 機密與環境變數參考表",
          paragraphs: [
            "不要把密鑰寫進設定檔：使用 `cf` 時，將它們寫入被 Git 忽略的 `.env.production`，並透過 `cf deploy --secrets-file .env.production` 傳入；使用 Wrangler 時，用 `wrangler secret put`。切勿把密鑰提交到 `cloudflare.config.ts` 或 `wrangler.jsonc` 的 `vars` 中：",
          ],
          table: {
            headers: ["變數 / 機密名稱", "是否必要", "說明"],
            rows: [
              ["`SIGNING_SECRET`", "必要（Secret）", "32 位元組以上的高亂度隨機金鑰（`openssl rand -hex 32`），用於 HMAC 工作階段簽章與 AES-256-GCM 機密金庫加密。"],
              ["`SETUP_TOKEN`", "選用（Secret）", "在公開主機名稱上建立第一位 `owner` 時所需的一次性權杖。未設定時由 `SIGNING_SECRET` 推導（見快速入門）。擁有者建立後即不再生效。"],
              ["`OF_PUBLIC_ORIGIN`", "選用（Text）", "你的公開位址，例如 `https://partners.yourdomain.com`。每日提醒郵件（待審申請、暫扣的銷售）用它產生按鈕。執行 `cf deploy` 時在環境中設定。"],
              ["`BRAND_NAME`", "選用（Text）", "工作區與合作夥伴入口網的預設顯示名稱（預設值為 `\"OpenFiliate Self-Hosted\"`）。"],
              ["`RESEND_API_KEY`", "選用（Secret）", "Resend（或相容 Resend HTTP API 服務）的 Bearer 金鑰，用於寄送合作夥伴審核通過、新佣金入帳與撥款通知信。"],
              ["`EMAIL_FROM`", "選用（Text）", "已完成網域驗證的寄件者信箱，例如 `\"Acme Partners <partners@yourdomain.com>\"`。"],
              ["`EMAIL_API_BASE`", "選用（Text）", "自訂相容 Resend 介面的郵件 API 端點（預設為 `https://api.resend.com`）。"],
              ["`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`", "選用（Text）", "僅在本機或沙盒環境串接模擬測試伺服器（Mock Server）時，用來覆寫上游撥款 API 網址。"],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "正式環境必做 6 點資安強化檢查清單",
          paragraphs: [
            "在對外開放邀請聯盟合作夥伴加入前，請逐一確認下列 6 項安全防護皆已就緒：",
          ],
          steps: [
            "將 `SIGNING_SECRET` 更換為至少 256 位元密碼學隨機熵（`of_sec_` 加上 64 個十六進位字元），並離線備份於團隊密碼管理器中（日後若輪替此金鑰，所有既有登入工作階段將失效，且須重新儲存已加密的 BYOK 撥款金鑰）。",
            "全程強制透過 Cloudflare TLS 1.2+ 提供 HTTPS 連線，確保 `Secure; HttpOnly; SameSite=Lax` 工作階段 Cookie 與 HSTS 標頭確實生效。",
            "於 Cloudflare WAF 針對 `/api/auth/*`、`/portal/api/auth/*` 與 `/v1/sdk/coupons/redeem` 啟用速率限制規則（例如單一 IP 每分鐘上限 60 次請求），搭配應用程式內建節流機制形成雙重防護。",
            "依循最小權限原則簽發限定 RBAC 範圍的 `of_sk_live_...` API 金鑰（結帳後端僅授予 `conversions:write`；唯讀 BI 或 MCP 用戶端僅授予 `programs:read` + `conversions:read`）—— 嚴禁在業務伺服器使用萬用字元 `*` 金鑰。",
            "為 Google Play RTDN 端點設定 `oidc:<service-account-email>` 驗證，並在每條 Stripe、Shopify、Paddle 與 Polar Webhook 路由設定獨立的 `whsec_...` 驗章金鑰。",
            "保留 `apps/self-host/src/index.ts` 內的入口標頭清洗機制 —— 系統會自動剝除外部不受信任請求所夾帶的 `X-OpenFiliate-Edge-Verified` 與 `X-OpenFiliate-Restricted-Program` 標頭。",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "將全部 14 款官方 SDK、Stripe 與行動端內購 Webhook 指向您的自架站台",
      shortTitle: "SDK 與 Webhook 串接",
      summary:
        "所有 OpenFiliate SDK 與帳務 Webhook 解析器皆為 100% 伺服器中立設計 —— 只需覆寫單一 baseUrl 或 data-endpoint 屬性，即可將流量導向您的自架 Worker。",
      sections: {
        "sdk-baseurl-override": {
          heading: "橫跨網頁、後端與行動端 SDK 的統一 `baseUrl` 設定",
          paragraphs: [
            "您的應用程式整合程式碼在 OpenFiliate 自架版與 OpenFiliate Cloud 之間完全一致 —— 唯一需要變更的只有端點網址（`{{API_ORIGIN}}`）：",
          ],
        },
        "inbound-webhook-routes": {
          heading: "自架入站金流計費與應用程式商店 Webhook 接收端點",
          paragraphs: [
            "請至各家金流平台或雙平台商店後台註冊您的自架 Webhook 網址，並於 `/app` 控制台的「推廣計畫設定」中儲存對應的簽章驗證金鑰：",
          ],
          table: {
            headers: ["金流 / 商店平台", "自架 Webhook 接收網址", "簽章驗證方式"],
            rows: [
              ["Stripe Billing", "`{{API_ORIGIN}}/v1/ingest/stripe/:token`", "`Stripe-Signature`（原始位元組 `t=...,v1=...` HMAC-SHA256 驗章）"],
              ["Shopify", "`{{API_ORIGIN}}/v1/ingest/shopify/:token`", "`X-Shopify-Hmac-Sha256`（Base64 HMAC-SHA256；自動排除 `gift_card: true` 禮品卡品項）"],
              ["Paddle Billing v2", "`{{API_ORIGIN}}/v1/ingest/paddle/:token`", "`Paddle-Signature`（`ts=...;h1=...` HMAC-SHA256 驗章）"],
              ["Polar.sh / Lemon Squeezy", "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`", "Standard Webhooks 規範 / `X-Signature` HMAC-SHA256 驗章"],
              ["Apple App Store V2", "`{{API_ORIGIN}}/v1/ingest/apple/:token`", "Apple Root G3 X.509 `x5c` 憑證鏈驗證 + ES256 JWS（`signedPayload`）"],
              ["Google Play RTDN", "`{{API_ORIGIN}}/v1/ingest/google_play/:token`", "Google Cloud Pub/Sub RS256 OIDC JWT 驗證（`oidc:<service-account>`）"],
              ["RevenueCat / Adapty", "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`", "常數時間 `Authorization: Bearer <secret>` 比對 + `SANDBOX` 沙盒環境隔離"],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "複式簿記帳本維運、BYOK 直連撥款與稅務合規金庫",
      shortTitle: "帳本、BYOK 撥款與稅務",
      summary:
        "管理保留期滿自動解凍排程、透過 Stripe Connect / Wise / PayPal / USDC 執行 BYOK 直連撥款、匯出批次匯款 CSV，並審核 W-9 / W-8BEN / DAC7 稅務表單。",
      sections: {
        "maturation-and-workflows": {
          heading: "每小時佣金解凍 Cron 排程與持久化 Workflows",
          paragraphs: [
            "自架 Worker 的每小時定時觸發器（`0 * * * *`）會自動掃描已超過退款保留期（`holdDays`，預設 30 天）的待結算佣金，重新確認防詐狀態，於 `ProgramLedgerDO` 內將款項由 `pending -> payable` 進行原子轉移，並評估自動升等 VIP 夥伴階級。",
            "您亦可隨時透過附帶驗證權杖的 REST API 主動觸發任一工作流程：",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "BYOK API 自動直連撥款 vs. 批次匯款 CSV 核銷",
          paragraphs: [
            "自架部署支援兩種 0% 平台手續費的獎金發放作業模式：",
          ],
          bullets: [
            "**自動化 BYOK 直連 API（`executeMerchantByokBatch`）**：將您自有的 Stripe 受限金鑰（`rk_live_...`；Connect 帳戶、帳戶連結和轉帳為寫入，餘額為讀取）、Wise API 權杖與 RSA Webhook 金鑰、PayPal Payouts OAuth 憑證、Circle USDC 金鑰或自訂簽章財務 Webhook 存入 AES-256-GCM 加密金庫。每筆匯款皆附帶確定性 `Idempotency-Key` 冪等鍵，確保網路重試絕不重複扣款。",
            "**批次匯款 CSV 匯出與人工對帳核銷**：從「控制台 -> 獎金撥款」匯出 Wise 批次格式、PayPal MassPay 格式或通用會計 CSV 檔案，上傳至企業網銀或支付後台完成匯款後標記批次已結清，使 `ProgramLedgerDO` 內的帳務狀態由 `locked -> paid` 完成沖銷。",
            "**稅務審核閘門與 24% 備用預扣稅（Backup Withholding）**：可要求合作夥伴在領款前完成 W-9 / W-8BEN / 歐盟 DAC7 稅務檔案驗證，依規自動將 24% 美國國稅局（IRS）備用預扣稅撥入專屬總帳科目，並於年底匯出 1099-NEC（支援 2026+ OBBBA 法案 $2,000 申報門檻）與 DAC7 申報明細。",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "自架遠端 MCP 伺服器（`/v1/mcp`）、OpenAPI 3.1 與離線內網 AI 文件",
      shortTitle: "自架 MCP 與 AI 整合",
      summary:
        "每一個自架 OpenFiliate Worker 皆於您自有網域下內建完整的 MCP v2.2 伺服器（`2025-11-25`）、OpenAPI 3.1 規格檔，以及在地化 `llms.txt` / `.md` 端點。",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "將 Claude Code、Cursor 與 Antigravity 連線至您的自架 Worker",
          paragraphs: [
            "不同於將 AI / MCP 閘道鎖進高價企業雲端方案的傳統 SaaS 平台，`@openfiliate/api-engine` 直接在您的自架 Worker 中內嵌完整的 28 項工具 Streamable HTTP MCP v2.2 伺服器（`POST /v1/mcp` 與 `/mcp`）、`skill://` Skills-over-MCP 技能資源，以及 SEP-1865 Program Pulse 視覺化介面。",
            "只需在 `/app` 控制台簽發一組限定權限範圍的 `of_sk_live_...` API 金鑰（例如 `programs:read`、`affiliates:read`、`conversions:read`、`ledger:read`），並將 MCP 用戶端指向 `{{API_ORIGIN}}/v1/mcp`：",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Day-2 日常維運：D1 時間旅行備份、帳本稽核與零停機安全升級",
      shortTitle: "資料備份與安全升級",
      summary:
        "運用 Cloudflare D1 Time Travel 實現時間點還原，搭配具備密碼學雜湊校驗的 JSON 快照、帳本不變量稽核與零停機 Worker 升級程序。",
      sections: {
        "backups-and-pitr": {
          heading: "自動化 D1 時間旅行（Time Travel）與可攜式校驗碼快照",
          paragraphs: [
            "財務歸因資料需要兩層互補的備份防線：基礎設施層級的 SQLite 時間點還原（PITR），以及應用程式層級的可攜式雜湊驗證快照：",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "零停機版本升級標準檢查清單",
          paragraphs: [
            "`@openfiliate/db` 內的資料庫遷移腳本嚴格遵循「僅新增且具備冪等性」原則（`CREATE TABLE IF NOT EXISTS` 搭配欄位存在檢查），且 Durable Object 類別在重新部署 Worker 程式碼時會完整保留內嵌的 SQLite 狀態：",
          ],
          steps: [
            "升級主版本或次版本之前，先匯出可攜式快照（`create-openfiliate export`）與完整 SQL 備份檔（`wrangler d1 export`）。",
            "拉取最新正式版標籤（`git fetch --tags && git checkout vX.Y.Z`），接著執行 `pnpm install && pnpm typecheck && pnpm test` 驗證型別與測試全數通過。",
            "切勿刪除或重新命名 `wrangler.jsonc` 內既有的 `migrations[].new_sqlite_classes` 項目 —— 僅在版本發行說明明確新增 Durable Object 類別時附加新的遷移 `tag`。",
            "透過 `npx cf deploy --mode production` 或 `npx wrangler deploy` 完成部署，並執行 MCP 的 `audit_program_ledger` 工具（或呼叫 `GET /v1/programs/:id/ledger/audit`）確認所有推廣計畫皆回傳 `balanced: true`。",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "本機離線開發、500 生命週期帳本模糊測試與自訂連接器擴充",
      shortTitle: "本機開發與客製擴充",
      summary:
        "搭配 Node.js 原生 SQLite 與 Vitest 完全離線執行整個 OpenFiliate Monorepo、撰寫自訂金流 Webhook 解析器，並客製化 OKLCH 主題與 10 語系字典。",
      sections: {
        "running-tests-and-dev": {
          heading: "執行完整 Monorepo 與屬性基礎帳本模糊測試（Fuzz Testing）",
          paragraphs: [
            "OpenFiliate 測試套件無須任何外部網路連線即可於 2 秒內執行完畢：底層透過 Node 原生 `node:sqlite`（`DatabaseSync(\":memory:\")`）於記憶體模擬 D1，並同步驅動真實的 `ProgramLedgerDO` 與 `CouponCoordinatorDO` 邏輯：",
          ],
        },
        "extending-openfiliate": {
          heading: "新增自訂金流解析器與多語系字串覆寫",
          paragraphs: [
            "由於 `@openfiliate/integrations` 會將所有金流處理商統一正規化為單一可辨識聯合型別（`NormalizedBillingEvent`：`payment_succeeded` | `refund_or_dispute` | `ignored`），串接企業內部自建帳務系統僅需約 30 行純 TypeScript 程式碼，完全不必修改帳本或佣金公式。針對介面語系客製化，可直接至「控制台 -> 計畫設定 -> 在地化語系」（`i18n_overrides_json`）上傳各語系的 JSON 覆寫檔，無須重新編譯前端。",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "開源貢獻指南、帳本不變量與資安漏洞揭露政策（`SECURITY.md`）",
      shortTitle: "貢獻指南與資安政策",
      summary:
        "Pull Request 工程規範、絕不妥協的財務與密碼學核心不變量，以及負責任的資安漏洞私密通報流程。",
      callouts: [
        {
          title: "負責任的資安漏洞通報原則",
          body: "請切勿在公開的 GitHub Issues 張貼涉及身分驗證、SSRF、Webhook 偽造或帳本會計邏輯的資安弱點。請將資安發現私下寄送至 security@openfiliate.com（我們將於 24 小時內回覆確認）。",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "貢獻者必須嚴格遵守的 5 大財務與資安不變量",
          paragraphs: [
            "任何涉及 `@openfiliate/core`、`@openfiliate/durable-objects`、`@openfiliate/integrations` 或 `@openfiliate/api-engine` 的 Pull Request，都必須維持下列 5 項由 CI 自動檢核的不變量：",
          ],
          bullets: [
            "**一律採用最小整數貨幣單位**：嚴禁對金額使用 IEEE-754 浮點數運算；一律使用 `roundHalfToEven` 銀行家捨入法與 `fxRateMicros` 整數微單位匯率換算。",
            "**借貸絕對平衡的複式簿記分錄**：每一筆 `ProgramLedgerDO` 交易皆須滿足 `SUM(debits) === SUM(credits)`，且絕不可讓 `pending`、`payable` 或 `locked` 子帳戶餘額低於零。",
            "**基於原始位元組的常數時間 Webhook 驗章**：務必在解析 JSON 之前，直接針對 `request.arrayBuffer()` 原始位元組並以常數時間摘要比對函式驗證 HMAC / RSA / ECDSA 簽章。",
            "**符合 RFC 6890 的出站 SSRF 防護**：所有出站 Webhook 投遞皆須透過 `isSafePublicHttpUrl` 驗證目標網址（封鎖本機迴路、RFC 1918 私有網段、鏈路本機位址 `169.254.169.254`、IPv4 映射 IPv6、NAT64 `64:ff9b::/96` 與 Teredo）。",
            "**10 語系翻譯鍵值完整對齊**：凡於 `en.json` 新增任何介面字串，皆須同步補齊全部 10 個語系目錄（`zh-CN`、`zh-TW`、`ja`、`ko`、`es`、`fr`、`de`、`pt-BR`、`ar`）。",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "開源自架版與 OpenFiliate Cloud 之間的無損雙向遷移",
      shortTitle: "開源 ↔ 雲端無損遷移",
      summary:
        "透過經過 SHA-256 雜湊驗證的資料快照包，在數分鐘內從開源自架版平滑移轉至 OpenFiliate Cloud（或反向匯出），全程零推廣連結失效、零創作者餘額遺失。",
      sections: {
        "export-and-import-cloud": {
          heading: "透過 `create-openfiliate` 兩道指令完成驗證遷移",
          paragraphs: [
            "若您的團隊初期以開源自架版起步，日後希望升級使用單一發票合併全球撥款、Stripe 和 Shopify 應用程式或公開創作者招募市集，無須異動任何一位創作者的 `referral_handle` 推薦代碼或專屬優惠碼 `code` 即可無損移轉：",
          ],
          bullets: [
            "**匯入時嚴格維持資安邊界**：OpenFiliate Cloud 會驗證快照包的 `checksum` 校驗碼，以冪等方式匯入推廣計畫、合作夥伴、推薦短網址代號、折扣碼與帳本期初餘額，並刻意剔除原始 `password_hash` 欄位，確保匯入紀錄絕無法劫持全域創作者護照（Creator Passport）。",
            "**推廣連結零停機無縫切換**：於沙盒與正式模式確認匯入的雲端工作區無誤後，只需將自訂追蹤／短網址 CNAME（`affiliates.yourdomain.com` -> `cname.openfiliate.com`）切換指向即可完成無感移轉。",
          ],
        },
      },
    },
  },
};
