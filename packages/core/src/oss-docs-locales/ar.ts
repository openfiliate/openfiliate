import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const AR_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "المنصة السحابية (Cloud)",
    editionOssLabel: "استضافة ذاتية (الشيفرة المصدرية متاحة)",
    ossHeroBadge: "الشيفرة المصدرية متاحة · ELv2 + حزم MIT",
    ossHeroHeading: "استضف OpenFiliate ذاتياً على حافة Cloudflare الخاصة بك.",
    ossHeroBody:
      "البنية المعمارية، والنشر عبر Wrangler / cf، وتحصين الأمان من اليوم الأول، ومدفوعات BYOK المباشرة، والنسخ الاحتياطي عبر D1 Time-Travel، ووثائق MCP المعزولة للاستضافة الذاتية لعلامة تجارية واحدة.",
    ossAiPromptTitle: "موجّه وكيل الذكاء الاصطناعي لعمليات النشر الذاتي بنقرة واحدة",
    ossAiPromptSubtitle:
      "أنشئ موجّهاً متكاملاً للبنية التحتية وتحصين الأمان ليقوم Claude Code أو Cursor أو Antigravity بتجهيز ونشر خادم Worker المستضاف ذاتياً لـ OpenFiliate من البداية إلى النهاية.",
    ossDeployTargetLabel: "مسار نشر الاستضافة الذاتية",
    ossRepoLinkLabel: "مستودع GitHub وحزم SDK برخصة MIT",
  },
  categories: {
    "oss-overview": "المصدر المفتوح والبنية المعمارية",
    "oss-deploy": "النشر وتحصين الأمان",
    "oss-operations": "عمليات اليوم الثاني والمدفوعات والذكاء الاصطناعي",
    "oss-community": "التطوير والأمان والترحيل",
  },
  guides: {
    "oss-quickstart": {
      title: "البدء السريع للاستضافة الذاتية في 5 دقائق (CLI وCloudflare Workers)",
      shortTitle: "البدء السريع للاستضافة الذاتية",
      summary:
        "جهّز وتحقق وانشر نسختك المستقلة أحادية المستأجر من OpenFiliate على Cloudflare Workers وD1 وكائنات SQLite Durable Objects وWorkflows في أقل من خمس دقائق.",
      callouts: [
        {
          title: "لا قيود اصطناعية على المزايا في وضع الاستضافة الذاتية",
          body: "يعمل OpenFiliate المستضاف ذاتياً على حساب Cloudflare الخاص بك دون حدود للتحويلات، ودون سقف لعدد الشركاء، وبعمولة منصة 0% على المدفوعات لمنتجات ومتاجر علامتك التجارية الخاصة.",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. المتطلبات الأساسية وفاحص البيئة",
          paragraphs: [
            "يعمل OpenFiliate المستضاف ذاتياً بصورة أصلية على منصة مطوري Cloudflare دون أي حاويات Docker أو خوادم Postgres أو عناقيد Redis تحتاج إلى صيانة. قبل النشر، تأكد من توفّر **Node.js >= 22.18** و**pnpm >= 10** وحساب Cloudflare مفعّل عليه اشتراك Workers Paid (الخطة الأساسية بقيمة 5 دولارات شهرياً لتشغيل SQLite Durable Objects وQueues).",
            "شغّل أداة فحص البيئة المدمجة في `create-openfiliate` للتحقق من بيئة تشغيل Node.js المحلية وبيانات اعتماد واجهة سطر أوامر Cloudflare (`cf` أو `wrangler`):",
          ],
        },
        "provision-and-deploy": {
          heading: "2. إنشاء قاعدة D1 وضبط الأسرار والنشر على الحافة",
          paragraphs: [
            "يقوم OpenFiliate تلقائياً بتهيئة جميع الجداول العلائقية في قاعدة D1 عند أول تشغيل (`autoInitSchema: true`) كما يجهّز كائنات Durable Objects المدعومة بـ SQLite وهي `ProgramLedgerDO` و`CouponCoordinatorDO` و`LiveStreamDO` عبر وسم الترحيل في Worker الخاص بك.",
          ],
          steps: [
            "أنشئ قاعدة بيانات D1 (`npx wrangler d1 create my-affiliates-db`) وحاوية R2 (`my-affiliates-assets`) وطابور Queue (`my-affiliates-events`)، ثم الصق قيمة `database_id` داخل `wrangler.jsonc` (أو دع ملف `cloudflare.config.ts` مع الأمر `cf deploy` يربط الموارد تلقائياً).",
            "عيّن قيمة `SIGNING_SECRET` قوية للإنتاج (32 حرفًا على الأقل). باستخدام `cf`: ضع `SIGNING_SECRET=...` في الملف `apps/self-host/.env.production` (يتجاهله Git) وانشر باستخدام `npx cf deploy --secrets-file .env.production` حتى لا يظهر السر في سجل الأوامر. باستخدام Wrangler: `npx wrangler secret put SIGNING_SECRET` (سيطلب منك إدخال القيمة).",
            "اختياري: قبل النشر، عيّن `OF_PUBLIC_ORIGIN` إلى عنوانك العام (مثل `OF_PUBLIC_ORIGIN=https://partners.example.com`). تستخدمه رسائل التذكير اليومية، عن الطلبات المنتظرة والمبيعات المحتجزة للمراجعة، في أزرارها؛ وبدونه تُرسل بلا رابط.",
            "انشر باستخدام `pnpm run deploy` من جذر المستودع (الأمر `pnpm deploy` وحده أمر مدمج في pnpm وليس هذا السكربت)، أو باستخدام `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`.",
            "احصل على رمز الإعداد. إلى أن يُنشأ أول مالك، يتطلب التسجيل على اسم مضيف عام رمزًا لا يعرفه غيرك. إما أن تعيّن `SETUP_TOKEN` الخاص بك (في `.env.production` أو عبر `npx wrangler secret put SETUP_TOKEN`)، أو تشتقه من سر التوقيع: `SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`. على `localhost` لا يُطلب أي رمز.",
            "افتح الرابط `https://your-worker.workers.dev/auth/signup` لإنشاء حساب المسؤول الأول بصلاحية `owner`، ثم أنشئ أول برنامج شركاء (`prg_...`) وأصدر مفتاحي `of_pk_live_...` و`of_sk_live_...`.",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "مصفوفة مزايا المصدر المفتوح مقابل السحابة والترخيص (ELv2 + MIT)",
      shortTitle: "مقارنة الإصدارات والترخيص",
      summary:
        "شفافية تامة حول ما يتضمنه إصدار OpenFiliate المستضاف ذاتياً مقارنةً بـ OpenFiliate Cloud، بالإضافة إلى آلية عمل رخصة الخادم `ELv2` ورخصة `MIT` لحزم SDK.",
      callouts: [
        {
          title: "متى تختار الاستضافة الذاتية مقابل OpenFiliate Cloud",
          body: "اختر الاستضافة الذاتية عندما تفرض متطلبات إقامة البيانات الصارمة بقاء كل سجل في D1 وكل دفتر محاسبي في Durable Object داخل حساب Cloudflare الخاص بك. واختر OpenFiliate Cloud عندما ترغب في تطبيقَي Stripe وShopify، ومدفوعات موحدة بفاتورة واحدة، ونطاقات مخصصة عبر Cloudflare for SaaS، وتشغيل بلا أعباء صيانة.",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "مصفوفة المقارنة الشاملة للقدرات جنباً إلى جنب",
          paragraphs: [
            "لا يقوم OpenFiliate أبداً بتقييد محرك الإسناد الأساسي أو الحماية من الاحتيال أو المحاسبة بالقيد المزدوج في إصدار الاستضافة الذاتية. وتعكس الفروق طبيعة التشغيل الذاتي أحادي المستأجر مقابل البنية السحابية المُدارة متعددة المستأجرين:",
          ],
          table: {
            headers: [
              "القدرة",
              "المصدر المفتوح المستضاف ذاتياً (`openfiliate`)",
              "منصة OpenFiliate Cloud (`openfiliate.com`)",
            ],
            rows: [
              [
                "تتبع الويب من الطرف الأول (`of.js` < 4 KB) ووسيط Safari ITP",
                "✅ مضمّن (نقرات غير محدودة)",
                "✅ مضمّن (0 دولار رسوم نقرات إضافية)",
              ],
              [
                "أكواد خصم صنّاع المحتوى للويب والجوال (`StoreKit 2` و`Play Billing` و`RevenueCat`)",
                "✅ مضمّن (حساب صافي رسوم المتاجر 15%/30%)",
                "✅ مضمّن",
              ],
              [
                "دفتر أستاذ متسلسل بالقيد المزدوج (`ProgramLedgerDO`) وحدود ذرية للكوبونات",
                "✅ مضمّن",
                "✅ مضمّن (خلايا مستأجرين معزولة)",
              ],
              [
                "13 حزمة SDK رسمية + سكربت التتبع (TS وReact Native وPython وGo وPHP وRuby وJava وC# وRust وSwift وKotlin وFlutter)",
                "✅ مرخّصة بـ `MIT` (تخصيص مطابق عبر `baseUrl`)",
                "✅ مرخّصة بـ `MIT`",
              ],
              [
                "خادم Remote MCP v2.2 (`/v1/mcp`) وOpenAPI 3.1 و`llms.txt`",
                "✅ مضمّن على نطاقك الخاص",
                "✅ مضمّن + تسجيل OAuth 2.1 DCR مُستضاف",
              ],
              [
                "خزنة ضريبية مشفّرة بـ AES-256-GCM لنماذج W-9 / W-8BEN / DAC7 وتصدير 1099-NEC",
                "✅ مضمّن",
                "✅ مضمّن + إعادة استخدام عبر العلامات التجارية",
              ],
              [
                "مدفوعات الشركاء",
                "واجهات BYOK المباشرة (Stripe/Wise/PayPal/USDC) + ملفات CSV للدفع الجماعي",
                "BYOK مباشر (برسوم 0 دولار) + مدفوعات موحدة بفاتورة واحدة",
              ],
              [
                "تكاملات الفوترة وعمليات الإيرادات (RevOps)",
                "ويبهوك موقّع (`whsec_...`) ومفاتيح API",
                "بالإضافة إلى تطبيق Stripe وتطبيق Shopify وإضافة WordPress، تُربط من وحدة تحكم Cloud (القوائم في المتاجر قيد المراجعة)",
              ],
              [
                "النطاقات المخصصة وشهادات SSL بالعلامة البيضاء",
                "تُضبط على منطقة Cloudflare / مسارات Worker الخاصة بك",
                "سجل CNAME مؤتمت عبر Cloudflare for SaaS + نطاقات إرسال مخصصة بـ SPF/DKIM",
              ],
              [
                "جواز صانع المحتوى (Creator Passport) وسوق الشركاء العام",
                "بوابة `/portal` لعلامة تجارية واحدة لكل نشر",
                "جواز موحّد عبر العلامات (`/passport`) وسوق بمعدلات EPC موثّقة",
              ],
              [
                "النسخ الاحتياطي والترقيات واتفاقية مستوى الخدمة (SLA)",
                "إدارة ذاتية عبر Wrangler D1 Time-Travel",
                "ترقيات مُدارة دون توقف؛ ونسبة تشغيل 99.99% مضمونة فقط في عقد Enterprise",
              ],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "رخصة الخادم `ELv2` ورخصة `MIT` لحزم SDK",
          paragraphs: [
            "يخضع محرك خادم OpenFiliate (`packages/*` و`apps/self-host` وكل ما يقع خارج `sdks/`) للنسخة القياسية غير المعدّلة من رخصة **Elastic License 2.0 (`ELv2`)**:",
          ],
          bullets: [
            "**مسموح به (دون رسوم امتياز)**: استخدام OpenFiliate ونسخه وتعديله وتوزيعه واستضافته ذاتياً بحرية.",
            "**غير مسموح به**: تقديم OpenFiliate للآخرين كخدمة مستضافة أو مُدارة تتيح لهم الوصول إلى جزء جوهري من ميزاته؛ أو التحايل على وظيفة مفتاح الترخيص فيه؛ أو إزالة إشعارات الترخيص أو حقوق النشر منه.",
            "**رخصة `MIT` لـ `sdks/*`**: كل ما يقع ضمن `sdks/`، أي حزم SDK الـ 13 وسكربت التتبع (`@openfiliate/tracking-script` و`@openfiliate/sdk-web` و`@openfiliate/sdk-server` و`@openfiliate/sdk-mobile` وPython وGo وPHP وRuby وJava و.NET وRust وSwift وKotlin وFlutter)، مرخّص بموجب **`MIT`** (`sdks/LICENSE`)، لذا يمكنك تضمينها وشحنها داخل أي تطبيق، بما في ذلك التطبيقات التجارية المملوكة.",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "بنية الاستضافة الذاتية: Workers وD1 وكائنات SQLite Durable Objects وWorkflows",
      shortTitle: "البنية المعمارية للنظام",
      summary:
        "كيف يقضي OpenFiliate على حالات التسابق وفوضى الحاويات باستخدام Cloudflare Workers والتخزين العلائقي في D1 وكائنات SQLite Durable Objects أحادية الخيط ومسارات Workflows المتينة.",
      sections: {
        "package-layering": {
          heading: "تقسيم الحزم وفق البنية السداسية النظيفة (`openfiliate/`)",
          paragraphs: [
            "صُمّم مستودع `openfiliate` كمستودع أحادي (Monorepo) بلغة TypeScript يعتمد عكس التبعيات الصارم بحيث لا تعتمد العمليات الحسابية المالية وقواعد الإسناد النقية أبداً على متغيرات HTTP أو قواعد البيانات العامة:",
          ],
          table: {
            headers: ["حزمة مساحة العمل", "المسؤولية"],
            rows: [
              [
                "`@openfiliate/core`",
                "نواة النطاق الخالية من الإدخال/الإخراج: التقريب المصرفي (Banker's rounding)، وميكرو أسعار الصرف، ومصفوفة الإسناد ذات الـ 10 قواعد، وكشف الاحتيال، ورموز تباين OKLCH، وتشفير AES-256-GCM / HMAC، وتعدد اللغات لـ 10 لغات، ومواصفة OpenAPI 3.1.",
              ],
              [
                "`@openfiliate/db`",
                "ترحيلات مخطط D1 SQLite المتكررة بأمان (`applyDataPlaneSchema`) ونماذج الصفوف المكتوبة بأنواع دقيقة.",
              ],
              [
                "`@openfiliate/durable-objects`",
                "`ProgramLedgerDO` (دفتر أستاذ متسلسل بالقيد المزدوج + صندوق صادر معاملاتي)، و`CouponCoordinatorDO` (بوابة ذرية لحد `max_redemptions`)، و`LiveStreamDO` (بث الأحداث الفورية عبر WebSocket).",
              ],
              [
                "`@openfiliate/integrations`",
                "أدوات التحقق التشفيري وتطبيع إشعارات الويبهوك لكل من Stripe وShopify وApple V2 JWS (`x5c`) وGoogle Play RTDN وRevenueCat وAdapty وPaddle وPolar وLemon Squeezy وWooCommerce.",
              ],
              [
                "`@openfiliate/auth`",
                "إدارة الجلسات عبر PBKDF2-SHA256 / Better Auth، ومفاتيح API المحددة النطاق `of_pk_` / `of_sk_`، ونظام صلاحيات RBAC من 6 أدوار (`owner` و`admin` و`partner_manager` و`finance` و`developer` و`viewer`).",
              ],
              [
                "`@openfiliate/api-engine`",
                "موجّه Hono لبروتوكول HTTP، ومنفّذ دفعات المدفوعات المباشرة BYOK (`executeMerchantByokBatch`)، وخادم Streamable HTTP Remote MCP v2.2.",
              ],
              [
                "`@openfiliate/ui` و`@openfiliate/web-app`",
                "واجهة لوحة التاجر (`/app`) وبوابة الشركاء (`/portal`) ومركز الوثائق (`/docs`) المشتركة المبنية بـ React 19 وTanStack Router مع بدائل SSR.",
              ],
              [
                "`apps/self-host`",
                "نقطة دخول Cloudflare Worker أحادية المستأجر التي تربط D1 وR2 وKV وQueues و3 كائنات Durable Objects و4 مسارات Cloudflare Workflows.",
              ],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "لماذا تضمن كائنات SQLite Durable Objects انعدام حالات التسابق والأرصدة السالبة",
          paragraphs: [
            "تعاني تطبيقات التسويق بالعمولة التقليدية المستضافة ذاتياً على Postgres أو MySQL من ثغرات التسابق الكلاسيكية من نوع `SELECT SUM(...) -> INSERT payout` عند تصادم إشعارات الويبهوك المتزامنة مع طلبات الاسترداد والسحب.",
            "في OpenFiliate، تمر كل حركة مالية لأي برنامج عبر نسخة أحادية الخيط من **`ProgramLedgerDO`** مفهرسة بمعرّف `programId`. وداخل تخزين SQLite المدمج في الكائن، يفرض OpenFiliate ذرياً المعادلة `SUM(debits) === SUM(credits)` مع حواجز تمنع هبوط الأرصدة الفرعية (`pending` و`payable` و`locked`) دون الصفر، ويكتب سجل صادر (Outbox) يُفرَّغ بصورة متكررة آمنة إلى قاعدة D1 (`DB`) لإتاحة تقارير SQL سريعة عبر الشركاء.",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "النشر الإنتاجي على Cloudflare (أداة `cf` CLI وملف `wrangler.jsonc`)",
      shortTitle: "النشر على Cloudflare",
      summary:
        "خطوات النشر الإنتاجي خطوة بخطوة باستخدام `cloudflare.config.ts` (`cf deploy`) أو `wrangler.jsonc` (`wrangler deploy`)، بما يشمل D1 وR2 وQueues وWorkflows والنطاقات المخصصة.",
      sections: {
        "bindings-reference": {
          heading: "ارتباطات Cloudflare الإلزامية والاختيارية",
          paragraphs: [
            "تدعم بيئة `SelfHostEnv` في OpenFiliate (`apps/self-host/src/index.ts`) التحسين التدريجي؛ إذ يعمل الإسناد الأساسي والبوابة ولوحة التحكم والدفتر المحاسبي بمجرد توفّر `DB` و`COUPON_DO` و`LEDGER_DO` و`LIVE_DO` و`SIGNING_SECRET`، في حين تفتح Queues وWorkflows وKV وR2 مزايا الأتمتة الخلفية واستضافة الأصول الإبداعية:",
          ],
          table: {
            headers: ["الارتباط (Binding)", "النوع", "الإلزامية", "الغرض"],
            rows: [
              [
                "`DB`",
                "قاعدة بيانات D1",
                "إلزامي",
                "المخزن العلائقي الرئيسي للبرامج والشركاء والنقرات والتحويلات والملفات الضريبية وإسقاطات الدفتر المحاسبي.",
              ],
              [
                "`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`",
                "SQLite Durable Objects",
                "إلزامي",
                "المحاسبة المتسلسلة بالقيد المزدوج، والحدود الذرية لحصص الكوبونات، والبث المباشر عبر SSE/WebSocket.",
              ],
              [
                "`ASSETS`",
                "Workers Static Assets",
                "موصى به",
                "يقدّم تطبيق الويب المبني بـ React 19 (`/app` و`/portal` و`/docs`)، ويعود تلقائياً إلى صفحات HTML عبر SSR عند عدم ربطه.",
              ],
              [
                "`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`",
                "Cloudflare Workflows",
                "موصى به",
                "تنفيذ متين متعدد الخطوات لاستحقاق فترات التعليق وتصدير المدفوعات وتأهيل الشركاء وإعادة محاولة الويبهوك.",
              ],
              [
                "`EVENTS_QUEUE`",
                "Cloudflare Queue",
                "اختياري",
                "مخزن مؤقت غير متزامن لاستيعاب النقرات والويبهوك مع حماية طابور الرسائل المتعثرة (`*-dlq`).",
              ],
              [
                "`ASSETS_R2` و`CACHE_KV`",
                "حاوية R2 ومخزن KV",
                "اختياري",
                "تخزين المواد التسويقية والتخزين المؤقت منخفض الكمون على الحافة للروابط القصيرة والإعدادات.",
              ],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "النشر وربط نطاق مخصص من الطرف الأول",
          paragraphs: [
            "لإطالة عمر ملفات تعريف الارتباط في ظل قيود Safari ITP وFirefox ETP ومنع تدخل مانعات الإعلانات، اربط خادم Worker المستضاف ذاتياً بنطاق فرعي تابع لمنطقتك الأساسية (مثل `affiliates.yourdomain.com` أو `partners.yourdomain.com`):",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "متغيرات البيئة والأسرار وتحصين الأمان في اليوم الأول",
      shortTitle: "الأسرار وتحصين الأمان",
      summary:
        "مرجع شامل لمتغيرات `SelfHostEnv` وفحوصات الأمان الإنتاجية الإلزامية قبل إتاحة نسختك المستضافة ذاتياً لحركة الإنترنت العامة.",
      callouts: [
        {
          title: "لا تنشر أبداً بقيمة افتراضية للمتغير `SIGNING_SECRET`",
          body: "يقوم `SIGNING_SECRET` بتوقيع رموز JWT للتجار والشركاء ورموز التحويل للعملاء، كما يشتق مفاتيح AES-256-GCM لتشفير الأرقام الضريبية لنماذج W-9/W-8BEN وبيانات اعتماد الدفع BYOK. وترفض بيئة التشغيل الإنتاجية في OpenFiliate الأسرار الضعيفة أو الافتراضية على النطاقات العامة.",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "المرجع الكامل لأسرار ومتغيرات `SelfHostEnv`",
          paragraphs: [
            "أبقِ الأسرار خارج ملفات الإعداد: مع `cf` أدرجها في ملف `.env.production` يتجاهله Git ومرّره عبر `cf deploy --secrets-file .env.production`؛ ومع Wrangler استخدم `wrangler secret put`. لا تضع الأسرار أبدًا في `vars` داخل `cloudflare.config.ts` أو `wrangler.jsonc`:",
          ],
          table: {
            headers: ["المتغير / السر", "الإلزامية", "الوصف"],
            rows: [
              [
                "`SIGNING_SECRET`",
                "إلزامي (Secret)",
                "سر عشوائي بطول 32 بايت فأكثر (`openssl rand -hex 32`) يُستخدم لرموز جلسات HMAC وتشفير الخزنة بـ AES-256-GCM.",
              ],
              [
                "`SETUP_TOKEN`",
                "اختياري (سر)",
                "رمز يُستخدم مرة واحدة ومطلوب لإنشاء أول `owner` على اسم مضيف عام. إذا لم يُعيّن، يُشتق من `SIGNING_SECRET` (راجع البدء السريع). لا أثر له بعد وجود مالك.",
              ],
              [
                "`OF_PUBLIC_ORIGIN`",
                "اختياري (نص)",
                "عنوانك العام، مثل `https://partners.yourdomain.com`. تستخدمه رسائل التذكير اليومية (الطلبات المنتظرة، المبيعات المحتجزة) في أزرارها. عيّنه في البيئة عند تشغيل `cf deploy`.",
              ],
              [
                "`BRAND_NAME`",
                "اختياري (نص)",
                "عنوان العرض الافتراضي لمساحة العمل والبوابة (القيمة الافتراضية `\"OpenFiliate Self-Hosted\"`).",
              ],
              [
                "`RESEND_API_KEY`",
                "اختياري (Secret)",
                "مفتاح Bearer لخدمة Resend (أو أي واجهة HTTP متوافقة معها) لإرسال رسائل قبول الشركاء والعمولات والمدفوعات.",
              ],
              [
                "`EMAIL_FROM`",
                "اختياري (نص)",
                "عنوان المرسل الموثّق، مثل `\"Acme Partners <partners@yourdomain.com>\"`.",
              ],
              [
                "`EMAIL_API_BASE`",
                "اختياري (نص)",
                "نقطة نهاية مخصصة متوافقة مع Resend (الافتراضي `https://api.resend.com`).",
              ],
              [
                "`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`",
                "اختياري (نص)",
                "تجاوز عناوين واجهات الدفع الخارجية فقط عند الاختبار مقابل خوادم محاكاة محلية أو تجريبية.",
              ],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "قائمة التحقق الإلزامية من 6 نقاط لتحصين بيئة الإنتاج",
          paragraphs: [
            "تحقق من تطبيق الضوابط الستة التالية كاملةً قبل دعوة أي شركاء خارجيين:",
          ],
          steps: [
            "عيّن للمتغير `SIGNING_SECRET` عشوائية تشفيرية لا تقل عن 256 بت (`of_sec_` متبوعاً بـ 64 محرفاً سداسياً عشرياً) واحتفظ بنسخة احتياطية غير متصلة في مدير كلمات مرور الفريق (إذ يؤدي تدويره لاحقاً إلى إبطال الجلسات النشطة ويتطلب إعادة حفظ مفاتيح BYOK المشفّرة).",
            "قدّم الخدمة حصرياً عبر HTTPS خلف Cloudflare TLS 1.2+ لضمان فرض ملفات ارتباط الجلسة `Secure; HttpOnly; SameSite=Lax` وترويسة HSTS.",
            "فعّل تحديد معدل الطلبات (Rate Limiting) في جدار حماية Cloudflare WAF على المسارات `/api/auth/*` و`/portal/api/auth/*` و`/v1/sdk/coupons/redeem` (مثلاً 60 طلباً في الدقيقة لكل عنوان IP) لتعزيز الحماية المدمجة في التطبيق.",
            "أصدر مفاتيح API من نوع `of_sk_live_...` وفق مبدأ الحد الأدنى من الصلاحيات (`conversions:write` لخوادم الدفع؛ و`programs:read` مع `conversions:read` لعملاء التقارير وMCP للقراءة فقط) — ولا تستخدم أبداً مفاتيح شاملة `*` في خوادم التطبيقات.",
            "اضبط `oidc:<service-account-email>` على نقاط نهاية Google Play RTDN وتحقق من أسرار التوقيع `whsec_...` على جميع مسارات ويبهوك Stripe وShopify وPaddle وPolar.",
            "حافظ على آلية تنقية الترويسات الواردة في `apps/self-host/src/index.ts` دون تعديل — فهي تزيل الترويستين غير الموثوقتين `X-OpenFiliate-Edge-Verified` و`X-OpenFiliate-Restricted-Program` من الطلبات الخارجية.",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "ربط جميع حزم SDK الـ 14 وStripe وويبهوك مشتريات الجوال بنسختك الخاصة",
      shortTitle: "إعداد SDK والويبهوك",
      summary:
        "جميع حزم SDK ومحللات الويبهوك في OpenFiliate مستقلة تماماً عن المضيف — يكفي تعديل معامِل `baseUrl` أو السمة `data-endpoint` لتوجيه حركة المرور إلى خادم Worker المستضاف ذاتياً.",
      sections: {
        "sdk-baseurl-override": {
          heading: "توحيد إعداد `baseUrl` عبر حزم SDK للويب والخوادم والجوال",
          paragraphs: [
            "يبقى كود تطبيقك مطابقاً تماماً بين OpenFiliate المستضاف ذاتياً وOpenFiliate Cloud — ولا يتغير سوى أصل نقطة النهاية (`{{API_ORIGIN}}`):",
          ],
        },
        "inbound-webhook-routes": {
          heading: "نقاط نهاية الويبهوك الواردة للفوترة ومتاجر التطبيقات في الاستضافة الذاتية",
          paragraphs: [
            "سجّل عناوين الويبهوك المستضافة ذاتياً داخل لوحة تحكم كل مزوّد فوترة أو متجر تطبيقات، واحفظ سر التوقيع المطابق في إعدادات البرنامج داخل `/app`:",
          ],
          table: {
            headers: ["المزوّد", "عنوان الويبهوك المستضاف ذاتياً", "التحقق من التوقيع"],
            rows: [
              [
                "Stripe Billing",
                "`{{API_ORIGIN}}/v1/ingest/stripe/:token`",
                "`Stripe-Signature` (`t=...,v1=...` عبر HMAC-SHA256 على البايتات الخام)",
              ],
              [
                "Shopify",
                "`{{API_ORIGIN}}/v1/ingest/shopify/:token`",
                "`X-Shopify-Hmac-Sha256` (HMAC-SHA256 بصيغة base64؛ يستبعد العناصر ذات `gift_card: true`)",
              ],
              [
                "Paddle Billing v2",
                "`{{API_ORIGIN}}/v1/ingest/paddle/:token`",
                "`Paddle-Signature` (`ts=...;h1=...` عبر HMAC-SHA256)",
              ],
              [
                "Polar.sh / Lemon Squeezy",
                "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`",
                "Standard Webhooks / الترويسة `X-Signature` عبر HMAC-SHA256",
              ],
              [
                "Apple App Store V2",
                "`{{API_ORIGIN}}/v1/ingest/apple/:token`",
                "سلسلة شهادات Apple Root G3 X.509 `x5c` + توقيع ES256 JWS (`signedPayload`)",
              ],
              [
                "Google Play RTDN",
                "`{{API_ORIGIN}}/v1/ingest/google_play/:token`",
                "رمز OIDC JWT بخوارزمية RS256 من Google Cloud Pub/Sub (`oidc:<service-account>`)",
              ],
              [
                "RevenueCat / Adapty",
                "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`",
                "مطابقة زمنية ثابتة للترويسة `Authorization: Bearer <secret>` + عزل `SANDBOX`",
              ],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "تشغيل الدفاتر المحاسبية بالقيد المزدوج ومدفوعات BYOK المباشرة والخزائن الضريبية",
      shortTitle: "تشغيل الدفتر وBYOK والضرائب",
      summary:
        "أدِر مهام الاستحقاق المجدولة لفترات التعليق، ونفّذ مدفوعات BYOK المباشرة عبر Stripe Connect أو Wise أو PayPal أو USDC، وصدّر ملفات CSV للدفع الجماعي، وتحقق من نماذج W-9 وW-8BEN وDAC7.",
      sections: {
        "maturation-and-workflows": {
          heading: "مهمة الاستحقاق المجدولة كل ساعة ومسارات Workflows المتينة",
          paragraphs: [
            "تقوم المهمة المجدولة كل ساعة (`0 * * * *`) في خادم Worker المستضاف ذاتياً بفحص العمولات المعلّقة التي انقضت فترة تعليق الاسترداد الخاصة بها (`holdDays`، افتراضياً 30 يوماً)، وتعيد فحص حالة الاحتيال، وتحوّل الأموال من `pending -> payable` داخل `ProgramLedgerDO`، كما تقيّم ترقيات شرائح VIP التلقائية.",
            "ويمكنك أيضاً تشغيل أي مسار عمل عند الطلب عبر استدعاءات REST موثّقة:",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "قنوات الدفع المباشر BYOK مقابل التسوية عبر ملفات CSV الجماعية",
          paragraphs: [
            "تدعم بيئات الاستضافة الذاتية مسارين لصرف المستحقات برسوم منصة قدرها 0%:",
          ],
          bullets: [
            "**واجهات BYOK المباشرة المؤتمتة (`executeMerchantByokBatch`)**: احفظ مفتاح Stripe المقيَّد الخاص بك (`rk_live_...`؛ كتابة على حسابات Connect وروابط الحسابات والتحويلات، وقراءة الرصيد) أو رمز Wise API مع مفتاح RSA للويبهوك أو بيانات اعتماد OAuth لـ PayPal Payouts أو مفتاح Circle USDC أو ويبهوك الخزينة الموقّع داخل خزنة المزوّدين المشفّرة بـ AES-256-GCM. ويرسل كل تحويل ترويسة `Idempotency-Key` حتمية لمنع ازدواجية الدفع عند إعادة المحاولة الشبكية.",
            "**تصدير ملفات CSV للدفع الجماعي والمطابقة اليدوية**: أنشئ ملفات Wise Batch CSV أو PayPal MassPay CSV أو CSV المحاسبي العام من لوحة التحكم -> المدفوعات، وارفعها إلى بوابة البنك أو مزوّد الدفع، ثم علّم الدفعة كمسوّاة لنقل الرصيد من `locked -> paid` داخل `ProgramLedgerDO`.",
            "**البوابة الضريبية والاقتطاع الاحتياطي بنسبة 24%**: اشترط توثيق ملفات W-9 أو W-8BEN أو EU DAC7 قبل الإفراج عن المدفوعات، واقتطع تلقائياً ضريبة الاحتجاز الاحتياطي الأمريكية (IRS Backup Withholding) بنسبة 24% في حساب دفتر مخصص عند الاقتضاء، وصدّر كشوف 1099-NEC السنوية (عتبة 2,000 دولار بموجب OBBBA لعام 2026+) وتقارير DAC7.",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "خادم Remote MCP المستضاف ذاتياً (`/v1/mcp`) وOpenAPI 3.1 ووثائق الذكاء الاصطناعي المعزولة",
      shortTitle: "خادم MCP والذكاء الاصطناعي ذاتياً",
      summary:
        "يتضمن كل خادم OpenFiliate Worker مستضاف ذاتياً خادم MCP v2.2 الكامل (`2025-11-25`) ومواصفة OpenAPI 3.1 ونقاط نهاية `llms.txt` و`.md` المترجمة على نطاقك الخاص.",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "ربط Claude Code وCursor وAntigravity بخادم Worker المستضاف ذاتياً",
          paragraphs: [
            "على عكس أدوات SaaS التي تحجب بوابات الذكاء الاصطناعي وMCP خلف خطط المؤسسات السحابية، يدمج `@openfiliate/api-engine` خادم Streamable HTTP MCP v2.2 الكامل المزوّد بـ 28 أداة (`POST /v1/mcp` و`/mcp`)، وموارد المهارات عبر `skill://`، وواجهة SEP-1865 Program Pulse مباشرة داخل خادم Worker المستضاف ذاتياً.",
            "أصدر مفتاح API محدد الصلاحيات من نوع `of_sk_live_...` في `/app` (مثل `programs:read` و`affiliates:read` و`conversions:read` و`ledger:read`) ووجّه عميل MCP لديك إلى العنوان `{{API_ORIGIN}}/v1/mcp`:",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "عمليات اليوم الثاني: النسخ الاحتياطي عبر D1 Time-Travel وتدقيق الدفتر والترقيات الآمنة",
      shortTitle: "النسخ الاحتياطي والترقيات",
      summary:
        "الاسترجاع الزمني الدقيق عبر Cloudflare D1 Time Travel، ولقطات حزم JSON الموثّقة تشفيرياً، وتدقيق ثوابت الدفتر المحاسبي، وترقيات Worker دون أي توقف للخدمة.",
      sections: {
        "backups-and-pitr": {
          heading: "استرجاع D1 Time Travel المؤتمت ولقطات الحزم المحمولة ذات البصمة التحققية",
          paragraphs: [
            "تتطلب بيانات الإسناد المالي طبقتين متكاملتين من النسخ الاحتياطي: استرجاع SQLite الزمني على مستوى البنية التحتية، ولقطات محمولة على مستوى التطبيق:",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "قائمة التحقق للترقية دون توقف الخدمة",
          paragraphs: [
            "جميع ترحيلات قاعدة البيانات في `@openfiliate/db` إضافية بحتة ومتكررة بأمان (`CREATE TABLE IF NOT EXISTS` مع فحص وجود الأعمدة)، كما تحتفظ فئات Durable Objects بحالتها المدمجة في SQLite عبر عمليات نشر الكود المتتابعة:",
          ],
          steps: [
            "خذ لقطة محمولة (`create-openfiliate export`) ونسخة تفريغ SQL (`wrangler d1 export`) قبل الترقية إلى إصدار رئيسي أو فرعي جديد.",
            "اسحب أحدث وسم إصدار (`git fetch --tags && git checkout vX.Y.Z`)، ثم شغّل `pnpm install && pnpm typecheck && pnpm test`.",
            "لا تحذف أو تعِد تسمية أي مدخلات قائمة ضمن `migrations[].new_sqlite_classes` في `wrangler.jsonc` — وأضف وسم `tag` جديداً فقط إذا نصّت ملاحظات الإصدار صراحةً على تقديم فئة Durable Object جديدة.",
            "انشر التحديث عبر `npx cf deploy --mode production` أو `npx wrangler deploy`، ثم شغّل أداة MCP المسماة `audit_program_ledger` (أو المسار `GET /v1/programs/:id/ledger/audit`) للتأكد من أن `balanced: true` في جميع البرامج.",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "التطوير المحلي واختبارات التشويش لـ 500 دورة دفتر والموصلات المخصصة",
      shortTitle: "التطوير المحلي والتوسيع",
      summary:
        "شغّل مستودع OpenFiliate الأحادي بالكامل دون اتصال بالإنترنت باستخدام Node.js SQLite وVitest، واكتب محللات ويبهوك فوترة مخصصة، وخصّص سمات OKLCH وقواميس اللغات العشر.",
      sections: {
        "running-tests-and-dev": {
          heading: "تشغيل المستودع الأحادي واختبارات التشويش المبنية على الخصائص للدفتر المحاسبي",
          paragraphs: [
            "تعمل حزمة اختبارات OpenFiliate في أقل من ثانيتين دون أي تبعيات شبكية خارجية بالاعتماد على وحدة `node:sqlite` المدمجة في Node (`DatabaseSync(\":memory:\")`) لمحاكاة قاعدة D1 جنباً إلى جنب مع التنفيذ الفعلي لكائني `ProgramLedgerDO` و`CouponCoordinatorDO`:",
          ],
        },
        "extending-openfiliate": {
          heading: "إضافة محللات فوترة مخصصة وتعديلات الترجمة",
          paragraphs: [
            "نظراً لأن الحزمة `@openfiliate/integrations` تطبّع كل بوابة دفع إلى اتحاد مميّز واحد (`NormalizedBillingEvent`: إما `payment_succeeded` أو `refund_or_dispute` أو `ignored`)، فإن ربط نظام فوترة داخلي لا يتطلب سوى نحو 30 سطراً من TypeScript النقي دون المساس بحسابات الدفتر أو العمولات. ولترجمة الواجهة، يمكنك رفع تعديلات JSON مخصصة لكل لغة من لوحة التحكم -> إعدادات البرنامج -> الترجمة (`i18n_overrides_json`) دون الحاجة إلى إعادة بناء الواجهة الأمامية.",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "دليل المساهمة وثوابت الدفتر المحاسبي والإفصاح الأمني (`SECURITY.md`)",
      shortTitle: "المساهمة والأمان",
      summary:
        "المعايير الهندسية لطلبات الدمج (Pull Requests)، والثوابت المالية والتشفيرية غير القابلة للتفاوض، وسياسة الإفصاح المسؤول عن الثغرات الأمنية.",
      callouts: [
        {
          title: "الإفصاح المسؤول عن الثغرات الأمنية",
          body: "لا تفتح أبداً تذاكر GitHub Issues عامة لثغرات المصادقة أو SSRF أو تزوير الويبهوك أو محاسبة الدفتر. أبلِغ عن الاكتشافات الأمنية بسرية عبر البريد security@openfiliate.com (يتم تأكيد الاستلام خلال 24 ساعة).",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "الثوابت المالية والأمنية غير القابلة للتفاوض للمساهمين",
          paragraphs: [
            "يجب أن يحافظ كل طلب دمج يمسّ `@openfiliate/core` أو `@openfiliate/durable-objects` أو `@openfiliate/integrations` أو `@openfiliate/api-engine` على خمسة ثوابت يتم التحقق منها آلياً في CI:",
          ],
          bullets: [
            "**الوحدات الصغرى الصحيحة فقط**: يُمنع استخدام حسابات الفاصلة العائمة IEEE-754 للعملات؛ استعمل التقريب المصرفي عبر `roundHalfToEven` والقياس الصحيح لأسعار الصرف عبر `fxRateMicros`.",
            "**قيود اليومية المتوازنة بالقيد المزدوج**: يجب أن تحقق كل معاملة في `ProgramLedgerDO` الشرط `SUM(debits) === SUM(credits)` وألا تهبط بالأرصدة الفرعية `pending` أو `payable` أو `locked` إلى ما دون الصفر.",
            "**التحقق الزمني الثابت للويبهوك على البايتات الخام**: تحقق دائماً من تواقيع HMAC وRSA وECDSA على البايتات الدقيقة الناتجة من `request.arrayBuffer()` عبر مقارنة بصمات ثابتة الزمن قبل تحليل JSON.",
            "**حماية SSRF وفق معيار RFC 6890**: يجب أن تتحقق إرساليات الويبهوك الصادرة من الروابط عبر الدالة `isSafePublicHttpUrl` (لحظر عناوين الاسترجاع الذاتي Loopback، وشبكات RFC 1918 الخاصة، وعناوين الربط المحلي `169.254.169.254`، وعناوين IPv6 المموهة بـ IPv4، وبادئة NAT64 `64:ff9b::/96`، وأنفاق Teredo).",
            "**تطابق المفاتيح عبر اللغات العشر**: أي نص واجهة يُضاف إلى `en.json` يجب إضافته بالتزامن في جميع قواميس اللغات العشر (`zh-CN` و`zh-TW` و`ja` و`ko` و`es` و`fr` و`de` و`pt-BR` و`ar`).",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "قابلية النقل دون فقدان البيانات بين الإصدار المستضاف ذاتياً وOpenFiliate Cloud",
      shortTitle: "النقل بين OSS والسحابة",
      summary:
        "انتقل من الإصدار مفتوح المصدر المستضاف ذاتياً إلى OpenFiliate Cloud (أو صدّر بياناتك منه) في دقائق باستخدام حزم موثّقة ببصمة SHA-256 دون تعطل أي رابط إحالة أو فقدان أرصدة صنّاع المحتوى.",
      sections: {
        "export-and-import-cloud": {
          heading: "ترحيل موثّق بأمرين فقط عبر `create-openfiliate`",
          paragraphs: [
            "إذا بدأ فريقك بالإصدار مفتوح المصدر المستضاف ذاتياً ثم رغب لاحقاً في المدفوعات الموحدة بفاتورة واحدة أو تطبيقَي Stripe وShopify أو سوق صنّاع المحتوى، فيمكنك الترحيل دون أي فقدان للبيانات ودون تغيير أي معرّف `referral_handle` أو كود خصم `code` خاص بصانع محتوى:",
          ],
          bullets: [
            "**الحفاظ على الحدود الأمنية عند الاستيراد**: تتحقق منصة OpenFiliate Cloud من بصمة `checksum` الخاصة بالحزمة، وتستورد البرامج والشركاء ومعرّفات الإحالة وأكواد الكوبونات والأرصدة الافتتاحية للدفتر بصورة متكررة آمنة، وتزيل عمداً حقول `password_hash` الخام حتى لا تتمكن سجلات الشركاء المستوردة من الاستحواذ على حسابات Creator Passport العالمية.",
            "**انعدام توقف الروابط**: وجّه سجل CNAME المخصص للتتبع والروابط القصيرة (`affiliates.yourdomain.com` -> `cname.openfiliate.com`) بعد التحقق من مساحة العمل المستوردة في وضعي Sandbox والإنتاج.",
          ],
        },
      },
    },
  },
};
