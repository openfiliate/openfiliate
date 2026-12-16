import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const ES_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "Plataforma Cloud",
    editionOssLabel: "Autoalojado (código fuente disponible)",
    ossHeroBadge: "Código fuente disponible · ELv2 + SDK MIT",
    ossHeroHeading: "Autoaloja OpenFiliate en tu propio edge de Cloudflare.",
    ossHeroBody:
      "Arquitectura, despliegue con Wrangler / cf, endurecimiento de seguridad desde el Día 1, pagos BYOK, copias de seguridad con D1 Time-Travel y documentación MCP aislada para autoalojamiento de marca única.",
    ossAiPromptTitle: "Prompt DevOps en 1 clic para agentes de IA (Autoalojamiento)",
    ossAiPromptSubtitle:
      "Genera un prompt completo de infraestructura y endurecimiento de seguridad para que Claude Code, Cursor o Antigravity aprovisionen y desplieguen tu Worker autoalojado de OpenFiliate de principio a fin.",
    ossDeployTargetLabel: "Flujo de despliegue autoalojado",
    ossRepoLinkLabel: "Repositorio en GitHub y SDKs MIT",
  },
  categories: {
    "oss-overview": "Código abierto y arquitectura",
    "oss-deploy": "Despliegue y endurecimiento",
    "oss-operations": "Operaciones Día 2, pagos e IA",
    "oss-community": "Desarrollo, seguridad y migración",
  },
  guides: {
    "oss-quickstart": {
      title: "Inicio rápido de autoalojamiento en 5 minutos (CLI y Cloudflare Workers)",
      shortTitle: "Inicio rápido autoalojado",
      summary:
        "Inicializa, verifica y despliega tu propia instancia single-tenant de OpenFiliate en Cloudflare Workers, D1, SQLite Durable Objects y Workflows en menos de cinco minutos.",
      callouts: [
        {
          title: "Cero bloqueos artificiales de funciones en modo autoalojado",
          body: "OpenFiliate Autoalojado se ejecuta en tu propia cuenta de Cloudflare sin límites de conversiones, sin topes de socios y con 0 % de comisiones de plataforma sobre pagos para los productos y tiendas de tu propia marca.",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. Requisitos previos y diagnóstico del entorno (Doctor)",
          paragraphs: [
            "OpenFiliate Autoalojado se ejecuta de forma nativa en la plataforma para desarrolladores de Cloudflare sin contenedores Docker, sin servidores Postgres y sin clústeres Redis que mantener. Antes de desplegar, asegúrate de tener **Node.js >= 22.18**, **pnpm >= 10** y una cuenta de Cloudflare con Workers Paid habilitado (plan base de $5/mes para SQLite Durable Objects y Queues).",
            "Ejecuta el diagnóstico de entorno integrado en `create-openfiliate` para verificar tu versión local de Node.js y las credenciales de Cloudflare CLI (`cf` o `wrangler`):",
          ],
        },
        "provision-and-deploy": {
          heading: "2. Aprovisionar D1, configurar secretos y desplegar en el Edge",
          paragraphs: [
            "OpenFiliate inicializa automáticamente todas las tablas relacionales en D1 durante el primer arranque (`autoInitSchema: true`) y aprovisiona los Durable Objects respaldados por SQLite `ProgramLedgerDO`, `CouponCoordinatorDO` y `LiveStreamDO` mediante la etiqueta de migración de tu Worker.",
          ],
          steps: [
            "Crea tu base de datos D1 (`npx wrangler d1 create my-affiliates-db`), bucket R2 (`my-affiliates-assets`) y cola Queue (`my-affiliates-events`), y luego pega el `database_id` en `wrangler.jsonc` (o deja que `cloudflare.config.ts` con `cf deploy` vincule los recursos automáticamente).",
            "Define un `SIGNING_SECRET` de producción de alta entropía (>= 32 caracteres). Con `cf`: pon `SIGNING_SECRET=...` en `apps/self-host/.env.production` (ignorado por Git) y despliega con `npx cf deploy --secrets-file .env.production`, para que el secreto nunca quede en el historial de tu shell. Con Wrangler: `npx wrangler secret put SIGNING_SECRET` (te pide el valor).",
            "Opcional: antes de desplegar, define `OF_PUBLIC_ORIGIN` con tu dirección pública (por ejemplo `OF_PUBLIC_ORIGIN=https://partners.example.com`). Los correos de recordatorio diarios, sobre solicitudes pendientes y ventas retenidas para revisión, la usan para sus botones; sin ella se envían sin enlace.",
            "Despliega con `pnpm run deploy` desde la raíz del repositorio (un `pnpm deploy` a secas es un comando integrado de pnpm, no este script), o con `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`.",
            "Obtén tu token de configuración. Mientras no exista el primer propietario, registrarse en un nombre de host público requiere un token que solo tú conoces. Define tu propio `SETUP_TOKEN` (en `.env.production` o con `npx wrangler secret put SETUP_TOKEN`), o derívalo de tu secreto de firma: `SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`. En `localhost` no se pide ningún token.",
            "Abre `https://your-worker.workers.dev/auth/signup` para crear la cuenta administradora inicial (`owner`), crear tu primer Programa (`prg_...`) y emitir tus claves `of_pk_live_...` y `of_sk_live_...`.",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "Matriz comparativa Código Abierto vs. Cloud y licencias (ELv2 + MIT)",
      shortTitle: "Matriz de ediciones y licencia",
      summary:
        "Transparencia radical sobre qué incluye OpenFiliate Autoalojado frente a OpenFiliate Cloud, además de cómo funcionan la licencia de servidor ELv2 y la licencia MIT de los SDKs.",
      callouts: [
        {
          title: "Cuándo autoalojar vs. cuándo usar OpenFiliate Cloud",
          body: "Elige Autoalojado cuando normativas estrictas de residencia de datos exijan que cada fila de D1 y cada libro mayor en Durable Objects vivan dentro de tu propia cuenta de Cloudflare. Elige OpenFiliate Cloud cuando quieras las apps de Stripe y Shopify, pagos consolidados en una sola factura, dominios personalizados con Cloudflare for SaaS y cero mantenimiento en el Día 2.",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "Matriz comparativa de capacidades lado a lado",
          paragraphs: [
            "OpenFiliate jamás recorta la atribución principal, la protección antifraude ni la contabilidad por partida doble en la edición autoalojada. Las diferencias reflejan la operación autónoma single-tenant frente a una infraestructura de red gestionada multi-tenant:",
          ],
          table: {
            headers: ["Capacidad", "Código abierto autoalojado (`openfiliate`)", "OpenFiliate Cloud (`openfiliate.com`)"],
            rows: [
              ["Seguimiento web first-party (`of.js` < 4 KB) y middleware Safari ITP", "✅ Incluido (clics ilimitados)", "✅ Incluido ($0 cargos extra por clics)"],
              ["Códigos promocionales de creadores web y móviles (`StoreKit 2`, `Play Billing`, `RevenueCat`)", "✅ Incluido (cálculo neto tras comisiones del 15 %/30 %)", "✅ Incluido"],
              ["Libro mayor serializado por partida doble (`ProgramLedgerDO`) y límites atómicos de cupones", "✅ Incluido", "✅ Incluido (celdas aisladas por cliente)"],
              ["13 SDKs oficiales + script de seguimiento (TS, React Native, Python, Go, PHP, Ruby, Java, C#, Rust, Swift, Kotlin, Flutter)", "✅ Licencia MIT (idéntico reemplazo de `baseUrl`)", "✅ Licencia MIT"],
              ["MCP remoto v2.2 (`/v1/mcp`), OpenAPI 3.1 y `llms.txt`", "✅ Incluido en tu propio dominio", "✅ Incluido + OAuth 2.1 DCR alojado"],
              ["Bóveda fiscal AES-256-GCM W-9 / W-8BEN / DAC7 y exportación 1099-NEC", "✅ Incluido", "✅ Incluido + reutilización entre marcas"],
              ["Pagos a socios", "APIs directas BYOK (Stripe/Wise/PayPal/USDC) + CSVs de pago masivo", "BYOK directo ($0 comisión) + Pagos consolidados en factura única"],
              ["Integraciones de facturación y RevOps", "Webhooks firmados (`whsec_...`) y claves API", "Además, la app de Stripe, la app de Shopify y el plugin de WordPress, conectados desde la consola de Cloud (fichas en las tiendas en revisión)"],
              ["Dominios personalizados y SSL marca blanca", "Configuración en tu propia zona / rutas Worker de Cloudflare", "CNAME automatizado con Cloudflare for SaaS + dominios de envío SPF/DKIM propios"],
              ["Creator Passport y Marketplace público de socios", "`/portal` de marca única por despliegue", "Creator Passport multimarca (`/passport`) y Marketplace con EPC verificado"],
              ["Copias de seguridad, actualizaciones y SLA", "Autogestionado mediante Wrangler D1 Time-Travel", "Actualizaciones gestionadas sin tiempo de inactividad; 99,99 % de disponibilidad garantizado solo en el contrato Enterprise"],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "Licencia de servidor ELv2 y licencia MIT para los SDKs",
          paragraphs: [
            "El motor de servidor de OpenFiliate (`packages/*`, `apps/self-host` y todo lo demás fuera de `sdks/`) se distribuye bajo la **Elastic License 2.0 (ELv2)** estándar, sin modificaciones:",
          ],
          bullets: [
            "**Permitido (libre de regalías)**: Usar, copiar, modificar, distribuir y autoalojar OpenFiliate libremente.",
            "**No permitido**: Ofrecer OpenFiliate a terceros como servicio alojado o gestionado que les dé acceso a una parte sustancial de sus funciones; eludir su funcionalidad de clave de licencia; eliminar sus avisos de licencia o de derechos de autor.",
            "**Licencia MIT para `sdks/*`**: Todo lo que está bajo `sdks/`, es decir, los 13 SDKs y el script de seguimiento (`@openfiliate/tracking-script`, `@openfiliate/sdk-web`, `@openfiliate/sdk-server`, `@openfiliate/sdk-mobile`, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin y Flutter), tiene **licencia MIT** (`sdks/LICENSE`), por lo que puedes empaquetarlos y distribuirlos en cualquier aplicación, incluidas las comerciales propietarias.",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "Arquitectura autoalojada: Workers, D1, SQLite Durable Objects y Workflows",
      shortTitle: "Arquitectura del sistema",
      summary:
        "Cómo OpenFiliate elimina las condiciones de carrera y la proliferación de contenedores utilizando Cloudflare Workers, almacenamiento relacional D1, SQLite Durable Objects de hilo único y Workflows durables.",
      sections: {
        "package-layering": {
          heading: "Arquitectura limpia en capas hexagonales (`openfiliate/`)",
          paragraphs: [
            "El repositorio `openfiliate` está estructurado como un monorepo TypeScript con estricta inversión de dependencias para que los cálculos financieros y de atribución puros nunca dependan de variables globales HTTP o de bases de datos:",
          ],
          table: {
            headers: ["Paquete del workspace", "Responsabilidad"],
            rows: [
              ["`@openfiliate/core`", "Núcleo de dominio sin E/S (Zero-IO): redondeo bancario, micros de tipo de cambio (FX), matriz de atribución de 10 reglas, heurísticas antifraude, tokens de contraste OKLCH, criptografía AES-256-GCM / HMAC, i18n en 10 idiomas y OpenAPI 3.1."],
              ["`@openfiliate/db`", "Migraciones idempotentes de esquema SQLite en D1 (`applyDataPlaneSchema`) y modelos tipados de filas."],
              ["`@openfiliate/durable-objects`", "`ProgramLedgerDO` (libro mayor serializado por partida doble + bandeja de salida transaccional), `CouponCoordinatorDO` (control atómico de `max_redemptions`) y `LiveStreamDO` (eventos WebSocket en tiempo real)."],
              ["`@openfiliate/integrations`", "Verificadores criptográficos y normalizadores de webhooks para Stripe, Shopify, Apple V2 JWS (`x5c`), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy y WooCommerce."],
              ["`@openfiliate/auth`", "Gestión de sesiones PBKDF2-SHA256 / Better Auth, claves API `of_pk_` / `of_sk_` con alcance definido y RBAC de 6 roles (`owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`)."],
              ["`@openfiliate/api-engine`", "Enrutador HTTP Hono, ejecutor de lotes de pagos BYOK (`executeMerchantByokBatch`) y servidor remoto MCP v2.2 sobre Streamable HTTP."],
              ["`@openfiliate/ui` & `@openfiliate/web-app`", "Consola de Comercio (`/app`), Portal de Socios (`/portal`) y Centro de Documentación (`/docs`) compartidos en React 19 + TanStack Router con respaldo SSR."],
              ["`apps/self-host`", "Punto de entrada single-tenant en Cloudflare Workers que vincula D1, R2, KV, Queues, 3 Durable Objects y 4 Cloudflare Workflows."],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "Por qué los SQLite Durable Objects garantizan cero condiciones de carrera con saldo negativo",
          paragraphs: [
            "Las aplicaciones de afiliados autoalojadas tradicionales sobre Postgres o MySQL sufren las clásicas condiciones de carrera `SELECT SUM(...) -> INSERT payout` cuando colisionan webhooks concurrentes, reembolsos y solicitudes de retiro.",
            "En OpenFiliate, cada mutación financiera de un programa pasa por una instancia de hilo único de **`ProgramLedgerDO`** identificada por `programId`. Dentro del almacenamiento SQLite integrado del Durable Object, OpenFiliate exige de forma atómica `SUM(debits) === SUM(credits)` y barreras de saldo no negativo en los sublibros (`pending`, `payable`, `locked`), escribiendo un registro outbox que se vuelca de forma idempotente hacia D1 (`DB`) para consultas SQL rápidas entre múltiples socios.",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Despliegue en producción en Cloudflare (CLI `cf` y `wrangler.jsonc`)",
      shortTitle: "Despliegue en Cloudflare",
      summary:
        "Despliegue paso a paso en producción utilizando `cloudflare.config.ts` (`cf deploy`) o `wrangler.jsonc` (`wrangler deploy`), incluyendo D1, R2, Queues, Workflows y dominios personalizados.",
      sections: {
        "bindings-reference": {
          heading: "Bindings obligatorios y opcionales de Cloudflare",
          paragraphs: [
            "`SelfHostEnv` de OpenFiliate (`apps/self-host/src/index.ts`) admite mejora progresiva: la atribución principal, el portal, la consola y el libro mayor funcionan únicamente con `DB`, `COUPON_DO`, `LEDGER_DO`, `LIVE_DO` y `SIGNING_SECRET`, mientras que Queues, Workflows, KV y R2 habilitan la automatización en segundo plano y el alojamiento de recursos creativos:",
          ],
          table: {
            headers: ["Binding", "Tipo", "¿Obligatorio?", "Propósito"],
            rows: [
              ["`DB`", "Base de datos D1", "Obligatorio", "Almacén relacional principal para programas, afiliados, clics, conversiones, perfiles fiscales y proyecciones contables."],
              ["`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`", "SQLite Durable Objects", "Obligatorio", "Contabilidad serializada por partida doble, límites atómicos de cupo de cupones y transmisiones en vivo SSE/WebSocket."],
              ["`ASSETS`", "Workers Static Assets", "Recomendado", "Sirve la SPA compilada en React 19 (`/app`, `/portal`, `/docs`); recurre limpiamente a HTML SSR si no está vinculado."],
              ["`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`", "Cloudflare Workflows", "Recomendado", "Ejecución durable multipaso para maduración tras periodo de retención, exportación de pagos, alta de socios y reintentos de webhooks."],
              ["`EVENTS_QUEUE`", "Cloudflare Queue", "Opcional", "Búfer asíncrono de ingesta de clics y webhooks con protección de cola de mensajes fallidos (`*-dlq`)."],
              ["`ASSETS_R2` & `CACHE_KV`", "Bucket R2 y KV", "Opcional", "Almacenamiento de creatividades del kit de medios y caché en el edge de baja latencia para enlaces cortos y configuración."],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "Despliegue y conexión de un dominio personalizado propio (First-Party)",
          paragraphs: [
            "Para maximizar la duración de cookies frente a Safari ITP / Firefox ETP y evitar bloqueadores de anuncios, vincula tu Worker autoalojado a un subdominio de tu propia zona principal (por ejemplo, `affiliates.yourdomain.com` o `partners.yourdomain.com`):",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "Variables de entorno, secretos y endurecimiento de seguridad del Día 1",
      shortTitle: "Secretos y seguridad",
      summary:
        "Referencia completa de las variables de SelfHostEnv y controles obligatorios de seguridad en producción antes de exponer tu instancia autoalojada al tráfico público de Internet.",
      callouts: [
        {
          title: "Nunca despliegues con un SIGNING_SECRET de ejemplo",
          body: "SIGNING_SECRET firma los JWT de comercios y socios, los tokens de conversión del cliente y deriva las claves AES-256-GCM para los números fiscales W-9/W-8BEN cifrados y las credenciales de pago BYOK. El entorno de producción de OpenFiliate rechaza secretos débiles o marcadores por defecto en orígenes públicos.",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "Referencia completa de secretos y variables de `SelfHostEnv`",
          paragraphs: [
            "Mantén los secretos fuera de los archivos de configuración: con `cf`, inclúyelos en un `.env.production` ignorado por Git y pásalo con `cf deploy --secrets-file .env.production`; con Wrangler, usa `wrangler secret put`. Nunca hagas commit de secretos en las `vars` de `cloudflare.config.ts` o `wrangler.jsonc`:",
          ],
          table: {
            headers: ["Variable / Secreto", "¿Obligatorio?", "Descripción"],
            rows: [
              ["`SIGNING_SECRET`", "Obligatorio (Secreto)", "Secreto aleatorio de 32+ bytes (`openssl rand -hex 32`) usado para tokens de sesión HMAC y cifrado AES-256-GCM de la bóveda."],
              ["`SETUP_TOKEN`", "Opcional (Secreto)", "Token de un solo uso necesario para crear el primer `owner` en un nombre de host público. Si no se define, se deriva de `SIGNING_SECRET` (ver el inicio rápido). No tiene efecto una vez que existe un propietario."],
              ["`OF_PUBLIC_ORIGIN`", "Opcional (Texto)", "Tu dirección pública, por ejemplo `https://partners.yourdomain.com`. Los correos de recordatorio diarios (solicitudes pendientes, ventas retenidas) la usan para sus botones. Defínela en el entorno al ejecutar `cf deploy`."],
              ["`BRAND_NAME`", "Opcional (Texto)", "Título visible predeterminado del espacio de trabajo y del portal (por defecto `\"OpenFiliate Self-Hosted\"`)."],
              ["`RESEND_API_KEY`", "Opcional (Secreto)", "Clave Bearer de Resend (o API HTTP compatible con Resend) para correos en vivo de aprobación de socios, comisiones y pagos."],
              ["`EMAIL_FROM`", "Opcional (Texto)", "Dirección de remitente verificada, p. ej. `\"Acme Partners <partners@yourdomain.com>\"`."],
              ["`EMAIL_API_BASE`", "Opcional (Texto)", "Endpoint personalizado compatible con Resend (por defecto `https://api.resend.com`)."],
              ["`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`", "Opcional (Texto)", "Sobrescribe los orígenes de las APIs de pago únicamente al realizar pruebas contra servidores simulados locales o sandbox."],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "Lista de verificación obligatoria de 6 puntos para endurecer producción",
          paragraphs: [
            "Verifica estos seis controles antes de invitar a afiliados externos:",
          ],
          steps: [
            "Rota `SIGNING_SECRET` a un mínimo de 256 bits de entropía criptográfica (`of_sec_` + 64 caracteres hexadecimales) y guarda una copia de respaldo sin conexión en el gestor de contraseñas de tu equipo (rotarlo más adelante invalida las sesiones activas y requiere volver a guardar las claves BYOK cifradas).",
            "Sirve el tráfico exclusivamente mediante HTTPS detrás de Cloudflare TLS 1.2+ para garantizar cookies de sesión `Secure; HttpOnly; SameSite=Lax` y cabeceras HSTS.",
            "Activa la limitación de tasa (Rate Limiting) del WAF de Cloudflare en `/api/auth/*`, `/portal/api/auth/*` y `/v1/sdk/coupons/redeem` (p. ej., 60 solicitudes/min por IP) como complemento a la limitación integrada a nivel de aplicación.",
            "Emite claves API `of_sk_live_...` de mínimo privilegio limitadas a permisos RBAC específicos (`conversions:write` para backends de pago; `programs:read` + `conversions:read` para clientes BI/MCP de solo lectura) — nunca uses claves comodín `*` en servidores de aplicación.",
            "Configura `oidc:<service-account-email>` en los endpoints RTDN de Google Play y verifica los secretos `whsec_...` en cada ruta de webhook de Stripe, Shopify, Paddle y Polar.",
            "Mantén intacta la limpieza de cabeceras de entrada en `apps/self-host/src/index.ts`, la cual elimina las cabeceras no confiables `X-OpenFiliate-Edge-Verified` y `X-OpenFiliate-Restricted-Program` en solicitudes externas.",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "Cómo apuntar los 14 SDKs, Stripe y los webhooks IAP móviles a tu instancia",
      shortTitle: "Configuración de SDKs y webhooks",
      summary:
        "Todos los SDKs y analizadores de webhooks de OpenFiliate son 100 % independientes del alojamiento: basta con sobrescribir un único atributo baseUrl o data-endpoint para dirigir el tráfico a tu Worker autoalojado.",
      sections: {
        "sdk-baseurl-override": {
          heading: "Configuración unificada de `baseUrl` en SDKs web, backend y móviles",
          paragraphs: [
            "El código de tu aplicación permanece idéntico entre OpenFiliate Autoalojado y OpenFiliate Cloud — solo cambia el origen del endpoint (`{{API_ORIGIN}}`):",
          ],
        },
        "inbound-webhook-routes": {
          heading: "Endpoints entrantes de webhooks de facturación y tiendas de apps (Autoalojado)",
          paragraphs: [
            "Registra las URLs de webhooks autoalojados dentro del panel de cada pasarela de pagos o tienda de aplicaciones y guarda el secreto de firma correspondiente en la configuración de tu Programa en `/app`:",
          ],
          table: {
            headers: ["Proveedor", "URL de webhook autoalojado", "Verificación de firma"],
            rows: [
              ["Stripe Billing", "`{{API_ORIGIN}}/v1/ingest/stripe/:token`", "`Stripe-Signature` (HMAC-SHA256 sobre bytes crudos `t=...,v1=...`)"],
              ["Shopify", "`{{API_ORIGIN}}/v1/ingest/shopify/:token`", "`X-Shopify-Hmac-Sha256` (HMAC-SHA256 en base64; excluye artículos `gift_card: true`)"],
              ["Paddle Billing v2", "`{{API_ORIGIN}}/v1/ingest/paddle/:token`", "`Paddle-Signature` (HMAC-SHA256 `ts=...;h1=...`)"],
              ["Polar.sh / Lemon Squeezy", "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`", "Standard Webhooks / HMAC-SHA256 `X-Signature`"],
              ["Apple App Store V2", "`{{API_ORIGIN}}/v1/ingest/apple/:token`", "Cadena X.509 Apple Root G3 `x5c` + ES256 JWS (`signedPayload`)"],
              ["Google Play RTDN", "`{{API_ORIGIN}}/v1/ingest/google_play/:token`", "JWT OIDC RS256 de Google Cloud Pub/Sub (`oidc:<service-account>`)"],
              ["RevenueCat / Adapty", "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`", "Comparación en tiempo constante `Authorization: Bearer <secret>` + aislamiento `SANDBOX`"],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "Operación de libros mayores por partida doble, pagos directos BYOK y bóvedas fiscales",
      shortTitle: "Operaciones contables, BYOK e impuestos",
      summary:
        "Gestiona tareas cron de maduración tras retención, ejecuta pagos directos BYOK vía Stripe Connect, Wise, PayPal o USDC, exporta CSVs de pago masivo y verifica formularios W-9/W-8BEN/DAC7.",
      sections: {
        "maturation-and-workflows": {
          heading: "Cron horario de maduración y Workflows durables",
          paragraphs: [
            "El disparador cron horario (`0 * * * *`) de tu Worker autoalojado revisa las comisiones pendientes cuyo periodo de retención por reembolsos (`holdDays`, 30 días por defecto) ha vencido, vuelve a comprobar el estado antifraude, transfiere fondos de `pending -> payable` dentro de `ProgramLedgerDO` y evalúa ascensos automáticos de nivel VIP.",
            "También puedes ejecutar cualquier flujo de trabajo bajo demanda mediante llamadas REST autenticadas:",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "Rieles directos BYOK frente a liquidación por CSV de pago masivo",
          paragraphs: [
            "Los despliegues autoalojados admiten dos flujos de desembolso con 0 % de comisión de plataforma:",
          ],
          bullets: [
            "**APIs directas automatizadas BYOK (`executeMerchantByokBatch`)**: Guarda tu propia clave restringida de Stripe (`rk_live_...`; escritura en cuentas de Connect, enlaces de cuenta y transferencias, lectura del saldo), token API de Wise + clave RSA de webhook, cliente/secreto OAuth de PayPal Payouts, clave USDC de Circle o webhook de tesorería firmado personalizado dentro de la bóveda de proveedores cifrada con AES-256-GCM. Cada transferencia envía una `Idempotency-Key` determinista para que los reintentos de red jamás generen pagos duplicados.",
            "**Exportación CSV de pago masivo y conciliación manual**: Genera archivos CSV por lotes de Wise, PayPal MassPay o CSV contable genérico desde Consola -> Pagos, súbelos al portal de tu banco o proveedor y marca el lote como liquidado para pasar de `locked -> paid` en `ProgramLedgerDO`.",
            "**Barrera fiscal y retención preventiva del 24 %**: Exige perfiles verificados W-9 / W-8BEN / DAC7 de la UE antes de liberar pagos, aplica automáticamente la retención preventiva del 24 % del IRS en una cuenta contable dedicada cuando corresponda y exporta declaraciones anuales 1099-NEC (umbral OBBBA 2026+ de $2,000) e informes DAC7.",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "Servidor remoto MCP autoalojado (`/v1/mcp`), OpenAPI 3.1 y documentación IA aislada",
      shortTitle: "MCP e IA autoalojados",
      summary:
        "Cada Worker autoalojado de OpenFiliate incluye de serie el servidor completo MCP v2.2 (`2025-11-25`), la especificación OpenAPI 3.1 y los endpoints localizados `llms.txt` / `.md` en tu propio origen.",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "Conectar Claude Code, Cursor y Antigravity a tu Worker autoalojado",
          paragraphs: [
            "A diferencia de las herramientas SaaS que restringen las pasarelas de IA/MCP a planes empresariales en la nube, `@openfiliate/api-engine` integra directamente en tu Worker autoalojado el servidor completo MCP v2.2 sobre Streamable HTTP con 26 herramientas (`POST /v1/mcp` y `/mcp`), los recursos `skill://` de Skills-over-MCP y la interfaz Program Pulse SEP-1865.",
            "Emite una clave API `of_sk_live_...` con permisos acotados en `/app` (por ejemplo, `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`) y apunta tu cliente MCP a `{{API_ORIGIN}}/v1/mcp`:",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Operaciones Día 2: copias de seguridad con D1 Time-Travel, auditorías contables y actualizaciones seguras",
      shortTitle: "Copias de seguridad y actualizaciones",
      summary:
        "Recuperación en un punto en el tiempo con Cloudflare D1 Time Travel, instantáneas portátiles en paquetes JSON con verificación criptográfica, auditorías de invariantes contables y actualizaciones de Workers sin tiempo de inactividad.",
      sections: {
        "backups-and-pitr": {
          heading: "D1 Time Travel automatizado e instantáneas portátiles con suma de verificación",
          paragraphs: [
            "Los datos financieros y de atribución requieren dos capas complementarias de respaldo: recuperación en un punto en el tiempo de SQLite a nivel de infraestructura e instantáneas portátiles a nivel de aplicación:",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "Lista de control para actualizaciones sin tiempo de inactividad",
          paragraphs: [
            "Las migraciones de base de datos de OpenFiliate en `@openfiliate/db` son estrictamente aditivas e idempotentes (`CREATE TABLE IF NOT EXISTS` + comprobación de existencia de columnas), y las clases de Durable Objects conservan intacto su estado SQLite integrado entre despliegues de código del Worker:",
          ],
          steps: [
            "Genera una instantánea portátil (`create-openfiliate export`) y un volcado SQL (`wrangler d1 export`) antes de actualizar versiones mayores o menores.",
            "Descarga la última etiqueta de versión (`git fetch --tags && git checkout vX.Y.Z`) y ejecuta `pnpm install && pnpm typecheck && pnpm test`.",
            "Nunca elimines ni cambies el nombre de las entradas existentes `migrations[].new_sqlite_classes` en `wrangler.jsonc` — añade una nueva etiqueta `tag` de migración únicamente si las notas de la versión introducen explícitamente una nueva clase de Durable Object.",
            "Despliega mediante `npx cf deploy --mode production` o `npx wrangler deploy`, y a continuación ejecuta la herramienta MCP `audit_program_ledger` (o `GET /v1/programs/:id/ledger/audit`) para confirmar `balanced: true` en todos los programas.",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "Desarrollo local, fuzzing contable de 500 ciclos de vida y conectores personalizados",
      shortTitle: "Desarrollo local y extensión",
      summary:
        "Ejecuta todo el monorepo de OpenFiliate sin conexión con SQLite nativo de Node.js y Vitest, escribe analizadores personalizados de webhooks de pago y adapta temas OKLCH y diccionarios en 10 idiomas.",
      sections: {
        "running-tests-and-dev": {
          heading: "Ejecución del monorepo y pruebas fuzz basadas en propiedades del libro mayor",
          paragraphs: [
            "La suite de pruebas de OpenFiliate se ejecuta en menos de 2 segundos sin ninguna dependencia de red externa, utilizando `node:sqlite` nativo de Node (`DatabaseSync(\":memory:\")`) para emular D1 junto con la ejecución real de `ProgramLedgerDO` y `CouponCoordinatorDO`:",
          ],
        },
        "extending-openfiliate": {
          heading: "Añadir analizadores de facturación personalizados y adaptaciones de localización",
          paragraphs: [
            "Dado que `@openfiliate/integrations` normaliza cada procesador de pagos en una única unión discriminada (`NormalizedBillingEvent`: `payment_succeeded` | `refund_or_dispute` | `ignored`), integrar un sistema de facturación interno requiere apenas ~30 líneas de TypeScript puro sin tocar el libro mayor ni las fórmulas de comisiones. Para personalizar textos de la interfaz, sube reemplazos JSON por idioma en Consola -> Configuración del Programa -> Localización (`i18n_overrides_json`) sin necesidad de recompilar el frontend.",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "Guía de contribución, invariantes del libro mayor y divulgación de seguridad (`SECURITY.md`)",
      shortTitle: "Contribución y seguridad",
      summary:
        "Estándares de ingeniería para pull requests, invariantes financieros y criptográficos innegociables y política de divulgación responsable de vulnerabilidades.",
      callouts: [
        {
          title: "Divulgación responsable de vulnerabilidades de seguridad",
          body: "Nunca abras Issues públicos en GitHub sobre vulnerabilidades de autenticación, SSRF, falsificación de webhooks o contabilidad del libro mayor. Reporta cualquier hallazgo de seguridad de forma privada a security@openfiliate.com (acuse de recibo en menos de 24 horas).",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "Invariantes financieros y de seguridad innegociables para colaboradores",
          paragraphs: [
            "Todo pull request que modifique `@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations` o `@openfiliate/api-engine` debe preservar cinco invariantes verificados automáticamente en CI:",
          ],
          bullets: [
            "**Solo unidades monetarias menores en enteros**: Nunca utilices aritmética de coma flotante IEEE-754 para dinero; emplea el redondeo bancario `roundHalfToEven` y el escalado entero `fxRateMicros`.",
            "**Asientos cuadrados por partida doble**: Toda transacción en `ProgramLedgerDO` debe satisfacer `SUM(debits) === SUM(credits)` y jamás permitir que los subsaldos `pending`, `payable` o `locked` caigan por debajo de cero.",
            "**Verificación de webhooks en tiempo constante sobre bytes crudos**: Verifica siempre las firmas HMAC/RSA/ECDSA sobre los bytes exactos de `request.arrayBuffer()` mediante comparación de resúmenes en tiempo constante antes de analizar el JSON.",
            "**Protección SSRF según RFC 6890**: Las entregas salientes de webhooks deben validar las URLs mediante `isSafePublicHttpUrl` (bloqueando loopback, redes privadas RFC 1918, enlace local `169.254.169.254`, IPv6 mapeado desde IPv4, NAT64 `64:ff9b::/96` y Teredo).",
            "**Paridad de claves en los 10 idiomas**: Cualquier cadena de interfaz añadida a `en.json` debe incorporarse simultáneamente en los 10 catálogos de idiomas (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`).",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "Portabilidad sin pérdidas entre OSS autoalojado y OpenFiliate Cloud",
      shortTitle: "Portabilidad OSS ↔ Cloud",
      summary:
        "Migra desde OSS autoalojado hacia OpenFiliate Cloud (o exporta hacia fuera) en cuestión de minutos usando paquetes verificados con SHA-256, sin enlaces de referidos rotos ni pérdida de saldos de creadores.",
      sections: {
        "export-and-import-cloud": {
          heading: "Migración verificada en 2 comandos mediante `create-openfiliate`",
          paragraphs: [
            "Si tu equipo comienza en OSS autoalojado y más adelante desea Pagos Consolidados en Factura Única, las apps de Stripe y Shopify o el Marketplace de Creadores, puedes migrar sin pérdidas sin cambiar ni un solo `referral_handle` ni ningún `code` promocional de tus creadores:",
          ],
          bullets: [
            "**Frontera de seguridad preservada al importar**: OpenFiliate Cloud verifica el `checksum` del paquete, importa de forma idempotente programas, afiliados, slugs de referido, códigos de cupón y saldos iniciales del libro mayor, y elimina deliberadamente los campos `password_hash` en bruto para que ningún registro importado pueda secuestrar cuentas globales de Creator Passport.",
            "**Cero tiempo de inactividad en enlaces**: Apunta el CNAME de tu dominio personalizado de seguimiento o enlaces cortos (`affiliates.yourdomain.com` -> `cname.openfiliate.com`) tras verificar el espacio de trabajo importado en modo Sandbox/Producción.",
          ],
        },
      },
    },
  },
};
