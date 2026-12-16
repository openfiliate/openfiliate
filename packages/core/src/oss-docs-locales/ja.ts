import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const JA_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "クラウドプラットフォーム",
    editionOssLabel: "セルフホスト版（ソース公開）",
    ossHeroBadge: "ソース公開 · ELv2 + MIT SDK",
    ossHeroHeading: "自社専用の Cloudflare エッジに OpenFiliate をセルフホスト。",
    ossHeroBody:
      "単一ブランドのセルフホスト運用に向けたシステム構成、Wrangler / cf デプロイ手順、Day-1 セキュリティ強化、BYOK 直接送金、D1 Time-Travel バックアップ、および閉域環境対応 MCP ドキュメント。",
    ossAiPromptTitle: "ワンクリック・セルフホスト構築 AI エージェント用プロンプト",
    ossAiPromptSubtitle:
      "インフラ構築からセキュリティ強化までを網羅したプロンプトを生成し、Claude Code、Cursor、または Antigravity でセルフホスト版 OpenFiliate Worker をエンドツーエンドでデプロイします。",
    ossDeployTargetLabel: "セルフホスト・デプロイ方式",
    ossRepoLinkLabel: "GitHub リポジトリ & MIT SDK",
  },
  categories: {
    "oss-overview": "オープンソース概要・アーキテクチャ",
    "oss-deploy": "本番デプロイ・セキュリティ強化",
    "oss-operations": "Day-2 運用・報酬送金・AI 連携",
    "oss-community": "ローカル開発・脆弱性報告・移行",
  },
  guides: {
    "oss-quickstart": {
      title: "5分で完了するセルフホスト・クイックスタート（CLI & Cloudflare Workers）",
      shortTitle: "セルフホスト入門",
      summary:
        "Cloudflare Workers、D1、SQLite Durable Objects、および Workflows 上に、自社専用のシングルテナント OpenFiliate インスタンスを 5 分以内で構築・検証・デプロイします。",
      callouts: [
        {
          title: "セルフホスト版における人為的な機能制限は一切なし",
          body: "セルフホスト版 OpenFiliate はお客様自身の Cloudflare アカウント上で稼働し、自社ブランドのプロダクトや EC サイト向けにコンバージョン上限ゼロ、パートナー数制限ゼロ、プラットフォーム送金手数料 0% で全機能をご利用いただけます。",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. 前提条件と環境診断ツール（Doctor）",
          paragraphs: [
            "セルフホスト版 OpenFiliate は Cloudflare Developer Platform 上でネイティブに動作するため、Docker コンテナや Postgres サーバー、Redis クラスタの保守運用は一切不要です。デプロイ前に **Node.js >= 22.18**、**pnpm >= 10**、および Workers Paid プラン（SQLite Durable Objects と Queues の利用に必要な月額 $5 の基本プラン）が有効な Cloudflare アカウントをご用意ください。",
            "`create-openfiliate` に組み込まれた環境診断コマンドを実行し、ローカルの Node.js ランタイムと Cloudflare CLI（`cf` または `wrangler`）の認証状態を確認します：",
          ],
        },
        "provision-and-deploy": {
          heading: "2. D1 のプロビジョニング、シークレット設定とエッジへのデプロイ",
          paragraphs: [
            "OpenFiliate は初回起動時に D1 内の全リレーショナルテーブルを自動初期化（`autoInitSchema: true`）し、Worker のマイグレーションタグを通じて SQLite ベースの `ProgramLedgerDO`、`CouponCoordinatorDO`、`LiveStreamDO` Durable Objects を自動的に構成します。",
          ],
          steps: [
            "D1 データベース（`npx wrangler d1 create my-affiliates-db`）、R2 バケット（`my-affiliates-assets`）、および Queue（`my-affiliates-events`）を作成し、発行された `database_id` を `wrangler.jsonc` に貼り付けます（または `cloudflare.config.ts` と `cf deploy` でリソースを自動バインドします）。",
            "高エントロピーな本番用 `SIGNING_SECRET`（32 文字以上）を設定します。`cf` の場合：`apps/self-host/.env.production`（Git 管理外）に `SIGNING_SECRET=...` を書き、`npx cf deploy --secrets-file .env.production` でデプロイします。シークレットがシェル履歴に残りません。Wrangler の場合：`npx wrangler secret put SIGNING_SECRET`（値の入力を求められます）。",
            "任意：デプロイ前に `OF_PUBLIC_ORIGIN` に公開アドレスを設定します（例：`OF_PUBLIC_ORIGIN=https://partners.example.com`）。審査待ちの申請や保留中の売上を知らせる毎日のリマインダーメールは、このアドレスをボタンに使います。未設定の場合、リンクなしで送信されます。",
            "リポジトリのルートで `pnpm run deploy` を実行してデプロイします（単なる `pnpm deploy` は pnpm の組み込みコマンドで、このスクリプトではありません）。または `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production` を使います。",
            "セットアップトークンを用意します。最初のオーナーが作成されるまで、公開ホスト名でのサインアップにはあなただけが知るトークンが必要です。独自の `SETUP_TOKEN` を設定する（`.env.production` に記載するか `npx wrangler secret put SETUP_TOKEN`）か、署名シークレットから導出します：`SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`。`localhost` ではトークンは求められません。",
            "`https://your-worker.workers.dev/auth/signup` を開いて最初の `owner` 管理者アカウントを作成し、最初のプログラム（`prg_...`）を作成して `of_pk_live_...` と `of_sk_live_...` キーを発行します。",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "オープンソース版 vs. クラウド版 機能比較マトリクス＆ライセンス（ELv2 + MIT）",
      shortTitle: "エディション比較とライセンス",
      summary:
        "セルフホスト版 OpenFiliate と OpenFiliate Cloud の収録機能を完全に透明化し、ELv2 サーバーライセンスおよび MIT SDK ライセンスの仕組みを解説します。",
      callouts: [
        {
          title: "セルフホスト版と OpenFiliate Cloud の選び方",
          body: "厳格なデータレジデンシー要件により、すべての D1 レコードと Durable Object 台帳を自社の Cloudflare アカウント内に保持する必要がある場合はセルフホスト版を選択してください。Stripe・Shopify アプリ、請求書一本化による一括送金、Cloudflare for SaaS による自動カスタムドメイン、および Day-2 運用保守ゼロを求める場合は OpenFiliate Cloud が最適です。",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "機能比較マトリクス（一覧表）",
          paragraphs: [
            "OpenFiliate は、セルフホスト版においても中核となるアトリビューション計測、不正検知、複式簿記エンジンを一切制限しません。両エディションの違いは「シングルテナント自社運用」か「マルチテナント型マネージド基盤」かという運用形態の差のみです：",
          ],
          table: {
            headers: ["機能領域", "オープンソース・セルフホスト版（`openfiliate`）", "OpenFiliate Cloud（`openfiliate.com`）"],
            rows: [
              ["ファーストパーティ Web 計測（`of.js` < 4 KB）& Safari ITP ミドルウェア", "✅ 標準搭載（クリック数無制限）", "✅ 標準搭載（クリック従量課金 $0）"],
              ["Web・モバイル共通クリエイタープロモコード（`StoreKit 2`、`Play Billing`、`RevenueCat`）", "✅ 標準搭載（15%/30% ストア手数料控除後の純売上計算）", "✅ 標準搭載"],
              ["直列化複式簿記台帳（`ProgramLedgerDO`）& アトミックなクーポン上限管理", "✅ 標準搭載", "✅ 標準搭載（テナント分離セル）"],
              ["公式 SDK 13 種＋トラッキングスクリプト（TS、React Native、Python、Go、PHP、Ruby、Java、C#、Rust、Swift、Kotlin、Flutter）", "✅ MIT ライセンス（共通の `baseUrl` 指定に対応）", "✅ MIT ライセンス"],
              ["リモート MCP v2.2（`/v1/mcp`）、OpenAPI 3.1 & `llms.txt`", "✅ 自社ドメイン上で標準提供", "✅ 標準提供 + ホスト型 OAuth 2.1 動的クライアント登録（DCR）"],
              ["W-9 / W-8BEN / DAC7 対応 AES-256-GCM 税務ボールト & 1099-NEC 出力", "✅ 標準搭載", "✅ 標準搭載 + ブランド横断での税務情報再利用"],
              ["パートナー報酬支払い", "BYOK 直接 API 送金（Stripe/Wise/PayPal/USDC）+ 一括送金 CSV", "BYOK 直接送金（手数料 $0）+ 単一請求書による一括代行送金"],
              ["決済基盤・RevOps 連携", "署名付き Webhook（`whsec_...`）& API キー", "Stripe アプリ、Shopify アプリ、WordPress プラグインも利用可能（Cloud コンソールから接続。ストア掲載は審査中）"],
              ["独自ドメイン & ホワイトラベル SSL", "自社の Cloudflare Zone / Worker ルートで設定", "Cloudflare for SaaS 自動 CNAME + 独自 SPF/DKIM 送信元ドメイン"],
              ["Creator Passport & 公開パートナーマーケットプレイス", "デプロイごとに単一ブランドの `/portal` を提供", "ブランド横断 Creator Passport（`/passport`）& 実証済み EPC マーケットプレイス"],
              ["バックアップ・アップグレード・SLA", "Wrangler D1 Time-Travel による自社管理", "マネージド無停止アップグレード。99.99% の稼働率保証は Enterprise 契約のみ"],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "ELv2 サーバーライセンスと MIT SDK ライセンス",
          paragraphs: [
            "OpenFiliate のサーバーエンジン（`packages/*`、`apps/self-host`、その他 `sdks/` 以外のすべて）は、改変のない標準の **Elastic License 2.0 (ELv2)** の下で提供されています：",
          ],
          bullets: [
            "**許可される利用（ロイヤリティフリー）**：OpenFiliate を自由に利用・複製・改変・配布・セルフホストすること。",
            "**禁止される利用**：OpenFiliate の機能の相当部分を利用できるホスト型またはマネージド型サービスとして第三者に提供すること、ライセンスキー機能を回避すること、ライセンスや著作権の表示を削除すること。",
            "**`sdks/*` の MIT ライセンス**：`sdks/` 配下のすべて、つまり 13 種の SDK とトラッキングスクリプト（`@openfiliate/tracking-script`、`@openfiliate/sdk-web`、`@openfiliate/sdk-server`、`@openfiliate/sdk-mobile`、および Python、Go、PHP、Ruby、Java、.NET、Rust、Swift、Kotlin、Flutter）は **MIT ライセンス**（`sdks/LICENSE`）で提供されており、プロプライエタリな商用アプリを含むあらゆるアプリに同梱・配布できます。",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "セルフホスト・アーキテクチャ：Workers、D1、SQLite Durable Objects & Workflows",
      shortTitle: "システムアーキテクチャ",
      summary:
        "Cloudflare Workers、D1 リレーショナルストレージ、シングルスレッド SQLite Durable Objects、および永続 Workflows によって競合状態（レースコンディション）とコンテナ肥大化を排除する設計を解説します。",
      sections: {
        "package-layering": {
          heading: "クリーンなヘキサゴナル・パッケージ階層（`openfiliate/`）",
          paragraphs: [
            "`openfiliate` リポジトリは厳密な依存性逆転の原則に基づく TypeScript モノレポとして構成されており、純粋な財務計算やアトリビューション論理が HTTP やデータベースのグローバル状態に依存することはありません：",
          ],
          table: {
            headers: ["ワークスペースパッケージ", "主な責務"],
            rows: [
              ["`@openfiliate/core`", "ゼロ I/O ドメインカーネル：銀行丸め（偶数丸め）、マイクロ単位の為替計算、10 ルールのアトリビューション行列、不正検知ヒューリスティクス、OKLCH コントラストトークン、AES-256-GCM / HMAC 暗号処理、10 言語 i18n、OpenAPI 3.1。"],
              ["`@openfiliate/db`", "冪等な D1 SQLite スキーママイグレーション（`applyDataPlaneSchema`）と型安全な行モデル。"],
              ["`@openfiliate/durable-objects`", "`ProgramLedgerDO`（直列化複式簿記台帳＋トランザクショナル Outbox）、`CouponCoordinatorDO`（アトミックな `max_redemptions` 上限ゲート）、および `LiveStreamDO`（WebSocket リアルタイム配信）。"],
              ["`@openfiliate/integrations`", "Stripe、Shopify、Apple V2 JWS（`x5c`）、Google Play RTDN、RevenueCat、Adapty、Paddle、Polar、Lemon Squeezy、WooCommerce 向けの暗号学的 Webhook 検証器と正規化パーサー。"],
              ["`@openfiliate/auth`", "PBKDF2-SHA256 / Better Auth セッション管理、スコープ制限付き `of_pk_` / `of_sk_` API キー、および 6 段階の RBAC ロール（`owner`、`admin`、`partner_manager`、`finance`、`developer`、`viewer`）。"],
              ["`@openfiliate/api-engine`", "Hono HTTP ルーター、BYOK 一括送金エグゼキュータ（`executeMerchantByokBatch`）、および Streamable HTTP リモート MCP v2.2 サーバー。"],
              ["`@openfiliate/ui` & `@openfiliate/web-app`", "共通 React 19 + TanStack Router 製のマーチャント管理画面（`/app`）、パートナーポータル（`/portal`）、ドキュメントハブ（`/docs`）および SSR フォールバック。"],
              ["`apps/self-host`", "D1、R2、KV、Queues、3 種の Durable Objects、および 4 種の Cloudflare Workflows を束ねるシングルテナント Worker エントリポイント。"],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "SQLite Durable Objects がマイナス残高の競合をゼロにする理由",
          paragraphs: [
            "Postgres や MySQL 上で動作する従来のセルフホスト型アフィリエイトシステムでは、同時多発する決済 Webhook、返金処理、出金申請が衝突した際に、典型的な `SELECT SUM(...) -> INSERT payout` の競合による過払いバグが発生しがちです。",
            "OpenFiliate では、プログラム単位のあらゆる財務変更が `programId` ごとに分離されたシングルスレッドの **`ProgramLedgerDO`** インスタンスを必ず通過します。Durable Object 内蔵の SQLite ストレージ上で `SUM(debits) === SUM(credits)` の貸借一致とサブ台帳（`pending`、`payable`、`locked`）の非負ガードをアトミックに強制し、Outbox レコードを介して D1（`DB`）へ冪等に反映することで、厳密な台帳整合性と高速な SQL 集計レポートを両立しています。",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Cloudflare 本番環境デプロイガイド（`cf` CLI & `wrangler.jsonc`）",
      shortTitle: "Cloudflare 本番デプロイ",
      summary:
        "`cloudflare.config.ts`（`cf deploy`）または `wrangler.jsonc`（`wrangler deploy`）を用いて、D1、R2、Queues、Workflows、独自ドメインを含む本番環境を構築する手順です。",
      sections: {
        "bindings-reference": {
          heading: "必須および任意の Cloudflare バインディング一覧",
          paragraphs: [
            "OpenFiliate の `SelfHostEnv`（`apps/self-host/src/index.ts`）はプログレッシブ・エンハンスメントに対応しています。`DB`、`COUPON_DO`、`LEDGER_DO`、`LIVE_DO`、および `SIGNING_SECRET` だけでコア計測・ポータル・管理画面・複式台帳が稼働し、Queues、Workflows、KV、R2 を追加することでバックグラウンド自動化やクリエイティブ資産配信が有効化されます：",
          ],
          table: {
            headers: ["バインディング名", "リソース種別", "必須 / 任意", "用途・役割"],
            rows: [
              ["`DB`", "D1 データベース", "必須", "プログラム、パートナー、クリック、コンバージョン、税務プロファイル、台帳投影を保持する主要リレーショナルストア。"],
              ["`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`", "SQLite Durable Objects", "必須", "直列化複式簿記会計、アトミックなクーポン利用枠制限、およびリアルタイム SSE/WebSocket 配信。"],
              ["`ASSETS`", "Workers Static Assets", "推奨", "ビルド済み React 19 SPA（`/app`、`/portal`、`/docs`）を配信。未バインド時も自動的に SSR HTML へクリーンにフォールバック。"],
              ["`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`", "Cloudflare Workflows", "推奨", "保留期間満了による報酬確定、送金データ出力、パートナー承認処理、Webhook 再試行を担う永続マルチステップ実行基盤。"],
              ["`EVENTS_QUEUE`", "Cloudflare Queue", "任意", "デッドレターキュー（`*-dlq`）保護を備えた非同期クリック／Webhook 取り込みバッファ。"],
              ["`ASSETS_R2` & `CACHE_KV`", "R2 バケット & KV", "任意", "メディアキット素材の保存ストレージと、短縮リンク・設定値の低遅延エッジキャッシュ。"],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "デプロイ実行とファーストパーティ独自ドメインの割り当て",
          paragraphs: [
            "Safari ITP や Firefox ETP 環境下での Cookie 保持期間を最大化し、広告ブロッカーによる干渉を防ぐため、セルフホスト Worker には自社メインドメイン配下のサブドメイン（例：`affiliates.yourdomain.com` や `partners.yourdomain.com`）を割り当てることを推奨します：",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "環境変数・シークレット管理と Day-1 セキュリティ強化（ハードニング）",
      shortTitle: "シークレット管理とセキュリティ",
      summary:
        "セルフホスト環境をインターネットへ公開する前に必ず実施すべき SelfHostEnv 変数の設定リファレンスと本番セキュリティチェックリストです。",
      callouts: [
        {
          title: "プレースホルダーの SIGNING_SECRET のまま絶対に本番デプロイしないでください",
          body: "SIGNING_SECRET はマーチャント／パートナー用 JWT やクライアント成果トークンの署名に加え、暗号化された W-9/W-8BEN 納税者番号や BYOK 送金認証情報の AES-256-GCM 鍵導出に使用されます。OpenFiliate の本番ランタイムは、公開オリジン上で脆弱な値や初期プレースホルダー値を検出すると起動を拒否します。",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "`SelfHostEnv` シークレット＆環境変数 完全リファレンス",
          paragraphs: [
            "シークレットを設定ファイルに書かないでください。`cf` では Git 管理外の `.env.production` に記載し、`cf deploy --secrets-file .env.production` で渡します。Wrangler では `wrangler secret put` を使います。`cloudflare.config.ts` や `wrangler.jsonc` の `vars` にシークレットをコミットしないでください：",
          ],
          table: {
            headers: ["変数 / シークレット名", "必須区分", "説明"],
            rows: [
              ["`SIGNING_SECRET`", "必須（Secret）", "HMAC セッショントークン署名および AES-256-GCM 暗号化ボールトに使用する 32 バイト以上のランダム秘密鍵（`openssl rand -hex 32`）。"],
              ["`SETUP_TOKEN`", "任意（Secret）", "公開ホスト名で最初の `owner` を作成するときに必要な一回限りのトークン。未設定の場合は `SIGNING_SECRET` から導出されます（クイックスタート参照）。オーナー作成後は効果がありません。"],
              ["`OF_PUBLIC_ORIGIN`", "任意（Text）", "公開アドレス（例：`https://partners.yourdomain.com`）。毎日のリマインダーメール（審査待ちの申請、保留中の売上）がボタンに使います。`cf deploy` を実行する環境で設定してください。"],
              ["`BRAND_NAME`", "任意（Text）", "ワークスペースおよびパートナーポータルのデフォルト表示名（初期値：`\"OpenFiliate Self-Hosted\"`）。"],
              ["`RESEND_API_KEY`", "任意（Secret）", "パートナー承認通知、成果発生通知、送金完了メールを送信するための Resend（または互換 HTTP API）Bearer キー。"],
              ["`EMAIL_FROM`", "任意（Text）", "ドメイン認証済みの送信元メールアドレス（例：`\"Acme Partners <partners@yourdomain.com>\"`）。"],
              ["`EMAIL_API_BASE`", "任意（Text）", "Resend 互換カスタムメール API エンドポイント（初期値：`https://api.resend.com`）。"],
              ["`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`", "任意（Text）", "ローカルやサンドボックスのモックサーバーに対してテストする場合にのみ指定する送金 API オリジン上書き設定。"],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "本番公開前の必須セキュリティ強化 6 項目チェックリスト",
          paragraphs: [
            "外部アフィリエイトパートナーを招待する前に、以下の 6 つのセキュリティ統制をすべて確認してください：",
          ],
          steps: [
            "`SIGNING_SECRET` を 256 ビット以上の暗号学的エントロピー（`of_sec_` ＋ 64 桁の 16 進文字列）で生成し、チームのパスワードマネージャーにオフラインバックアップを保管します（後から変更すると既存セッションが失効し、暗号化済み BYOK キーの再保存が必要になります）。",
            "Cloudflare TLS 1.2+ 配下の HTTPS のみで通信を提供し、`Secure; HttpOnly; SameSite=Lax` セッション Cookie 属性と HSTS を強制します。",
            "`/api/auth/*`、`/portal/api/auth/*`、および `/v1/sdk/coupons/redeem` に対して Cloudflare WAF のレート制限（例：1 IP あたり毎分 60 リクエスト）を有効化し、アプリ内蔵のスロットリングと多層防御を構成します。",
            "`of_sk_live_...` API キーは最小権限の RBAC スコープを絞って発行します（決済バックエンドには `conversions:write` のみ、読み取り専用の BI / MCP クライアントには `programs:read` + `conversions:read` のみ）。業務サーバーでワイルドカード `*` キーを絶対に使用しないでください。",
            "Google Play RTDN エンドポイントには `oidc:<service-account-email>` を設定し、Stripe、Shopify、Paddle、Polar の各 Webhook ルートで `whsec_...` 署名シークレットを検証します。",
            "`apps/self-host/src/index.ts` の受信ヘッダー除去ロジックを維持します（外部リクエストから信頼できない `X-OpenFiliate-Edge-Verified` および `X-OpenFiliate-Restricted-Program` ヘッダーを自動的に除去します）。",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "全 14 種 SDK・Stripe・モバイルアプリ内課金 Webhook の接続設定",
      shortTitle: "SDK と Webhook の接続",
      summary:
        "すべての OpenFiliate SDK と Webhook パーサーはホスト環境に一切依存しません。単一の baseUrl または data-endpoint 属性を上書きするだけで、セルフホスト Worker へ全トラフィックをルーティングできます。",
      sections: {
        "sdk-baseurl-override": {
          heading: "Web・バックエンド・モバイル SDK 共通の `baseUrl` 設定",
          paragraphs: [
            "セルフホスト版と OpenFiliate Cloud の間でアプリケーション側の実装コードは完全に同一です。変更するのは接続先オリジン（`{{API_ORIGIN}}`）のみです：",
          ],
        },
        "inbound-webhook-routes": {
          heading: "セルフホスト環境の決済・アプリストア受信 Webhook エンドポイント一覧",
          paragraphs: [
            "各決済プロバイダやアプリストアの管理画面にセルフホスト環境の Webhook URL を登録し、対応する署名シークレットを `/app` コンソールのプログラム設定に保存してください：",
          ],
          table: {
            headers: ["プロバイダ", "セルフホスト Webhook URL", "署名検証方式"],
            rows: [
              ["Stripe Billing", "`{{API_ORIGIN}}/v1/ingest/stripe/:token`", "`Stripe-Signature`（生バイト列に対する `t=...,v1=...` HMAC-SHA256）"],
              ["Shopify", "`{{API_ORIGIN}}/v1/ingest/shopify/:token`", "`X-Shopify-Hmac-Sha256`（Base64 HMAC-SHA256・`gift_card: true` 商品を自動除外）"],
              ["Paddle Billing v2", "`{{API_ORIGIN}}/v1/ingest/paddle/:token`", "`Paddle-Signature`（`ts=...;h1=...` HMAC-SHA256）"],
              ["Polar.sh / Lemon Squeezy", "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`", "Standard Webhooks / `X-Signature` HMAC-SHA256"],
              ["Apple App Store V2", "`{{API_ORIGIN}}/v1/ingest/apple/:token`", "Apple Root G3 X.509 `x5c` 証明書チェーン検証 + ES256 JWS（`signedPayload`）"],
              ["Google Play RTDN", "`{{API_ORIGIN}}/v1/ingest/google_play/:token`", "Google Cloud Pub/Sub RS256 OIDC JWT 検証（`oidc:<service-account>`）"],
              ["RevenueCat / Adapty", "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`", "定数時間 `Authorization: Bearer <secret>` 比較 + `SANDBOX` 環境分離"],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "複式簿記台帳の運用・BYOK 直接送金・税務コンプライアンス管理",
      shortTitle: "台帳・BYOK送金・税務運用",
      summary:
        "保留期間満了に伴う報酬確定 Cron の管理、Stripe Connect・Wise・PayPal・USDC による BYOK 直接送金、一括支払い CSV 出力、および W-9/W-8BEN/DAC7 税務フォーム確認を行います。",
      sections: {
        "maturation-and-workflows": {
          heading: "毎時の報酬確定（Maturation）Cron と永続 Workflows",
          paragraphs: [
            "セルフホスト Worker の毎時 Cron トリガー（`0 * * * *`）は、返金待機期間（`holdDays`、デフォルト 30 日）を経過した保留中の報酬をスキャンし、不正フラグを再確認した上で `ProgramLedgerDO` 内の残高を `pending -> payable` へ移行し、自動 VIP ティア昇格を判定します。",
            "認証付き REST API を呼び出して、任意のタイミングで各ワークフローを手動実行することも可能です：",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "BYOK 直接 API 送金 vs. 一括送金 CSV による消込決済",
          paragraphs: [
            "セルフホスト環境では、プラットフォーム手数料 0% の 2 つの報酬支払いフローを利用できます：",
          ],
          bullets: [
            "**自動 BYOK 直接送金 API（`executeMerchantByokBatch`）**：自社契約の Stripe 制限付きキー（`rk_live_...`。Connect のアカウント・アカウントリンク・送金は書き込み、残高は読み取り）、Wise API トークン＋RSA Webhook 鍵、PayPal Payouts OAuth 認証情報、Circle USDC キー、または署名付きカスタム財務 Webhook を AES-256-GCM 暗号化ボールトに保管します。すべての送金リクエストには決定論的な `Idempotency-Key` が付与されるため、通信リトライによる二重支払いは発生しません。",
            "**一括送金 CSV エクスポートと手動消込**：コンソールの「支払い」画面から Wise 一括送金用 CSV、PayPal MassPay CSV、または汎用会計 CSV を出力し、法人口座や決済管理画面へアップロードして送金完了後にバッチを決済済みに更新すると、`ProgramLedgerDO` 上の残高が `locked -> paid` に遷移します。",
            "**税務ゲートと 24% 予備源泉徴収（Backup Withholding）**：支払い実行前に確認済みの W-9 / W-8BEN / EU DAC7 プロファイル提出を必須化でき、対象パートナーには 24% の米国 IRS バックアップ源泉徴収を専用勘定へ自動計上し、年末には 1099-NEC（2026 年以降の OBBBA $2,000 基準対応）および DAC7 調書を出力できます。",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "セルフホスト版リモート MCP サーバー（`/v1/mcp`）・OpenAPI 3.1・閉域 AI ドキュメント",
      shortTitle: "セルフホスト MCP & AI",
      summary:
        "すべてのセルフホスト版 OpenFiliate Worker には、自社ドメイン上でそのまま使える完全版 MCP v2.2 サーバー（`2025-11-25`）、OpenAPI 3.1 仕様書、および多言語対応 `llms.txt` / `.md` エンドポイントが標準搭載されています。",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "Claude Code・Cursor・Antigravity をセルフホスト Worker に接続する",
          paragraphs: [
            "AI / MCP ゲートウェイをエンタープライズ向け高額プランに限定する一般的な SaaS とは異なり、`@openfiliate/api-engine` は全 28 ツールを備えた Streamable HTTP MCP v2.2 サーバー（`POST /v1/mcp` および `/mcp`）、`skill://` Skills-over-MCP リソース、および SEP-1865 Program Pulse UI をセルフホスト Worker 内に直接組み込んでいます。",
            "`/app` 管理画面で必要なスコープ（例：`programs:read`、`affiliates:read`、`conversions:read`、`ledger:read`）に絞った `of_sk_live_...` API キーを発行し、MCP クライアントの接続先に `{{API_ORIGIN}}/v1/mcp` を指定してください：",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Day-2 運用：D1 Time-Travel バックアップ・台帳監査・無停止アップグレード",
      shortTitle: "バックアップと安全な更新",
      summary:
        "Cloudflare D1 Time Travel によるポイントインタイム復旧、暗号学的チェックサム付き JSON スナップショット、台帳不変条件の監査、およびゼロダウンタイム Worker 更新手順を解説します。",
      sections: {
        "backups-and-pitr": {
          heading: "自動 D1 Time Travel とポータブルなチェックサム付きスナップショット",
          paragraphs: [
            "財務・アトリビューションデータの保護には、インフラ層の SQLite ポイントインタイムリカバリ（PITR）と、アプリケーション層のポータブルなスナップショットという 2 つの補完的なバックアップ層が推奨されます：",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "ゼロダウンタイム・アップグレード手順チェックリスト",
          paragraphs: [
            "`@openfiliate/db` のデータベースマイグレーションは厳密に追記型かつ冪等（`CREATE TABLE IF NOT EXISTS` ＋ カラム存在チェック）に設計されており、Durable Object クラスも Worker コードの再デプロイを跨いで内蔵 SQLite の状態をそのまま維持します：",
          ],
          steps: [
            "メジャー／マイナーバージョンを更新する前に、ポータブルスナップショット（`create-openfiliate export`）と SQL ダンプ（`wrangler d1 export`）を取得します。",
            "最新のリリース用タグを取得（`git fetch --tags && git checkout vX.Y.Z`）し、`pnpm install && pnpm typecheck && pnpm test` を実行して検証します。",
            "`wrangler.jsonc` 内の既存の `migrations[].new_sqlite_classes` エントリは絶対に削除・改名しないでください。リリースノートで新しい Durable Object クラスの追加が明記されている場合のみ、新しい `tag` を末尾に追記します。",
            "`npx cf deploy --mode production` または `npx wrangler deploy` でデプロイ後、MCP の `audit_program_ledger` ツール（または `GET /v1/programs/:id/ledger/audit`）を実行し、全プログラムで `balanced: true` が返ることを確認します。",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "ローカル開発・500 ライフサイクル台帳ファジング・カスタムコネクタ開発",
      shortTitle: "ローカル開発と機能拡張",
      summary:
        "Node.js 標準 SQLite と Vitest を用いた完全オフラインでの OpenFiliate モノレポ実行、独自決済 Webhook パーサーの実装、OKLCH テーマや 10 言語辞書のカスタマイズ方法を解説します。",
      sections: {
        "running-tests-and-dev": {
          heading: "モノレポのローカル実行とプロパティベース台帳ファジングテスト",
          paragraphs: [
            "OpenFiliate のテストスイートは、Node.js ネイティブの `node:sqlite`（`DatabaseSync(\":memory:\")`）で D1 をエミュレートしつつ本物の `ProgramLedgerDO` と `CouponCoordinatorDO` を駆動するため、外部ネットワーク依存ゼロかつ 2 秒未満で完了します：",
          ],
        },
        "extending-openfiliate": {
          heading: "カスタム決済パーサーの追加とローカライズ辞書のオーバーライド",
          paragraphs: [
            "`@openfiliate/integrations` はすべての決済プロバイダを単一の判別可能なユニオン型（`NormalizedBillingEvent`：`payment_succeeded` | `refund_or_dispute` | `ignored`）へ正規化するため、社内独自の課金システムを追加する場合も台帳ロジックや報酬計算に一切手を触れず、約 30 行の純粋な TypeScript で実装できます。UI 文言の調整については、フロントエンドを再ビルドすることなく「コンソール -> プログラム設定 -> ローカライズ」（`i18n_overrides_json`）から言語別の JSON オーバーライドをアップロードできます。",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "コントリビューションガイド・台帳不変条件・脆弱性報告ポリシー（`SECURITY.md`）",
      shortTitle: "開発参加とセキュリティ報告",
      summary:
        "Pull Request のエンジニアリング基準、妥協の許されない財務・暗号処理の不変条件（インバリアント）、および責任ある脆弱性開示プロセスについて定めています。",
      callouts: [
        {
          title: "責任あるセキュリティ脆弱性の報告",
          body: "認証バイパス、SSRF、Webhook 署名偽造、または台帳会計に関する脆弱性を公開の GitHub Issues に投稿しないでください。セキュリティ上の発見は非公開で security@openfiliate.com までご連絡ください（24 時間以内に受領確認いたします）。",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "コントリビューターが厳守すべき 5 つの財務・セキュリティ不変条件",
          paragraphs: [
            "`@openfiliate/core`、`@openfiliate/durable-objects`、`@openfiliate/integrations`、または `@openfiliate/api-engine` を変更するすべての Pull Request は、CI で検証される以下の 5 つの不変条件を満たす必要があります：",
          ],
          bullets: [
            "**整数最小通貨単位の徹底**：金額計算に IEEE-754 浮動小数点演算を絶対に使用せず、`roundHalfToEven` による銀行丸めと `fxRateMicros` 整数スケーリングを使用すること。",
            "**貸借一致する複式簿記仕訳**：`ProgramLedgerDO` の全トランザクションは `SUM(debits) === SUM(credits)` を満たし、`pending`、`payable`、`locked` の各サブ残高を決してマイナスにしないこと。",
            "**生バイト列に対する定数時間 Webhook 検証**：JSON パースを行う前に、必ず `request.arrayBuffer()` の正確なバイト列に対して定数時間ダイジェスト比較を用いて HMAC / RSA / ECDSA 署名を検証すること。",
            "**RFC 6890 準拠の SSRF 防御**：送信 Webhook の配信先 URL は必ず `isSafePublicHttpUrl` で検証すること（ループバック、RFC 1918 プライベート IP、リンクローカル `169.254.169.254`、IPv4 マップド IPv6、NAT64 `64:ff9b::/96`、Teredo をブロック）。",
            "**10 言語キーの完全同期**：`en.json` に UI 文字列を追加する場合は、全 10 ロケール辞書（`zh-CN`、`zh-TW`、`ja`、`ko`、`es`、`fr`、`de`、`pt-BR`、`ar`）すべてに同時に追加すること。",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "セルフホスト OSS 版と OpenFiliate Cloud 間のロスレス双方向移行",
      shortTitle: "OSS ↔ Cloud データ移行",
      summary:
        "SHA-256 チェックサム検証付きバンドルを用いて、紹介リンク切れやクリエイター残高の欠損を一切起こすことなく、数分でセルフホスト OSS 版から OpenFiliate Cloud へ移行（またはエクスポート）できます。",
      sections: {
        "export-and-import-cloud": {
          heading: "`create-openfiliate` の 2 コマンドによる検証付きマイグレーション",
          paragraphs: [
            "まずはセルフホスト OSS 版で運用を開始し、将来的に請求書一本化による一括送金、Stripe・Shopify アプリ、または公開クリエイターマーケットプレイスの利用が必要になった場合も、クリエイターの `referral_handle` やプロモコード `code` を 1 文字も変更することなく無損失で移行できます：",
          ],
          bullets: [
            "**インポート時の厳格なセキュリティ境界**：OpenFiliate Cloud はバンドルの SHA-256 `checksum` を検証し、プログラム、パートナー、紹介スラッグ、クーポンコード、および台帳の期首残高を冪等にインポートする一方、生の `password_hash` フィールドは意図的に破棄するため、インポートされたレコードがグローバルな Creator Passport を乗っ取ることは不可能です。",
            "**ダウンタイムゼロでのリンク切り替え**：サンドボックスおよび本番モードでインポート先ワークスペースの動作を確認した後、計測・短縮リンク用カスタムドメインの CNAME（`affiliates.yourdomain.com` -> `cname.openfiliate.com`）を切り替えるだけで無停止移行が完了します。",
          ],
        },
      },
    },
  },
};
