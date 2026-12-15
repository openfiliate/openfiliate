import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const PT_BR_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "Plataforma Cloud",
    editionOssLabel: "Auto-hospedado (código-fonte disponível)",
    ossHeroBadge: "Código-fonte disponível · ELv2 + SDKs MIT",
    ossHeroHeading: "Auto-hospede o OpenFiliate na sua própria edge da Cloudflare.",
    ossHeroBody:
      "Arquitetura, deploy com Wrangler / cf, blindagem de segurança no Dia 1, repasses BYOK, backups D1 Time-Travel e documentação MCP air-gapped para auto-hospedagem de marca única.",
    ossAiPromptTitle: "Prompt de Agente de IA DevOps para Self-Host em 1 Clique",
    ossAiPromptSubtitle:
      "Gere um prompt completo de infraestrutura e blindagem de segurança para que o Claude Code, Cursor ou Antigravity provisione e implante seu Worker auto-hospedado do OpenFiliate de ponta a ponta.",
    ossDeployTargetLabel: "Fluxo de Implantação Self-Host",
    ossRepoLinkLabel: "Repositório GitHub e SDKs MIT",
  },
  categories: {
    "oss-overview": "Open-Source e Arquitetura",
    "oss-deploy": "Implantação e Blindagem",
    "oss-operations": "Operações Dia 2, Repasses e IA",
    "oss-community": "Desenvolvimento, Segurança e Migração",
  },
  guides: {
    "oss-quickstart": {
      title: "Início Rápido Auto-Hospedado em 5 Minutos (CLI e Cloudflare Workers)",
      shortTitle: "Início Rápido Self-Host",
      summary:
        "Inicialize, verifique e implante sua própria instância single-tenant do OpenFiliate em Cloudflare Workers, D1, SQLite Durable Objects e Workflows em menos de cinco minutos.",
      callouts: [
        {
          title: "Zero Bloqueios Artificiais de Recursos no Modo Auto-Hospedado",
          body: "O OpenFiliate Auto-Hospedado roda na sua própria conta da Cloudflare sem limites de conversões, sem teto de parceiros e com 0% de taxa de plataforma sobre repasses para os produtos e lojas da sua própria marca.",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. Pré-requisitos e Diagnóstico de Ambiente",
          paragraphs: [
            "O OpenFiliate Auto-Hospedado executa nativamente na Cloudflare Developer Platform sem contêineres Docker, sem servidores Postgres e sem clusters Redis para manter. Antes de implantar, certifique-se de ter **Node.js >= 22.18**, **pnpm >= 10** e uma conta Cloudflare com o plano Workers Paid ativo (plano base de US$ 5/mês para SQLite Durable Objects e Queues).",
            "Execute o diagnóstico de ambiente integrado do `create-openfiliate` para validar seu runtime Node.js local e as credenciais da CLI da Cloudflare (`cf` ou `wrangler`):",
          ],
        },
        "provision-and-deploy": {
          heading: "2. Provisione o D1, Defina Segredos e Implante na Edge",
          paragraphs: [
            "O OpenFiliate inicializa automaticamente todas as tabelas relacionais no D1 na primeira execução (`autoInitSchema: true`) e provisiona os Durable Objects com SQLite `ProgramLedgerDO`, `CouponCoordinatorDO` e `LiveStreamDO` por meio da tag de migração do seu Worker.",
          ],
          steps: [
            "Crie seu banco de dados D1 (`npx wrangler d1 create my-affiliates-db`), bucket R2 (`my-affiliates-assets`) e Queue (`my-affiliates-events`), e cole o `database_id` em `wrangler.jsonc` (ou deixe o `cloudflare.config.ts` com `cf deploy` vincular os recursos automaticamente).",
            "Defina um `SIGNING_SECRET` de produção de alta entropia (>= 32 caracteres). Com `cf`: coloque `SIGNING_SECRET=...` em `apps/self-host/.env.production` (ignorado pelo Git) e faça o deploy com `npx cf deploy --secrets-file .env.production`, para que o segredo nunca apareça no histórico do shell. Com Wrangler: `npx wrangler secret put SIGNING_SECRET` (o valor é solicitado).",
            "Opcional: antes do deploy, defina `OF_PUBLIC_ORIGIN` com seu endereço público (por exemplo `OF_PUBLIC_ORIGIN=https://partners.example.com`). Os e-mails de lembrete diários, sobre inscrições pendentes e vendas retidas para revisão, usam esse endereço nos botões; sem ele, são enviados sem link.",
            "Faça o deploy com `pnpm run deploy` na raiz do repositório (um `pnpm deploy` simples é um comando nativo do pnpm, não este script), ou com `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`.",
            "Obtenha seu token de configuração. Enquanto não existir o primeiro proprietário, o cadastro em um hostname público exige um token que só você conhece. Defina seu próprio `SETUP_TOKEN` (em `.env.production` ou com `npx wrangler secret put SETUP_TOKEN`), ou derive-o do seu segredo de assinatura: `SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`. Em `localhost` nenhum token é pedido.",
            "Acesse `https://your-worker.workers.dev/auth/signup` para criar a conta administrativa inicial `owner`, criar seu primeiro Programa (`prg_...`) e emitir suas chaves `of_pk_live_...` e `of_sk_live_...`.",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "Matriz de Recursos Open-Source vs. Cloud e Licenciamento (ELv2 + MIT)",
      shortTitle: "Matriz de Edições e Licença",
      summary:
        "Transparência total sobre o que acompanha o OpenFiliate Auto-Hospedado frente ao OpenFiliate Cloud, além de como funcionam o licenciamento `ELv2` do servidor e `MIT` dos SDKs.",
      callouts: [
        {
          title: "Quando Auto-Hospedar vs. Usar o OpenFiliate Cloud",
          body: "Escolha o modo Auto-Hospedado quando exigências estritas de residência de dados determinarem que cada registro no D1 e cada ledger em Durable Object permaneçam dentro da sua própria conta Cloudflare. Escolha o OpenFiliate Cloud quando desejar os apps do Stripe e da Shopify, repasses consolidados em fatura única, domínios personalizados via Cloudflare for SaaS e zero manutenção de Dia 2.",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "Matriz Comparativa de Capacidades Lado a Lado",
          paragraphs: [
            "O OpenFiliate jamais limita a atribuição central, a proteção antifraude ou a contabilidade por partidas dobradas na edição auto-hospedada. As diferenças refletem apenas a operação própria single-tenant frente à infraestrutura gerenciada multi-tenant em rede:",
          ],
          table: {
            headers: [
              "Capacidade",
              "Open-Source Auto-Hospedado (`openfiliate`)",
              "OpenFiliate Cloud (`openfiliate.com`)",
            ],
            rows: [
              [
                "Rastreamento Web First-Party (`of.js` < 4 KB) e Middleware Safari ITP",
                "✅ Incluso (cliques ilimitados)",
                "✅ Incluso (US$ 0 por cliques excedentes)",
              ],
              [
                "Cupons Promocionais Web e Mobile para Criadores (`StoreKit 2`, `Play Billing`, `RevenueCat`)",
                "✅ Incluso (cálculo líquido de taxas de loja de 15%/30%)",
                "✅ Incluso",
              ],
              [
                "Ledger Serializado por Partidas Dobradas (`ProgramLedgerDO`) e Limites Atômicos de Cupom",
                "✅ Incluso",
                "✅ Incluso (células isoladas por tenant)",
              ],
              [
                "13 SDKs Oficiais + Script de Rastreamento (TS, React Native, Python, Go, PHP, Ruby, Java, C#, Rust, Swift, Kotlin, Flutter)",
                "✅ Licença `MIT` (override idêntico de `baseUrl`)",
                "✅ Licença `MIT`",
              ],
              [
                "Remote MCP v2.2 (`/v1/mcp`), OpenAPI 3.1 e `llms.txt`",
                "✅ Incluso no seu próprio domínio",
                "✅ Incluso + OAuth 2.1 DCR Hospedado",
              ],
              [
                "Cofre Fiscal AES-256-GCM (W-9 / W-8BEN / DAC7) e Exportações 1099-NEC",
                "✅ Incluso",
                "✅ Incluso + Reutilização Entre Marcas",
              ],
              [
                "Repasses a Parceiros",
                "APIs Diretas BYOK (Stripe/Wise/PayPal/USDC) + CSVs Mass-Pay",
                "BYOK Direto (taxa US$ 0) + Repasses Consolidados em Fatura Única",
              ],
              [
                "Integrações de Billing e RevOps",
                "Webhooks Assinados (`whsec_...`) e Chaves de API",
                "Além do app do Stripe, do app da Shopify e do plugin do WordPress, conectados pelo console do Cloud (listagens nas lojas em análise)",
              ],
              [
                "Domínios Personalizados e SSL White-Label",
                "Configure na sua própria Zona Cloudflare / Rotas de Worker",
                "CNAME Automatizado via Cloudflare for SaaS + Domínios de Envio SPF/DKIM Próprios",
              ],
              [
                "Creator Passport e Marketplace Público de Parceiros",
                "`/portal` de marca única por implantação",
                "Creator Passport entre marcas (`/passport`) e Marketplace com EPC Verificado",
              ],
              [
                "Backups, Upgrades e SLA",
                "Autogerenciado via Wrangler D1 Time-Travel",
                "Upgrades gerenciados sem indisponibilidade; 99,99% de disponibilidade garantidos apenas no contrato Enterprise",
              ],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "Licença de Servidor `ELv2` e Licença `MIT` para SDKs",
          paragraphs: [
            "O motor de servidor do OpenFiliate (`packages/*`, `apps/self-host` e todo o restante fora de `sdks/`) é licenciado sob a **Elastic License 2.0 (`ELv2`)** padrão, sem modificações:",
          ],
          bullets: [
            "**Permitido (Livre de Royalties)**: Usar, copiar, modificar, distribuir e auto-hospedar o OpenFiliate livremente.",
            "**Não Permitido**: Fornecer o OpenFiliate a terceiros como serviço hospedado ou gerenciado que lhes dê acesso a uma parte substancial de seus recursos; contornar sua funcionalidade de chave de licença; remover seus avisos de licença ou de direitos autorais.",
            "**Licença `MIT` para `sdks/*`**: Tudo em `sdks/`, ou seja, os 13 SDKs e o script de rastreamento (`@openfiliate/tracking-script`, `@openfiliate/sdk-web`, `@openfiliate/sdk-server`, `@openfiliate/sdk-mobile`, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin e Flutter), possui **licença `MIT`** (`sdks/LICENSE`), permitindo empacotá-los e distribuí-los em qualquer aplicativo, inclusive aplicativos comerciais proprietários.",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "Arquitetura Auto-Hospedada: Workers, D1, SQLite Durable Objects e Workflows",
      shortTitle: "Arquitetura do Sistema",
      summary:
        "Como o OpenFiliate elimina condições de corrida e proliferação de contêineres usando Cloudflare Workers, armazenamento relacional D1, SQLite Durable Objects single-threaded e Workflows duráveis.",
      sections: {
        "package-layering": {
          heading: "Camadas de Pacotes em Arquitetura Hexagonal Limpa (`openfiliate/`)",
          paragraphs: [
            "O repositório `openfiliate` é estruturado como um monorepo TypeScript com inversão estrita de dependências para que cálculos financeiros e de atribuição puros nunca dependam de variáveis globais de HTTP ou banco de dados:",
          ],
          table: {
            headers: ["Pacote do Workspace", "Responsabilidade"],
            rows: [
              [
                "`@openfiliate/core`",
                "Núcleo de domínio sem I/O: arredondamento bancário (Banker's rounding), micros cambiais (FX), matriz de atribuição de 10 regras, heurísticas antifraude, tokens de contraste OKLCH, criptografia AES-256-GCM / HMAC, i18n em 10 idiomas e OpenAPI 3.1.",
              ],
              [
                "`@openfiliate/db`",
                "Migrações idempotentes de schema SQLite no D1 (`applyDataPlaneSchema`) e modelos tipados de linhas.",
              ],
              [
                "`@openfiliate/durable-objects`",
                "`ProgramLedgerDO` (ledger serializado por partidas dobradas + outbox transacional), `CouponCoordinatorDO` (trava atômica de `max_redemptions`) e `LiveStreamDO` (eventos WebSocket em tempo real).",
              ],
              [
                "`@openfiliate/integrations`",
                "Verificadores criptográficos e normalizadores de webhooks para Stripe, Shopify, Apple V2 JWS (`x5c`), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy e WooCommerce.",
              ],
              [
                "`@openfiliate/auth`",
                "Gerenciamento de sessões PBKDF2-SHA256 / Better Auth, chaves de API `of_pk_` / `of_sk_` com escopo e RBAC de 6 funções (`owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`).",
              ],
              [
                "`@openfiliate/api-engine`",
                "Roteador HTTP Hono, executor de lotes de repasse BYOK (`executeMerchantByokBatch`) e servidor Streamable HTTP Remote MCP v2.2.",
              ],
              [
                "`@openfiliate/ui` e `@openfiliate/web-app`",
                "Console do Lojista (`/app`), Portal do Parceiro (`/portal`) e Central de Docs (`/docs`) compartilhados em React 19 + TanStack Router + fallbacks SSR.",
              ],
              [
                "`apps/self-host`",
                "Ponto de entrada single-tenant do Cloudflare Worker vinculando D1, R2, KV, Queues, 3 Durable Objects e 4 Cloudflare Workflows.",
              ],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "Por Que SQLite Durable Objects Garantem Zero Corridas de Saldo Negativo",
          paragraphs: [
            "Aplicações tradicionais de afiliados auto-hospedadas sobre Postgres/MySQL sofrem com condições de corrida clássicas do tipo `SELECT SUM(...) -> INSERT payout` quando webhooks simultâneos, reembolsos e pedidos de saque colidem.",
            "No OpenFiliate, toda mutação financeira de um programa passa por uma instância single-threaded do **`ProgramLedgerDO`** indexada por `programId`. Dentro do armazenamento SQLite embarcado do Durable Object, o OpenFiliate impõe atomicamente `SUM(debits) === SUM(credits)` e travas de piso não negativo nos sub-ledgers (`pending`, `payable`, `locked`), gravando um registro de outbox sincronizado de forma idempotente para o D1 (`DB`) para relatórios SQL rápidos entre múltiplos parceiros.",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Implantação em Produção na Cloudflare (CLI `cf` e `wrangler.jsonc`)",
      shortTitle: "Deploy na Cloudflare",
      summary:
        "Implantação passo a passo em produção utilizando `cloudflare.config.ts` (`cf deploy`) ou `wrangler.jsonc` (`wrangler deploy`), incluindo D1, R2, Queues, Workflows e domínios personalizados.",
      sections: {
        "bindings-reference": {
          heading: "Bindings Obrigatórios e Opcionais da Cloudflare",
          paragraphs: [
            "O `SelfHostEnv` do OpenFiliate (`apps/self-host/src/index.ts`) suporta aprimoramento progressivo: a atribuição central, o portal, o console e o ledger funcionam apenas com `DB`, `COUPON_DO`, `LEDGER_DO`, `LIVE_DO` e `SIGNING_SECRET`, enquanto Queues, Workflows, KV e R2 habilitam automação em segundo plano e hospedagem de materiais criativos:",
          ],
          table: {
            headers: ["Vínculo (Binding)", "Tipo", "Obrigatório?", "Finalidade"],
            rows: [
              [
                "`DB`",
                "Banco de Dados D1",
                "Obrigatório",
                "Armazenamento relacional primário para programas, afiliados, cliques, conversões, perfis fiscais e projeções do ledger.",
              ],
              [
                "`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`",
                "SQLite Durable Objects",
                "Obrigatório",
                "Contabilidade serializada por partidas dobradas, limites atômicos de cota de cupons e transmissões ao vivo via SSE/WebSocket.",
              ],
              [
                "`ASSETS`",
                "Workers Static Assets",
                "Recomendado",
                "Serve a SPA compilada em React 19 (`/app`, `/portal`, `/docs`); faz fallback limpo para HTML SSR caso não esteja vinculado.",
              ],
              [
                "`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`",
                "Cloudflare Workflows",
                "Recomendado",
                "Execução durável em múltiplas etapas para maturação do prazo de retenção, exportação de repasses, onboarding de parceiros e retentativas de webhooks.",
              ],
              [
                "`EVENTS_QUEUE`",
                "Cloudflare Queue",
                "Opcional",
                "Buffer assíncrono de ingestão de cliques e webhooks com proteção de fila dead-letter (`*-dlq`).",
              ],
              [
                "`ASSETS_R2` e `CACHE_KV`",
                "Bucket R2 e KV",
                "Opcional",
                "Armazenamento de criativos do media kit e cache de baixa latência na edge para links curtos e configurações.",
              ],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "Implantando e Vinculando um Domínio Personalizado First-Party",
          paragraphs: [
            "Para maximizar a durabilidade de cookies diante do Safari ITP / Firefox ETP e evitar bloqueios por ad-blockers, vincule seu Worker auto-hospedado a um subdomínio na sua própria zona principal (por exemplo, `affiliates.yourdomain.com` ou `partners.yourdomain.com`):",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "Variáveis de Ambiente, Segredos e Blindagem de Segurança no Dia 1",
      shortTitle: "Segredos e Blindagem",
      summary:
        "Referência completa das variáveis de `SelfHostEnv` e verificações obrigatórias de segurança em produção antes de expor sua instância auto-hospedada ao tráfego público da internet.",
      callouts: [
        {
          title: "Nunca Implante com um `SIGNING_SECRET` de Exemplo",
          body: "O `SIGNING_SECRET` assina JWTs de lojistas/parceiros e tokens de conversão do cliente, além de derivar chaves AES-256-GCM para documentos fiscais W-9/W-8BEN criptografados e credenciais de repasse BYOK. O runtime de produção do OpenFiliate rejeita segredos fracos ou valores padrão de exemplo em origens públicas.",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "Referência Completa de Segredos e Variáveis do `SelfHostEnv`",
          paragraphs: [
            "Mantenha segredos fora dos arquivos de configuração: com `cf`, liste-os em um `.env.production` ignorado pelo Git e passe-o com `cf deploy --secrets-file .env.production`; com Wrangler, use `wrangler secret put`. Nunca faça commit de segredos nas `vars` de `cloudflare.config.ts` ou `wrangler.jsonc`:",
          ],
          table: {
            headers: ["Variável / Segredo", "Obrigatório?", "Descrição"],
            rows: [
              [
                "`SIGNING_SECRET`",
                "Obrigatório (Secret)",
                "Segredo aleatório de 32+ bytes (`openssl rand -hex 32`) utilizado para tokens HMAC de sessão e criptografia de cofre AES-256-GCM.",
              ],
              [
                "`SETUP_TOKEN`",
                "Opcional (Secreto)",
                "Token de uso único necessário para criar o primeiro `owner` em um hostname público. Se não for definido, é derivado de `SIGNING_SECRET` (veja o início rápido). Não tem efeito depois que existe um proprietário.",
              ],
              [
                "`OF_PUBLIC_ORIGIN`",
                "Opcional (Texto)",
                "Seu endereço público, por exemplo `https://partners.yourdomain.com`. Os e-mails de lembrete diários (inscrições pendentes, vendas retidas) o usam nos botões. Defina-o no ambiente ao executar `cf deploy`.",
              ],
              [
                "`BRAND_NAME`",
                "Opcional (Texto)",
                "Título padrão de exibição do workspace e do portal (padrão: `\"OpenFiliate Self-Hosted\"`).",
              ],
              [
                "`RESEND_API_KEY`",
                "Opcional (Secret)",
                "Chave bearer do Resend (ou API HTTP compatível com Resend) para envio de e-mails transacionais de aprovação de parceiros, comissões e repasses.",
              ],
              [
                "`EMAIL_FROM`",
                "Opcional (Texto)",
                "Endereço de remetente verificado, ex.: `\"Acme Partners <partners@yourdomain.com>\"`.",
              ],
              [
                "`EMAIL_API_BASE`",
                "Opcional (Texto)",
                "Endpoint personalizado compatível com Resend (padrão: `https://api.resend.com`).",
              ],
              [
                "`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`",
                "Opcional (Texto)",
                "Substitui as origens das APIs de repasse apenas durante testes contra servidores mock locais ou de sandbox.",
              ],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "Checklist Obrigatório de 6 Pontos para Blindagem em Produção",
          paragraphs: [
            "Verifique todos os seis controles antes de convidar afiliados externos:",
          ],
          steps: [
            "Gere um `SIGNING_SECRET` com pelo menos 256 bits de entropia criptográfica (`of_sec_` + 64 caracteres hexadecimais) e guarde um backup offline no gerenciador de senhas da equipe (rotacioná-lo depois invalida sessões ativas e exige salvar novamente chaves BYOK criptografadas).",
            "Sirva exclusivamente via HTTPS atrás do Cloudflare TLS 1.2+ para que cookies de sessão `Secure; HttpOnly; SameSite=Lax` e HSTS sejam impostos.",
            "Ative limitação de taxa (Rate Limiting) no Cloudflare WAF para `/api/auth/*`, `/portal/api/auth/*` e `/v1/sdk/coupons/redeem` (ex.: 60 requisições/min por IP) para complementar a limitação nativa da aplicação.",
            "Emita chaves de API `of_sk_live_...` com privilégio mínimo e escopo RBAC restrito (`conversions:write` para backends de checkout; `programs:read` + `conversions:read` para clientes BI/MCP somente leitura) — nunca utilize chaves curinga `*` em servidores de aplicação.",
            "Configure `oidc:<service-account-email>` nos endpoints RTDN do Google Play e valide segredos `whsec_...` em todas as rotas de webhook de Stripe, Shopify, Paddle e Polar.",
            "Mantenha intacta a remoção de cabeçalhos de entrada em `apps/self-host/src/index.ts` — ela descarta cabeçalhos não confiáveis `X-OpenFiliate-Edge-Verified` e `X-OpenFiliate-Restricted-Program` em requisições externas.",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "Apontando Todos os 14 SDKs, Stripe e Webhooks Mobile IAP para Sua Instância",
      shortTitle: "Setup de SDKs e Webhooks",
      summary:
        "Cada SDK e parser de webhook do OpenFiliate é 100% agnóstico de host — basta substituir um único atributo `baseUrl` ou `data-endpoint` para direcionar o tráfego ao seu Worker auto-hospedado.",
      sections: {
        "sdk-baseurl-override": {
          heading: "Configuração Unificada de `baseUrl` nos SDKs Web, Backend e Mobile",
          paragraphs: [
            "O código da sua aplicação permanece idêntico entre o OpenFiliate Auto-Hospedado e o OpenFiliate Cloud — apenas a origem do endpoint (`{{API_ORIGIN}}`) muda:",
          ],
        },
        "inbound-webhook-routes": {
          heading: "Endpoints Auto-Hospedados de Webhooks de Billing e Lojas de Apps",
          paragraphs: [
            "Registre as URLs de webhook da sua instância auto-hospedada no painel de cada provedor de cobrança ou loja de aplicativos e salve o segredo de assinatura correspondente nas configurações do seu Programa em `/app`:",
          ],
          table: {
            headers: ["Provedor", "URL do Webhook Auto-Hospedado", "Verificação de Assinatura"],
            rows: [
              [
                "Stripe Billing",
                "`{{API_ORIGIN}}/v1/ingest/stripe/:token`",
                "`Stripe-Signature` (`t=...,v1=...` HMAC-SHA256 em bytes brutos)",
              ],
              [
                "Shopify",
                "`{{API_ORIGIN}}/v1/ingest/shopify/:token`",
                "`X-Shopify-Hmac-Sha256` (HMAC-SHA256 em base64; exclui itens com `gift_card: true`)",
              ],
              [
                "Paddle Billing v2",
                "`{{API_ORIGIN}}/v1/ingest/paddle/:token`",
                "`Paddle-Signature` (`ts=...;h1=...` HMAC-SHA256)",
              ],
              [
                "Polar.sh / Lemon Squeezy",
                "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`",
                "Standard Webhooks / `X-Signature` HMAC-SHA256",
              ],
              [
                "Apple App Store V2",
                "`{{API_ORIGIN}}/v1/ingest/apple/:token`",
                "Cadeia X.509 Apple Root G3 `x5c` + ES256 JWS (`signedPayload`)",
              ],
              [
                "Google Play RTDN",
                "`{{API_ORIGIN}}/v1/ingest/google_play/:token`",
                "JWT OIDC RS256 do Google Cloud Pub/Sub (`oidc:<service-account>`)",
              ],
              [
                "RevenueCat / Adapty",
                "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`",
                "`Authorization: Bearer <secret>` em tempo constante + isolamento `SANDBOX`",
              ],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "Operando Ledgers por Partidas Dobradas, Repasses Diretos BYOK e Cofres Fiscais",
      shortTitle: "Operação de Ledger, BYOK e Impostos",
      summary:
        "Gerencie crons de maturação de retenção, execute repasses diretos BYOK via Stripe Connect, Wise, PayPal ou USDC, exporte CSVs Mass-Pay e valide formulários W-9/W-8BEN/DAC7.",
      sections: {
        "maturation-and-workflows": {
          heading: "Cron Horário de Maturação e Workflows Duráveis",
          paragraphs: [
            "O gatilho cron horário do seu Worker auto-hospedado (`0 * * * *`) examina comissões pendentes cujo prazo de retenção para reembolso (`holdDays`, padrão de 30 dias) já expirou, revalida o status antifraude, transfere os fundos de `pending -> payable` dentro do `ProgramLedgerDO` e avalia upgrades automáticos de nível VIP.",
            "Você também pode acionar qualquer workflow sob demanda por chamadas REST autenticadas:",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "Trilhos Diretos BYOK vs. Liquidação por CSV Mass-Pay",
          paragraphs: [
            "Implantações auto-hospedadas oferecem dois fluxos de pagamento com 0% de taxa de plataforma:",
          ],
          bullets: [
            "**APIs Diretas BYOK Automatizadas (`executeMerchantByokBatch`)**: Armazene sua própria chave restrita do Stripe (`rk_live_...`; gravação em contas do Connect, links de conta e transferências, leitura do saldo), token de API da Wise + chave RSA de webhook, client/secret OAuth do PayPal Payouts, chave Circle USDC ou webhook de tesouraria assinado dentro do cofre de provedores criptografado com AES-256-GCM. Cada transferência envia uma `Idempotency-Key` determinística para que retentativas de rede jamais paguem em duplicidade.",
            "**Exportação CSV Mass-Pay e Conciliação Manual**: Gere arquivos CSV em lote para Wise, PayPal MassPay ou Contabilidade Geral em Console -> Repasses, envie ao portal do seu banco/provedor de pagamentos e marque o lote como liquidado para efetuar a transição `locked -> paid` no `ProgramLedgerDO`.",
            "**Trava Fiscal e Retenção na Fonte de 24%**: Exija perfis W-9 / W-8BEN / UE DAC7 verificados antes da liberação de repasses, retenha automaticamente 24% de backup withholding do IRS em uma conta dedicada do ledger quando aplicável e exporte relatórios anuais 1099-NEC (limite OBBBA de US$ 2.000 em 2026+) e DAC7.",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "Servidor Remote MCP Auto-Hospedado (`/v1/mcp`), OpenAPI 3.1 e Docs de IA Air-Gapped",
      shortTitle: "MCP e IA Auto-Hospedados",
      summary:
        "Todo Worker auto-hospedado do OpenFiliate já inclui o servidor completo MCP v2.2 (`2025-11-25`), a especificação OpenAPI 3.1 e endpoints localizados `llms.txt` / `.md` na sua própria origem.",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "Conectando Claude Code, Cursor e Antigravity ao Seu Worker Auto-Hospedado",
          paragraphs: [
            "Diferentemente de ferramentas SaaS que restringem gateways de IA/MCP a planos cloud corporativos, o `@openfiliate/api-engine` embarca o servidor completo Streamable HTTP MCP v2.2 com 24 ferramentas (`POST /v1/mcp` e `/mcp`), recursos Skills-over-MCP `skill://` e a interface SEP-1865 Program Pulse diretamente no seu Worker auto-hospedado.",
            "Emita uma chave de API `of_sk_live_...` com escopo restrito em `/app` (por exemplo, `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`) e aponte seu cliente MCP para `{{API_ORIGIN}}/v1/mcp`:",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Operações Dia 2: Backups D1 Time-Travel, Auditorias de Ledger e Upgrades Seguros",
      shortTitle: "Backups e Upgrades",
      summary:
        "Recuperação point-in-time com Cloudflare D1 Time Travel, snapshots portáteis em pacotes JSON criptográficos, auditorias de invariantes contábeis e upgrades de Worker sem tempo de inatividade.",
      sections: {
        "backups-and-pitr": {
          heading: "D1 Time Travel Automatizado e Snapshots Portáteis com Checksum",
          paragraphs: [
            "Dados financeiros de atribuição exigem duas camadas complementares de backup: recuperação SQLite point-in-time em nível de infraestrutura e snapshots portáteis em nível de aplicação:",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "Checklist de Upgrade Sem Tempo de Inatividade",
          paragraphs: [
            "As migrações de banco de dados do OpenFiliate em `@openfiliate/db` são estritamente aditivas e idempotentes (`CREATE TABLE IF NOT EXISTS` + verificações de existência de colunas), e as classes de Durable Object preservam seu estado SQLite embarcado entre implantações de código do Worker:",
          ],
          steps: [
            "Gere um snapshot portátil (`create-openfiliate export`) e um dump SQL (`wrangler d1 export`) antes de atualizar versões major ou minor.",
            "Baixe a tag de release mais recente (`git fetch --tags && git checkout vX.Y.Z`) e execute `pnpm install && pnpm typecheck && pnpm test`.",
            "Nunca exclua nem renomeie entradas existentes de `migrations[].new_sqlite_classes` no `wrangler.jsonc` — adicione uma nova `tag` de migração somente quando as notas da versão introduzirem explicitamente uma nova classe de Durable Object.",
            "Implante via `npx cf deploy --mode production` ou `npx wrangler deploy` e execute em seguida a ferramenta MCP `audit_program_ledger` (ou `GET /v1/programs/:id/ledger/audit`) para confirmar `balanced: true` em todos os programas.",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "Desenvolvimento Local, Fuzzing de Ledger de 500 Ciclos e Conectores Personalizados",
      shortTitle: "Dev Local e Extensões",
      summary:
        "Execute todo o monorepo do OpenFiliate offline com Node.js SQLite e Vitest, escreva parsers personalizados de webhooks de cobrança e customize temas OKLCH e dicionários em 10 idiomas.",
      sections: {
        "running-tests-and-dev": {
          heading: "Executando o Monorepo e Testes de Fuzzing Baseados em Propriedades do Ledger",
          paragraphs: [
            "A suíte de testes do OpenFiliate roda em menos de 2 segundos sem nenhuma dependência externa de rede, utilizando o `node:sqlite` nativo do Node (`DatabaseSync(\":memory:\")`) para emular o D1 lado a lado com a execução real de `ProgramLedgerDO` e `CouponCoordinatorDO`:",
          ],
        },
        "extending-openfiliate": {
          heading: "Adicionando Parsers Próprios de Billing e Overrides de Localização",
          paragraphs: [
            "Como o `@openfiliate/integrations` normaliza qualquer processador de pagamentos em uma única união discriminada (`NormalizedBillingEvent`: `payment_succeeded` | `refund_or_dispute` | `ignored`), integrar um sistema interno de faturamento leva cerca de 30 linhas de TypeScript puro sem tocar na matemática do ledger ou das comissões. Para localização de interface, envie overrides JSON personalizados por idioma em Console -> Configurações do Programa -> Localização (`i18n_overrides_json`) sem precisar recompilar o frontend.",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "Guia de Contribuição, Invariantes de Ledger e Divulgação de Segurança (`SECURITY.md`)",
      shortTitle: "Contribuição e Segurança",
      summary:
        "Padrões de engenharia para pull requests, invariantes financeiros e criptográficos inegociáveis e política de divulgação responsável de vulnerabilidades.",
      callouts: [
        {
          title: "Divulgação Responsável de Segurança",
          body: "Nunca abra Issues públicas no GitHub para vulnerabilidades de autenticação, SSRF, falsificação de webhooks ou contabilidade do ledger. Relate descobertas de segurança de forma privada para security@openfiliate.com (confirmação de recebimento em até 24 horas).",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "Invariantes Financeiros e de Segurança Inegociáveis para Contribuidores",
          paragraphs: [
            "Todo pull request que altere `@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations` ou `@openfiliate/api-engine` deve preservar cinco invariantes validados na CI:",
          ],
          bullets: [
            "**Apenas Unidades Menores Inteiras**: Nunca utilize ponto flutuante IEEE-754 para valores monetários; use o arredondamento bancário `roundHalfToEven` e o escalonamento inteiro de câmbio `fxRateMicros`.",
            "**Lançamentos Balanceados por Partidas Dobradas**: Toda transação no `ProgramLedgerDO` deve satisfazer `SUM(debits) === SUM(credits)` e jamais levar os sub-saldos `pending`, `payable` ou `locked` abaixo de zero.",
            "**Verificação de Webhooks em Bytes Brutos e Tempo Constante**: Sempre valide assinaturas HMAC/RSA/ECDSA sobre os bytes exatos de `request.arrayBuffer()` usando comparação de digest em tempo constante antes de fazer o parse do JSON.",
            "**Proteção SSRF conforme RFC 6890**: Entregas de webhooks de saída devem validar URLs por meio de `isSafePublicHttpUrl` (bloqueando loopback, RFC 1918, link-local `169.254.169.254`, IPv6 mapeado em IPv4, NAT64 `64:ff9b::/96` e Teredo).",
            "**Paridade de Chaves nos 10 Idiomas**: Qualquer chave de texto de interface adicionada em `en.json` deve ser incluída simultaneamente nos 10 catálogos de idiomas (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`).",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "Portabilidade Sem Perdas Entre o OSS Auto-Hospedado e o OpenFiliate Cloud",
      shortTitle: "Portabilidade OSS ↔ Cloud",
      summary:
        "Migre do OSS Auto-Hospedado para o OpenFiliate Cloud (ou exporte de volta) em minutos usando pacotes verificados por SHA-256, sem quebrar links de indicação nem perder saldos de criadores.",
      sections: {
        "export-and-import-cloud": {
          heading: "Migração Verificada em 2 Comandos via `create-openfiliate`",
          paragraphs: [
            "Se a sua equipe começar no OSS Auto-Hospedado e mais tarde quiser Repasses Consolidados em Fatura Única, os apps do Stripe e da Shopify ou o Marketplace de Criadores, migre sem perdas sem alterar um único `referral_handle` ou `code` promocional de criador:",
          ],
          bullets: [
            "**Fronteira de Segurança Preservada na Importação**: O OpenFiliate Cloud verifica o `checksum` do pacote, importa programas, afiliados, slugs de indicação, códigos de cupom e saldos iniciais do ledger de forma idempotente, e remove intencionalmente campos brutos de `password_hash` para que registros importados de afiliados jamais possam sequestrar Creator Passports globais.",
            "**Zero Indisponibilidade nos Links**: Aponte o CNAME personalizado de rastreamento/links curtos (`affiliates.yourdomain.com` -> `cname.openfiliate.com`) após validar o workspace importado nos modos Sandbox/Produção.",
          ],
        },
      },
    },
  },
};
