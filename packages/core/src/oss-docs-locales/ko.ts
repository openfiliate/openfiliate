import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const KO_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "클라우드 플랫폼",
    editionOssLabel: "셀프 호스팅 (소스 공개)",
    ossHeroBadge: "소스 공개 · ELv2 + MIT SDK",
    ossHeroHeading: "자체 Cloudflare 엣지에 OpenFiliate를 직접 셀프 호스팅하세요.",
    ossHeroBody:
      "단일 브랜드 셀프 호스팅을 위한 아키텍처, Wrangler / cf 배포, Day-1 보안 강화, BYOK 정산, D1 Time-Travel 백업 및 에어갭 MCP 문서를 제공합니다.",
    ossAiPromptTitle: "원클릭 셀프 호스팅 DevOps AI 에이전트 프롬프트",
    ossAiPromptSubtitle:
      "Claude Code, Cursor 또는 Antigravity가 셀프 호스팅 OpenFiliate Worker를 처음부터 끝까지 프로비저닝하고 배포할 수 있도록 완전한 인프라 및 보안 강화 프롬프트를 생성하세요.",
    ossDeployTargetLabel: "셀프 호스팅 배포 워크플로",
    ossRepoLinkLabel: "GitHub 저장소 및 MIT SDK",
  },
  categories: {
    "oss-overview": "오픈소스 및 아키텍처",
    "oss-deploy": "배포 및 보안 강화",
    "oss-operations": "Day-2 운영, 정산 및 AI",
    "oss-community": "개발, 보안 및 마이그레이션",
  },
  guides: {
    "oss-quickstart": {
      title: "5분 셀프 호스팅 빠른 시작 (CLI 및 Cloudflare Workers)",
      shortTitle: "셀프 호스팅 빠른 시작",
      summary:
        "5분 이내에 Cloudflare Workers, D1, SQLite Durable Objects 및 Workflows 기반의 단일 테넌트 OpenFiliate 인스턴스를 부트스트랩하고 검증한 뒤 배포하세요.",
      callouts: [
        {
          title: "셀프 호스팅 모드에서는 인위적인 기능 제한 없음",
          body: "OpenFiliate 셀프 호스팅 에디션은 자체 Cloudflare 계정에서 실행되며, 자사 브랜드의 제품과 스토어프론트에 대해 전환 한도 없음, 파트너 수 제한 없음, 플랫폼 정산 수수료 0%를 제공합니다.",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. 사전 요구 사항 및 환경 진단(Doctor)",
          paragraphs: [
            "OpenFiliate 셀프 호스팅 에디션은 관리해야 할 Docker 컨테이너, Postgres 서버, Redis 클러스터 없이 Cloudflare 개발자 플랫폼에서 네이티브로 실행됩니다. 배포 전에 **Node.js >= 22.18**, **pnpm >= 10**, 그리고 Workers Paid 플랜(SQLite Durable Objects 및 Queues 사용을 위한 월 $5 기본 요금제)이 활성화된 Cloudflare 계정이 준비되어 있는지 확인하세요.",
            "`create-openfiliate`에 내장된 환경 진단 도구를 실행하여 로컬 Node.js 런타임과 Cloudflare CLI(`cf` 또는 `wrangler`) 자격 증명을 검증하세요:",
          ],
        },
        "provision-and-deploy": {
          heading: "2. D1 프로비저닝, 시크릿 설정 및 엣지 배포",
          paragraphs: [
            "OpenFiliate는 최초 부팅 시 D1의 모든 관계형 테이블을 자동으로 초기화(`autoInitSchema: true`)하고, Worker 마이그레이션 태그를 통해 SQLite 기반 `ProgramLedgerDO`, `CouponCoordinatorDO`, `LiveStreamDO` Durable Objects를 프로비저닝합니다.",
          ],
          steps: [
            "D1 데이터베이스(`npx wrangler d1 create my-affiliates-db`), R2 버킷(`my-affiliates-assets`), Queue(`my-affiliates-events`)를 생성한 다음 `database_id`를 `wrangler.jsonc`에 붙여넣으세요(또는 `cloudflare.config.ts`와 `cf deploy`를 사용하여 리소스를 자동 바인딩하세요).",
            "엔트로피가 높은 프로덕션용 `SIGNING_SECRET`(32자 이상)을 설정하세요. `cf` 사용 시: `apps/self-host/.env.production`(Git 무시 대상)에 `SIGNING_SECRET=...`을 넣고 `npx cf deploy --secrets-file .env.production`으로 배포하면 시크릿이 셸 기록에 남지 않습니다. Wrangler 사용 시: `npx wrangler secret put SIGNING_SECRET`(값을 입력하라는 메시지가 표시됩니다).",
            "선택 사항: 배포 전에 `OF_PUBLIC_ORIGIN`을 공개 주소로 설정하세요(예: `OF_PUBLIC_ORIGIN=https://partners.example.com`). 대기 중인 신청과 검토 보류된 판매를 알리는 일일 알림 이메일이 버튼에 이 주소를 사용하며, 설정하지 않으면 링크 없이 발송됩니다.",
            "저장소 루트에서 `pnpm run deploy`로 배포하세요(그냥 `pnpm deploy`는 pnpm 내장 명령이며 이 스크립트가 아닙니다). 또는 `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`을 사용하세요.",
            "설정 토큰을 준비하세요. 첫 번째 소유자가 생기기 전까지 공개 호스트명에서 가입하려면 본인만 아는 토큰이 필요합니다. 직접 `SETUP_TOKEN`을 설정하거나(`.env.production`에 추가하거나 `npx wrangler secret put SETUP_TOKEN`) 서명 시크릿에서 도출하세요: `SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`. `localhost`에서는 토큰을 묻지 않습니다.",
            "`https://your-worker.workers.dev/auth/signup`을 열어 최초 `owner` 관리자 계정을 생성하고, 첫 번째 프로그램(`prg_...`)을 만든 뒤 `of_pk_live_...` 및 `of_sk_live_...` 키를 발급하세요.",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "오픈소스 vs. 클라우드 기능 매트릭스 및 라이선스 (ELv2 + MIT)",
      shortTitle: "에디션 비교 및 라이선스",
      summary:
        "OpenFiliate 셀프 호스팅과 OpenFiliate Cloud에 포함된 기능을 투명하게 비교하고, ELv2 서버 라이선스 및 MIT SDK 라이선스 작동 방식을 설명합니다.",
      callouts: [
        {
          title: "셀프 호스팅 vs. OpenFiliate Cloud 선택 기준",
          body: "엄격한 데이터 레지던시 규정으로 인해 모든 D1 행과 Durable Object 원장이 자체 Cloudflare 계정 내부에 상주해야 한다면 셀프 호스팅을 선택하세요. Stripe·Shopify 앱, 통합 단일 인보이스 정산, Cloudflare for SaaS 커스텀 도메인, 그리고 Day-2 유지보수 제로를 원한다면 OpenFiliate Cloud를 선택하세요.",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "기능별 상세 비교 매트릭스",
          paragraphs: [
            "OpenFiliate는 셀프 호스팅 에디션에서 핵심 어트리뷰션, 부정 행위 방지, 복식부기 회계 기능을 절대 제한하지 않습니다. 에디션 간 차이는 단일 테넌트 자체 운영과 멀티 테넌트 매니지드 네트워크 인프라의 구조적 차이를 반영합니다:",
          ],
          table: {
            headers: ["기능", "오픈소스 셀프 호스팅 (`openfiliate`)", "OpenFiliate Cloud (`openfiliate.com`)"],
            rows: [
              ["퍼스트파티 웹 트래킹 (`of.js` < 4 KB) 및 Safari ITP 미들웨어", "✅ 기본 포함 (클릭 수 무제한)", "✅ 기본 포함 (클릭 초과 요금 $0)"],
              ["웹 및 모바일 크리에이터 프로모션 코드 (`StoreKit 2`, `Play Billing`, `RevenueCat`)", "✅ 기본 포함 (15%/30% 스토어 수수료 차감 순액 계산)", "✅ 기본 포함"],
              ["직렬화된 복식부기 원장 (`ProgramLedgerDO`) 및 원자적 쿠폰 한도 제어", "✅ 기본 포함", "✅ 기본 포함 (격리된 테넌트 셀)"],
              ["공식 SDK 13종 + 트래킹 스크립트 (TS, React Native, Python, Go, PHP, Ruby, Java, C#, Rust, Swift, Kotlin, Flutter)", "✅ MIT 라이선스 (동일한 `baseUrl` 재정의 지원)", "✅ MIT 라이선스"],
              ["원격 MCP v2.2 (`/v1/mcp`), OpenAPI 3.1 및 `llms.txt`", "✅ 자체 도메인에서 기본 포함", "✅ 기본 포함 + 호스팅형 OAuth 2.1 DCR"],
              ["W-9 / W-8BEN / DAC7 AES-256-GCM 세무 금고 및 1099-NEC 내보내기", "✅ 기본 포함", "✅ 기본 포함 + 브랜드 간 재사용"],
              ["파트너 정산 지급", "BYOK 직접 API (Stripe/Wise/PayPal/USDC) + 대량 지급 CSV", "BYOK 직접 지급 (수수료 $0) + 통합 단일 인보이스 정산"],
              ["결제 및 RevOps 연동", "서명된 웹훅 (`whsec_...`) 및 API 키", "Stripe 앱, Shopify 앱, WordPress 플러그인도 제공 (Cloud 콘솔에서 연결, 스토어 등록 심사 중)"],
              ["커스텀 도메인 및 화이트라벨 SSL", "자체 Cloudflare Zone / Worker 라우트에서 직접 구성", "자동화된 Cloudflare for SaaS CNAME + 커스텀 SPF/DKIM 발신 도메인"],
              ["크리에이터 패스포트 및 공개 파트너 마켓플레이스", "배포당 단일 브랜드 `/portal` 제공", "브랜드 통합 크리에이터 패스포트 (`/passport`) 및 검증된 EPC 마켓플레이스"],
              ["백업, 업그레이드 및 SLA", "Wrangler D1 Time-Travel로 자체 관리", "무중단 관리형 업그레이드, 99.99% 가동률 보장은 Enterprise 계약에서만 제공"],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "ELv2 서버 라이선스 및 MIT SDK 라이선스",
          paragraphs: [
            "OpenFiliate 서버 엔진(`packages/*`, `apps/self-host` 및 `sdks/` 외부의 모든 코드)은 수정되지 않은 표준 **Elastic License 2.0 (ELv2)** 라이선스를 따릅니다:",
          ],
          bullets: [
            "**허용됨 (로열티 프리)**: OpenFiliate를 자유롭게 사용, 복제, 수정, 배포 및 셀프 호스팅하는 행위.",
            "**허용되지 않음**: OpenFiliate 기능의 상당 부분을 이용할 수 있는 호스팅형 또는 관리형 서비스로 제3자에게 제공하는 행위, 라이선스 키 기능을 우회하는 행위, 라이선스 또는 저작권 고지를 제거하는 행위.",
            "**`sdks/*`의 MIT 라이선스**: `sdks/` 하위의 모든 것, 즉 13개 SDK와 트래킹 스크립트(`@openfiliate/tracking-script`, `@openfiliate/sdk-web`, `@openfiliate/sdk-server`, `@openfiliate/sdk-mobile`, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin, Flutter)는 **MIT 라이선스**(`sdks/LICENSE`)로 배포되므로 독점 상용 앱을 포함한 모든 앱에 번들링하여 배포할 수 있습니다.",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "셀프 호스팅 아키텍처: Workers, D1, SQLite Durable Objects 및 Workflows",
      shortTitle: "시스템 아키텍처",
      summary:
        "OpenFiliate가 Cloudflare Workers, D1 관계형 스토리지, 단일 스레드 SQLite Durable Objects 및 내구성 Workflows를 결합해 경쟁 조건(Race Condition)과 컨테이너 복잡성을 제거하는 방법을 살펴봅니다.",
      sections: {
        "package-layering": {
          heading: "깔끔한 헥사고날 패키지 계층 구조 (`openfiliate/`)",
          paragraphs: [
            "`openfiliate` 저장소는 순수 재무 및 어트리뷰션 연산이 HTTP나 데이터베이스 전역 상태에 절대 의존하지 않도록 엄격한 의존성 역전(Dependency-Inverted) TypeScript 모노레포로 설계되어 있습니다:",
          ],
          table: {
            headers: ["워크스페이스 패키지", "역할 및 책임"],
            rows: [
              ["`@openfiliate/core`", "무입출력(Zero-IO) 도메인 커널: 은행가 반올림(Banker's rounding), FX 마이크로 단위, 10가지 규칙 어트리뷰션 매트릭스, 부정 탐지 휴리스틱, OKLCH 대비 토큰, AES-256-GCM / HMAC 암호화, 10개 언어 i18n, OpenAPI 3.1."],
              ["`@openfiliate/db`", "멱등성 D1 SQLite 스키마 마이그레이션(`applyDataPlaneSchema`) 및 타입 안전 행 모델."],
              ["`@openfiliate/durable-objects`", "`ProgramLedgerDO`(직렬화된 복식부기 원장 + 트랜잭션 아웃박스), `CouponCoordinatorDO`(원자적 `max_redemptions` 한도 게이트), `LiveStreamDO`(WebSocket 실시간 이벤트)."],
              ["`@openfiliate/integrations`", "Stripe, Shopify, Apple V2 JWS(`x5c`), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy, WooCommerce용 암호화 웹훅 검증기 및 정규화기."],
              ["`@openfiliate/auth`", "PBKDF2-SHA256 / Better Auth 세션 관리, 범위가 지정된 `of_pk_` / `of_sk_` API 키, 6단계 RBAC 역할(`owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`)."],
              ["`@openfiliate/api-engine`", "Hono HTTP 라우터, BYOK 정산 배치 실행기(`executeMerchantByokBatch`), Streamable HTTP 원격 MCP v2.2 서버."],
              ["`@openfiliate/ui` & `@openfiliate/web-app`", "공유 React 19 + TanStack Router 머천트 콘솔(`/app`), 파트너 포털(`/portal`), 문서 허브(`/docs`) 및 SSR 폴백."],
              ["`apps/self-host`", "D1, R2, KV, Queues, 3개의 Durable Objects 및 4개의 Cloudflare Workflows를 바인딩하는 단일 테넌트 Cloudflare Worker 엔트리포인트."],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "SQLite Durable Objects가 마이너스 잔액 경쟁 조건을 원천 차단하는 원리",
          paragraphs: [
            "Postgres나 MySQL 위에서 동작하는 기존 셀프 호스팅 어필리에이트 앱은 동시 웹훅, 환불, 출금 요청이 충돌할 때 고전적인 `SELECT SUM(...) -> INSERT payout` 경쟁 조건(Race Condition)에 취약합니다.",
            "OpenFiliate에서는 프로그램의 모든 재무 상태 변경이 `programId`를 키로 하는 단일 스레드 **`ProgramLedgerDO`** 인스턴스를 통과합니다. Durable Object의 내장 SQLite 스토리지 내부에서 OpenFiliate는 `SUM(debits) === SUM(credits)` 불변성과 음수 방지 서브 원장 하한선 가드(`pending`, `payable`, `locked`)를 원자적으로 강제하며, 아웃박스 레코드를 기록해 빠른 다중 파트너 SQL 리포팅을 위해 D1(`DB`)으로 멱등성 있게 플러시합니다.",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Cloudflare 프로덕션 배포 (`cf` CLI 및 `wrangler.jsonc`)",
      shortTitle: "Cloudflare 배포",
      summary:
        "`cloudflare.config.ts`(`cf deploy`) 또는 `wrangler.jsonc`(`wrangler deploy`)를 사용해 D1, R2, Queues, Workflows 및 커스텀 도메인을 포함한 프로덕션 환경을 단계별로 배포합니다.",
      sections: {
        "bindings-reference": {
          heading: "필수 및 선택 Cloudflare 바인딩",
          paragraphs: [
            "OpenFiliate `SelfHostEnv`(`apps/self-host/src/index.ts`)는 점진적 기능 확장을 지원합니다. 핵심 어트리뷰션, 포털, 콘솔 및 원장은 `DB`, `COUPON_DO`, `LEDGER_DO`, `LIVE_DO`, `SIGNING_SECRET`만으로도 완전히 동작하며, Queues, Workflows, KV, R2를 연결하면 백그라운드 자동화 및 크리에이티브 에셋 호스팅이 활성화됩니다:",
          ],
          table: {
            headers: ["바인딩", "유형", "필수 여부", "용도"],
            rows: [
              ["`DB`", "D1 데이터베이스", "필수", "프로그램, 파트너, 클릭, 전환, 세무 프로필 및 원장 프로젝션을 저장하는 기본 관계형 스토리지."],
              ["`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`", "SQLite Durable Objects", "필수", "직렬화된 복식부기 회계, 원자적 쿠폰 사용 한도 제한, 실시간 SSE/WebSocket 브로드캐스트."],
              ["`ASSETS`", "Workers 정적 에셋", "권장", "컴파일된 React 19 SPA(`/app`, `/portal`, `/docs`) 제공. 바인딩되지 않은 경우 깔끔하게 SSR HTML로 폴백."],
              ["`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`", "Cloudflare Workflows", "권장", "보류 기간 만기 전환, 정산 내보내기, 파트너 온보딩, 웹훅 재시도를 위한 내구성 다단계 실행."],
              ["`EVENTS_QUEUE`", "Cloudflare Queue", "선택", "데드레터 큐(`*-dlq`) 보호 기능이 포함된 비동기 클릭/웹훅 수집 버퍼."],
              ["`ASSETS_R2` & `CACHE_KV`", "R2 버킷 및 KV", "선택", "미디어 킷 크리에이티브 파일 저장소 및 저지연 단축 링크 / 설정 엣지 캐싱."],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "배포 실행 및 퍼스트파티 커스텀 도메인 연결",
          paragraphs: [
            "Safari ITP / Firefox ETP 환경에서 쿠키 유지 기간을 극대화하고 광고 차단기 간섭을 방지하려면 셀프 호스팅 Worker를 자사 기본 도메인의 서브도메인(예: `affiliates.yourdomain.com` 또는 `partners.yourdomain.com`)에 바인딩하세요:",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "환경 변수, 시크릿 및 Day-1 보안 강화",
      shortTitle: "시크릿 및 보안 강화",
      summary:
        "셀프 호스팅 인스턴스를 퍼블릭 인터넷 트래픽에 노출하기 전에 반드시 확인해야 할 SelfHostEnv 변수 전체 레퍼런스와 프로덕션 필수 보안 체크리스트입니다.",
      callouts: [
        {
          title: "절대 플레이스홀더 SIGNING_SECRET으로 배포하지 마세요",
          body: "SIGNING_SECRET은 머천트/파트너 JWT와 클라이언트 전환 토큰에 서명하며, 암호화된 W-9/W-8BEN 납세자 번호(TIN) 및 BYOK 정산 자격 증명을 위한 AES-256-GCM 키를 파생합니다. OpenFiliate 프로덕션 런타임은 퍼블릭 오리진에서 취약하거나 기본값인 플레이스홀더 시크릿을 거부합니다.",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "전체 `SelfHostEnv` 시크릿 및 변수 레퍼런스",
          paragraphs: [
            "시크릿은 설정 파일에 넣지 마세요. `cf`에서는 Git 무시 대상인 `.env.production`에 적고 `cf deploy --secrets-file .env.production`으로 전달하며, Wrangler에서는 `wrangler secret put`을 사용합니다. `cloudflare.config.ts`나 `wrangler.jsonc`의 `vars`에 시크릿을 커밋하지 마세요:",
          ],
          table: {
            headers: ["변수 / 시크릿", "필수 여부", "설명"],
            rows: [
              ["`SIGNING_SECRET`", "필수 (Secret)", "HMAC 세션 토큰 및 AES-256-GCM 금고 암호화에 사용되는 32바이트 이상의 난수 시크릿(`openssl rand -hex 32`)."],
              ["`SETUP_TOKEN`", "선택 (Secret)", "공개 호스트명에서 첫 `owner`를 만들 때 필요한 일회용 토큰입니다. 설정하지 않으면 `SIGNING_SECRET`에서 도출됩니다(빠른 시작 참고). 소유자가 생긴 후에는 효과가 없습니다."],
              ["`OF_PUBLIC_ORIGIN`", "선택 (Text)", "공개 주소(예: `https://partners.yourdomain.com`). 일일 알림 이메일(대기 중인 신청, 보류된 판매)의 버튼에 사용됩니다. `cf deploy`를 실행하는 환경에서 설정하세요."],
              ["`BRAND_NAME`", "선택 (Text)", "기본 워크스페이스 및 포털 표시 제목 (기본값: `\"OpenFiliate Self-Hosted\"`)."],
              ["`RESEND_API_KEY`", "선택 (Secret)", "실시간 파트너 승인, 커미션 및 정산 이메일 발송을 위한 Resend(또는 Resend 호환 HTTP API) Bearer 키."],
              ["`EMAIL_FROM`", "선택 (Text)", "검증된 발신자 주소, 예: `\"Acme Partners <partners@yourdomain.com>\"`."],
              ["`EMAIL_API_BASE`", "선택 (Text)", "커스텀 Resend 호환 엔드포인트 (기본값: `https://api.resend.com`)."],
              ["`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`", "선택 (Text)", "로컬/샌드박스 목(Mock) 서버를 대상으로 테스트할 때만 업스트림 정산 API 오리진을 재정의합니다."],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "필수 6단계 프로덕션 보안 강화 체크리스트",
          paragraphs: [
            "외부 파트너를 초대하기 전에 아래 6가지 보안 통제 항목을 모두 검증하세요:",
          ],
          steps: [
            "`SIGNING_SECRET`을 최소 256비트 암호화 엔트로피(`of_sec_` + 64자리 16진수 문자)로 교체하고 팀 비밀번호 관리자에 오프라인 백업을 보관하세요(이후 교체 시 활성 세션이 무효화되며 암호화된 BYOK 키를 다시 저장해야 합니다).",
            "`Secure; HttpOnly; SameSite=Lax` 세션 쿠키와 HSTS가 강제되도록 Cloudflare TLS 1.2+ 뒤에서 오직 HTTPS로만 서비스하세요.",
            "내장된 애플리케이션 레벨 스로틀링을 보완하기 위해 `/api/auth/*`, `/portal/api/auth/*`, `/v1/sdk/coupons/redeem` 경로에 Cloudflare WAF 속도 제한(예: IP당 분당 60회 요청)을 활성화하세요.",
            "특정 RBAC 권한으로 범위가 제한된 최소 권한 `of_sk_live_...` API 키를 발급하세요(결제 백엔드에는 `conversions:write`, 읽기 전용 BI/MCP 클라이언트에는 `programs:read` + `conversions:read`) — 애플리케이션 서버에서 와일드카드 `*` 키를 절대 사용하지 마세요.",
            "Google Play RTDN 엔드포인트에 `oidc:<service-account-email>`을 구성하고, 모든 Stripe, Shopify, Paddle, Polar 웹훅 라우트에서 `whsec_...` 시크릿을 검증하세요.",
            "`apps/self-host/src/index.ts`의 인그레스 헤더 제거 로직을 그대로 유지하세요 — 외부 요청에서 신뢰할 수 없는 `X-OpenFiliate-Edge-Verified` 및 `X-OpenFiliate-Restricted-Program` 헤더를 제거합니다.",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "14개 전체 SDK, Stripe 및 모바일 IAP 웹훅을 셀프 호스팅 인스턴스에 연결하기",
      shortTitle: "SDK 및 웹훅 설정",
      summary:
        "모든 OpenFiliate SDK와 웹훅 파서는 호스트에 100% 독립적입니다 — 단일 baseUrl 또는 data-endpoint 속성만 재정의하면 셀프 호스팅 Worker로 트래픽이 라우팅됩니다.",
      sections: {
        "sdk-baseurl-override": {
          heading: "웹, 백엔드 및 모바일 SDK 전반의 통합 `baseUrl` 설정",
          paragraphs: [
            "애플리케이션 코드는 OpenFiliate 셀프 호스팅과 OpenFiliate Cloud 간에 100% 동일하게 유지되며, 엔드포인트 오리진(`{{API_ORIGIN}}`)만 변경됩니다:",
          ],
        },
        "inbound-webhook-routes": {
          heading: "셀프 호스팅 인바운드 결제 및 앱 스토어 웹훅 엔드포인트",
          paragraphs: [
            "각 결제 대행사 또는 앱 스토어 대시보드에 셀프 호스팅 웹훅 URL을 등록하고, `/app`의 프로그램 설정에 일치하는 서명 시크릿을 저장하세요:",
          ],
          table: {
            headers: ["제공업체", "셀프 호스팅 웹훅 URL", "서명 검증 방식"],
            rows: [
              ["Stripe Billing", "`{{API_ORIGIN}}/v1/ingest/stripe/:token`", "`Stripe-Signature` (`t=...,v1=...` 원시 바이트 HMAC-SHA256)"],
              ["Shopify", "`{{API_ORIGIN}}/v1/ingest/shopify/:token`", "`X-Shopify-Hmac-Sha256` (base64 HMAC-SHA256; `gift_card: true` 품목 제외)"],
              ["Paddle Billing v2", "`{{API_ORIGIN}}/v1/ingest/paddle/:token`", "`Paddle-Signature` (`ts=...;h1=...` HMAC-SHA256)"],
              ["Polar.sh / Lemon Squeezy", "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`", "Standard Webhooks / `X-Signature` HMAC-SHA256"],
              ["Apple App Store V2", "`{{API_ORIGIN}}/v1/ingest/apple/:token`", "Apple Root G3 X.509 `x5c` 인증서 체인 + ES256 JWS (`signedPayload`)"],
              ["Google Play RTDN", "`{{API_ORIGIN}}/v1/ingest/google_play/:token`", "Google Cloud Pub/Sub RS256 OIDC JWT (`oidc:<service-account>`)"],
              ["RevenueCat / Adapty", "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`", "상수 시간 `Authorization: Bearer <secret>` + `SANDBOX` 격리"],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "복식부기 원장 운영, BYOK 직접 정산 및 세무 금고 관리",
      shortTitle: "원장, BYOK 및 세무 운영",
      summary:
        "보류 기간 만기 크론을 관리하고, Stripe Connect, Wise, PayPal 또는 USDC를 통한 BYOK 직접 정산을 실행하며, 대량 지급 CSV를 내보내고 W-9/W-8BEN/DAC7 서식을 검증하세요.",
      sections: {
        "maturation-and-workflows": {
          heading: "매시간 만기 처리 크론 및 내구성 Workflows",
          paragraphs: [
            "셀프 호스팅 Worker의 매시간 크론 트리거(`0 * * * *`)는 환불 보류 기간(`holdDays`, 기본값 30일)이 경과한 대기 중 커미션을 스캔하고, 부정 행위 상태를 재확인한 뒤 `ProgramLedgerDO` 내부에서 자금을 `pending -> payable` 상태로 전환하며 자동 VIP 등급 승급을 평가합니다.",
            "인증된 REST 호출을 통해 언제든지 원하는 워크플로를 온디맨드로 직접 실행할 수도 있습니다:",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "BYOK 직접 지급 레일 vs. 대량 지급 CSV 정산",
          paragraphs: [
            "셀프 호스팅 배포는 플랫폼 수수료 0%의 두 가지 정산 지급 워크플로를 지원합니다:",
          ],
          bullets: [
            "**자동화된 BYOK 직접 API (`executeMerchantByokBatch`)**: 자체 Stripe 제한 키(`rk_live_...`; Connect 계정·계정 링크·이체 쓰기, 잔액 읽기), Wise API 토큰 + RSA 웹훅 키, PayPal Payouts OAuth 클라이언트/시크릿, Circle USDC 키 또는 커스텀 서명 재무 웹훅을 AES-256-GCM 암호화 제공업체 금고에 저장하세요. 모든 이체는 결정론적 `Idempotency-Key`를 전송하므로 네트워크 재시도 시에도 절대 이중 지급이 발생하지 않습니다.",
            "**대량 지급 CSV 내보내기 및 수동 대사(Reconciliation)**: 콘솔 -> 정산(Payouts)에서 Wise 배치 CSV, PayPal MassPay CSV 또는 범용 회계 CSV 파일을 생성하여 은행/결제 포털에 업로드한 뒤, 배치를 정산 완료로 표시하여 `ProgramLedgerDO`의 상태를 `locked -> paid`로 전환합니다.",
            "**세무 게이트 및 24% 예비 원천징수**: 정산 지급 전 검증된 W-9 / W-8BEN / EU DAC7 프로필을 필수로 요구하고, 필요한 경우 24% IRS 예비 원천징수 세액을 전용 원장 계정으로 자동 원천징수하며, 연말 1099-NEC(2026년 이후 OBBBA $2,000 기준) 및 DAC7 명세서를 내보냅니다.",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "셀프 호스팅 원격 MCP 서버 (`/v1/mcp`), OpenAPI 3.1 및 에어갭 AI 문서",
      shortTitle: "셀프 호스팅 MCP 및 AI",
      summary:
        "모든 셀프 호스팅 OpenFiliate Worker는 자체 오리진에서 완전한 MCP v2.2 서버(`2025-11-25`), OpenAPI 3.1 명세, 다국어 `llms.txt` / `.md` 엔드포인트를 기본 탑재하여 제공합니다.",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "Claude Code, Cursor 및 Antigravity를 셀프 호스팅 Worker에 연결하기",
          paragraphs: [
            "AI/MCP 게이트웨이를 엔터프라이즈 클라우드 요금제 전용으로 잠가 두는 일반 SaaS 도구와 달리, `@openfiliate/api-engine`은 24개 도구를 갖춘 완전한 Streamable HTTP MCP v2.2 서버(`POST /v1/mcp` 및 `/mcp`), `skill://` Skills-over-MCP 리소스, 그리고 SEP-1865 Program Pulse UI를 셀프 호스팅 Worker 내부에 직접 내장하고 있습니다.",
            "`/app`에서 범위가 지정된 `of_sk_live_...` API 키(예: `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`)를 발급하고 MCP 클라이언트를 `{{API_ORIGIN}}/v1/mcp`에 연결하세요:",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Day-2 운영: D1 Time-Travel 백업, 원장 감사 및 안전한 업그레이드",
      shortTitle: "백업 및 업그레이드",
      summary:
        "Cloudflare D1 Time Travel을 활용한 시점 복구(PITR), 암호화 검증 JSON 번들 스냅샷, 원장 불변성 감사 및 무중단 Worker 업그레이드 절차를 안내합니다.",
      sections: {
        "backups-and-pitr": {
          heading: "자동화된 D1 Time Travel 및 이식 가능한 체크섬 스냅샷",
          paragraphs: [
            "재무 어트리뷰션 데이터에는 인프라 수준의 SQLite 시점 복구(Point-in-Time Recovery)와 이식 가능한 애플리케이션 수준 스냅샷이라는 두 가지 상호 보완적인 백업 계층이 필요합니다:",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "무중단 업그레이드 체크리스트",
          paragraphs: [
            "`@openfiliate/db`의 OpenFiliate 데이터베이스 마이그레이션은 엄격하게 추가 전용(Additive)이자 멱등성(`CREATE TABLE IF NOT EXISTS` + 컬럼 존재 여부 확인)을 보장하며, Durable Object 클래스는 Worker 코드 재배포 간에도 내장 SQLite 상태를 그대로 보존합니다:",
          ],
          steps: [
            "메이저/마이너 버전을 업그레이드하기 전에 이식 가능한 스냅샷(`create-openfiliate export`)과 SQL 덤프(`wrangler d1 export`)를 생성하세요.",
            "최신 릴리스 태그를 가져온 뒤(`git fetch --tags && git checkout vX.Y.Z`), `pnpm install && pnpm typecheck && pnpm test`를 실행하세요.",
            "`wrangler.jsonc`의 기존 `migrations[].new_sqlite_classes` 항목을 절대 삭제하거나 이름을 변경하지 마세요 — 릴리스 노트에서 새로운 Durable Object 클래스 도입을 명시한 경우에만 새 마이그레이션 `tag`를 추가하세요.",
            "`npx cf deploy --mode production` 또는 `npx wrangler deploy`로 배포한 다음, MCP `audit_program_ledger` 도구(또는 `GET /v1/programs/:id/ledger/audit`)를 실행해 모든 프로그램에서 `balanced: true`임을 확인하세요.",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "로컬 개발, 500-라이프사이클 원장 퍼징(Fuzzing) 및 커스텀 커넥터",
      shortTitle: "로컬 개발 및 확장",
      summary:
        "Node.js SQLite 및 Vitest로 전체 OpenFiliate 모노레포를 오프라인에서 실행하고, 커스텀 결제 웹훅 파서를 작성하며, OKLCH 테마와 10개 언어 사전을 커스터마이징하세요.",
      sections: {
        "running-tests-and-dev": {
          heading: "모노레포 실행 및 속성 기반(Property-Based) 원장 퍼징 테스트",
          paragraphs: [
            "OpenFiliate 테스트 스위트는 Node의 네이티브 `node:sqlite`(`DatabaseSync(\":memory:\")`)로 D1을 에뮬레이션하고 실제 `ProgramLedgerDO` 및 `CouponCoordinatorDO` 실행을 결합하여 외부 네트워크 의존성 없이 2초 이내에 완료됩니다:",
          ],
        },
        "extending-openfiliate": {
          heading: "커스텀 결제 파서 및 다국어 오버라이드 추가하기",
          paragraphs: [
            "`@openfiliate/integrations`는 모든 결제 대행사를 단일 판별 유니온(`NormalizedBillingEvent`: `payment_succeeded` | `refund_or_dispute` | `ignored`)으로 정규화하므로, 원장이나 커미션 수학 로직을 건드리지 않고도 약 30줄의 순수 TypeScript 코드만으로 사내 결제 시스템을 추가할 수 있습니다. UI 다국어 커스터마이징의 경우 프론트엔드를 다시 빌드할 필요 없이 콘솔 -> 프로그램 설정 -> 로컬라이제이션(`i18n_overrides_json`)에서 로케일별 커스텀 JSON 오버라이드를 업로드하세요.",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "기여 가이드, 원장 불변성 및 보안 취약점 제보 정책 (`SECURITY.md`)",
      shortTitle: "기여 및 보안 정책",
      summary:
        "풀 리퀘스트 엔지니어링 표준, 타협할 수 없는 재무 및 암호화 불변성 원칙, 그리고 책임감 있는 보안 취약점 비공개 제보 절차를 안내합니다.",
      callouts: [
        {
          title: "책임감 있는 보안 취약점 제보",
          body: "인증, SSRF, 웹훅 위조 또는 원장 회계 취약점에 대해서는 절대 공개 GitHub Issue를 열지 마세요. 보안 취약점은 security@openfiliate.com으로 비공개 제보해 주시기 바랍니다(24시간 이내 접수 확인).",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "기여자를 위한 필수 재무 및 보안 불변성 원칙",
          paragraphs: [
            "`@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations` 또는 `@openfiliate/api-engine`을 수정하는 모든 풀 리퀘스트는 CI에서 검증되는 다음 5가지 불변성을 반드시 준수해야 합니다:",
          ],
          bullets: [
            "**정수 최소 통화 단위(Minor Units) 전용**: 통화 계산에 IEEE-754 부동소수점 연산을 절대 사용하지 마세요. `roundHalfToEven` 은행가 반올림과 `fxRateMicros` 정수 스케일링을 사용해야 합니다.",
            "**균형 잡힌 복식부기 전표 기록**: 모든 `ProgramLedgerDO` 트랜잭션은 `SUM(debits) === SUM(credits)`를 만족해야 하며, `pending`, `payable`, `locked` 서브 잔액을 절대 0 미만으로 떨어뜨려서는 안 됩니다.",
            "**원시 바이트 상수 시간 웹훅 검증**: JSON을 파싱하기 전에 항상 정확한 `request.arrayBuffer()` 바이트에 대해 상수 시간 다이제스트 비교를 사용하여 HMAC/RSA/ECDSA 서명을 먼저 검증하세요.",
            "**RFC 6890 SSRF 방어**: 아웃바운드 웹훅 전송은 반드시 `isSafePublicHttpUrl`을 통해 URL을 검증해야 합니다(루프백, RFC 1918 사설망, 링크 로컬 `169.254.169.254`, IPv4 매핑 IPv6, NAT64 `64:ff9b::/96`, Teredo 차단).",
            "**10개 로케일 키 패리티 유지**: `en.json`에 추가되는 모든 UI 문자열은 10개 로케일 카탈로그(`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`) 전체에 동일하게 추가되어야 합니다.",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "셀프 호스팅 OSS와 OpenFiliate Cloud 간의 무손실 데이터 이동성",
      shortTitle: "OSS ↔ Cloud 이동성",
      summary:
        "SHA-256 검증 번들을 사용하여 추천 링크 깨짐이나 크리에이터 잔액 손실 없이 몇 분 만에 셀프 호스팅 OSS에서 OpenFiliate Cloud로(또는 그 반대로) 이전하세요.",
      sections: {
        "export-and-import-cloud": {
          heading: "`create-openfiliate`를 통한 2단계 검증 마이그레이션",
          paragraphs: [
            "셀프 호스팅 OSS로 시작한 팀이 추후 통합 단일 인보이스 정산, Stripe·Shopify 앱 또는 크리에이터 마켓플레이스를 사용하고자 할 때, 단 한 명의 크리에이터 `referral_handle`이나 프로모션 `code`도 변경하지 않고 무손실로 마이그레이션할 수 있습니다:",
          ],
          bullets: [
            "**가져오기 시 보안 경계 보존**: OpenFiliate Cloud는 번들의 `checksum`을 검증하고 프로그램, 파트너, 추천 슬러그, 쿠폰 코드 및 원장 기초 잔액을 멱등성 있게 가져오며, 가져온 파트너 레코드가 글로벌 크리에이터 패스포트를 절대 탈취할 수 없도록 원시 `password_hash` 필드를 의도적으로 제거합니다.",
            "**링크 다운타임 제로**: 샌드박스/라이브 모드에서 가져온 워크스페이스를 검증한 후 커스텀 트래킹/단축 링크 CNAME(`affiliates.yourdomain.com` -> `cname.openfiliate.com`)만 전환하면 중단 없이 연결됩니다.",
          ],
        },
      },
    },
  },
};
