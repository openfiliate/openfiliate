import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const FR_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "Plateforme Cloud",
    editionOssLabel: "Auto-hébergé (code source disponible)",
    ossHeroBadge: "Code source disponible · ELv2 + SDK MIT",
    ossHeroHeading: "Auto-hébergez OpenFiliate sur votre propre edge Cloudflare.",
    ossHeroBody:
      "Architecture, déploiement Wrangler / cf, durcissement de sécurité dès le Jour 1, paiements BYOK, sauvegardes D1 Time-Travel et documentation MCP isolée pour l’auto-hébergement mono-marque.",
    ossAiPromptTitle: "Prompt DevOps en 1 clic pour agent IA (Auto-hébergement)",
    ossAiPromptSubtitle:
      "Générez un prompt complet d’infrastructure et de durcissement de sécurité afin que Claude Code, Cursor ou Antigravity provisionne et déploie votre Worker OpenFiliate auto-hébergé de bout en bout.",
    ossDeployTargetLabel: "Workflow de déploiement auto-hébergé",
    ossRepoLinkLabel: "Dépôt GitHub et SDK MIT",
  },
  categories: {
    "oss-overview": "Open-Source et Architecture",
    "oss-deploy": "Déploiement et Durcissement",
    "oss-operations": "Opérations Jour 2, Paiements et IA",
    "oss-community": "Développement, Sécurité et Migration",
  },
  guides: {
    "oss-quickstart": {
      title: "Démarrage rapide en 5 minutes en auto-hébergement (CLI et Cloudflare Workers)",
      shortTitle: "Démarrage auto-hébergé",
      summary:
        "Initialisez, vérifiez et déployez votre propre instance OpenFiliate mono-locataire sur Cloudflare Workers, D1, SQLite Durable Objects et Workflows en moins de cinq minutes.",
      callouts: [
        {
          title: "Aucune bride fonctionnelle artificielle en mode auto-hébergé",
          body: "OpenFiliate Auto-hébergé s’exécute sur votre propre compte Cloudflare sans plafond de conversions, sans limite de partenaires et avec 0 % de frais de plateforme sur les paiements pour les produits et boutiques de votre propre marque.",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. Prérequis et diagnostic d’environnement (Doctor)",
          paragraphs: [
            "OpenFiliate Auto-hébergé fonctionne nativement sur la plateforme développeur Cloudflare sans conteneurs Docker, sans serveurs Postgres et sans clusters Redis à superviser. Avant de déployer, assurez-vous de disposer de **Node.js >= 22.18**, de **pnpm >= 10** et d’un compte Cloudflare avec l’offre Workers Paid activée (forfait de base à 5 $/mois pour SQLite Durable Objects et Queues).",
            "Exécutez l’outil de diagnostic intégré à `create-openfiliate` pour vérifier votre environnement Node.js local ainsi que vos identifiants Cloudflare CLI (`cf` ou `wrangler`) :",
          ],
        },
        "provision-and-deploy": {
          heading: "2. Provisionner D1, configurer les secrets et déployer sur l’Edge",
          paragraphs: [
            "OpenFiliate initialise automatiquement toutes les tables relationnelles dans D1 au premier démarrage (`autoInitSchema: true`) et provisionne les Durable Objects SQLite `ProgramLedgerDO`, `CouponCoordinatorDO` et `LiveStreamDO` via l’étiquette de migration de votre Worker.",
          ],
          steps: [
            "Créez votre base de données D1 (`npx wrangler d1 create my-affiliates-db`), votre bucket R2 (`my-affiliates-assets`) et votre file Queue (`my-affiliates-events`), puis collez le `database_id` dans `wrangler.jsonc` (ou laissez `cloudflare.config.ts` avec `cf deploy` lier automatiquement les ressources).",
            "Définissez un `SIGNING_SECRET` de production à haute entropie (>= 32 caractères). Avec `cf` : placez `SIGNING_SECRET=...` dans `apps/self-host/.env.production` (ignoré par Git) et déployez avec `npx cf deploy --secrets-file .env.production`, pour que le secret n'apparaisse jamais dans l'historique de votre shell. Avec Wrangler : `npx wrangler secret put SIGNING_SECRET` (la valeur vous est demandée).",
            "Facultatif : avant de déployer, définissez `OF_PUBLIC_ORIGIN` sur votre adresse publique (par exemple `OF_PUBLIC_ORIGIN=https://partners.example.com`). Les e-mails de rappel quotidiens, sur les candidatures en attente et les ventes retenues pour vérification, l'utilisent pour leurs boutons ; sans elle, ils sont envoyés sans lien.",
            "Déployez avec `pnpm run deploy` depuis la racine du dépôt (un simple `pnpm deploy` est une commande intégrée de pnpm, pas ce script), ou avec `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`.",
            "Récupérez votre jeton d'installation. Tant qu'aucun premier propriétaire n'existe, l'inscription sur un nom d'hôte public exige un jeton que vous seul connaissez. Définissez votre propre `SETUP_TOKEN` (dans `.env.production` ou via `npx wrangler secret put SETUP_TOKEN`), ou dérivez-le de votre secret de signature : `SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`. Sur `localhost`, aucun jeton n'est demandé.",
            "Ouvrez `https://your-worker.workers.dev/auth/signup` pour créer le premier compte administrateur `owner`, créer votre premier Programme (`prg_...`) et générer vos clés `of_pk_live_...` et `of_sk_live_...`.",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "Matrice fonctionnelle Open-Source vs. Cloud et licences (ELv2 + MIT)",
      shortTitle: "Comparatif et licences",
      summary:
        "Transparence totale sur ce qui est inclus dans OpenFiliate Auto-hébergé par rapport à OpenFiliate Cloud, ainsi que le fonctionnement de la licence serveur ELv2 et de la licence MIT des SDK.",
      callouts: [
        {
          title: "Quand choisir l’auto-hébergement vs. OpenFiliate Cloud",
          body: "Choisissez l’édition Auto-hébergée lorsque des exigences strictes de souveraineté des données imposent que chaque ligne D1 et chaque grand livre Durable Object résident dans votre propre compte Cloudflare. Choisissez OpenFiliate Cloud lorsque vous souhaitez des applications Stripe et Shopify, des paiements consolidés sur facture unique, des domaines personnalisés Cloudflare for SaaS et zéro maintenance au quotidien.",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "Matrice comparative des fonctionnalités côte à côte",
          paragraphs: [
            "OpenFiliate ne bride jamais l’attribution principale, la protection anti-fraude ni la comptabilité en partie double dans l’édition auto-hébergée. Les différences reflètent l’exploitation autonome mono-locataire face à une infrastructure réseau mutualisée et gérée :",
          ],
          table: {
            headers: ["Fonctionnalité", "Open-Source Auto-hébergé (`openfiliate`)", "OpenFiliate Cloud (`openfiliate.com`)"],
            rows: [
              ["Suivi web first-party (`of.js` < 4 KB) et middleware Safari ITP", "✅ Inclus (clics illimités)", "✅ Inclus (0 $ de hors-forfait clics)"],
              ["Codes promo créateurs web et mobiles (`StoreKit 2`, `Play Billing`, `RevenueCat`)", "✅ Inclus (calcul net après frais stores 15 %/30 %)", "✅ Inclus"],
              ["Grand livre sérialisé en partie double (`ProgramLedgerDO`) et plafonds atomiques de coupons", "✅ Inclus", "✅ Inclus (cellules locataires isolées)"],
              ["13 SDK officiels + script de suivi (TS, React Native, Python, Go, PHP, Ruby, Java, C#, Rust, Swift, Kotlin, Flutter)", "✅ Licence MIT (même surcharge `baseUrl`)", "✅ Licence MIT"],
              ["MCP distant v2.2 (`/v1/mcp`), OpenAPI 3.1 et `llms.txt`", "✅ Inclus sur votre propre domaine", "✅ Inclus + OAuth 2.1 DCR hébergé"],
              ["Coffre-fort fiscal AES-256-GCM W-9 / W-8BEN / DAC7 et exports 1099-NEC", "✅ Inclus", "✅ Inclus + réutilisation inter-marques"],
              ["Paiements partenaires", "API directes BYOK (Stripe/Wise/PayPal/USDC) + CSV de paiement groupé", "BYOK direct (0 $ de frais) + Paiements consolidés sur facture unique"],
              ["Intégrations facturation et RevOps", "Webhooks signés (`whsec_...`) et clés API", "En plus, l'application Stripe, l'application Shopify et l'extension WordPress, connectées depuis la console Cloud (fiches des boutiques en cours de validation)"],
              ["Domaines personnalisés et SSL marque blanche", "Configuration sur votre propre zone / routes Worker Cloudflare", "CNAME automatisé Cloudflare for SaaS + domaines d’envoi SPF/DKIM personnalisés"],
              ["Creator Passport et Marketplace publique de partenaires", "`/portal` mono-marque par déploiement", "Creator Passport inter-marques (`/passport`) et Marketplace EPC vérifié"],
              ["Sauvegardes, mises à jour et SLA", "Auto-géré via Wrangler D1 Time-Travel", "Mises à jour gérées sans interruption ; disponibilité de 99,99 % garantie uniquement dans le contrat Enterprise"],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "Licence serveur ELv2 et licence MIT pour les SDK",
          paragraphs: [
            "Le moteur serveur d’OpenFiliate (`packages/*`, `apps/self-host` et tout le reste hors de `sdks/`) est distribué sous la **Elastic License 2.0 (ELv2)** standard, sans modification :",
          ],
          bullets: [
            "**Autorisé (sans redevance)** : Utiliser, copier, modifier, distribuer et auto-héberger librement OpenFiliate.",
            "**Non autorisé** : Fournir OpenFiliate à des tiers sous forme de service hébergé ou géré leur donnant accès à une part substantielle de ses fonctionnalités ; contourner sa fonctionnalité de clé de licence ; supprimer ses mentions de licence ou de droits d’auteur.",
            "**Licence MIT pour `sdks/*`** : Tout ce qui se trouve sous `sdks/`, soit les 13 SDK et le script de suivi (`@openfiliate/tracking-script`, `@openfiliate/sdk-web`, `@openfiliate/sdk-server`, `@openfiliate/sdk-mobile`, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin et Flutter), est sous **licence MIT** (`sdks/LICENSE`) : vous pouvez donc les intégrer et les distribuer dans n’importe quelle application, y compris des applications commerciales propriétaires.",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "Architecture auto-hébergée : Workers, D1, SQLite Durable Objects et Workflows",
      shortTitle: "Architecture système",
      summary:
        "Comment OpenFiliate élimine les conditions de concurrence et la prolifération de conteneurs grâce à Cloudflare Workers, au stockage relationnel D1, aux SQLite Durable Objects mono-thread et aux Workflows durables.",
      sections: {
        "package-layering": {
          heading: "Découpage hexagonal propre des paquets (`openfiliate/`)",
          paragraphs: [
            "Le dépôt `openfiliate` est structuré comme un monorepo TypeScript à inversion stricte des dépendances afin que les calculs financiers et d’attribution purs ne dépendent jamais d’objets globaux HTTP ou de bases de données :",
          ],
          table: {
            headers: ["Paquet du workspace", "Responsabilité"],
            rows: [
              ["`@openfiliate/core`", "Noyau métier sans E/S (Zero-IO) : arrondi bancaire, micros de change (FX), matrice d’attribution à 10 règles, heuristiques anti-fraude, jetons de contraste OKLCH, cryptographie AES-256-GCM / HMAC, i18n en 10 langues et OpenAPI 3.1."],
              ["`@openfiliate/db`", "Migrations idempotentes du schéma SQLite D1 (`applyDataPlaneSchema`) et modèles de lignes typés."],
              ["`@openfiliate/durable-objects`", "`ProgramLedgerDO` (grand livre sérialisé en partie double + boîte d’envoi transactionnelle), `CouponCoordinatorDO` (contrôle atomique de `max_redemptions`) et `LiveStreamDO` (événements WebSocket en temps réel)."],
              ["`@openfiliate/integrations`", "Vérificateurs cryptographiques et normaliseurs de webhooks pour Stripe, Shopify, Apple V2 JWS (`x5c`), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy et WooCommerce."],
              ["`@openfiliate/auth`", "Gestion des sessions PBKDF2-SHA256 / Better Auth, clés API `of_pk_` / `of_sk_` à portée restreinte et RBAC à 6 rôles (`owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`)."],
              ["`@openfiliate/api-engine`", "Routeur HTTP Hono, exécuteur de lots de paiements BYOK (`executeMerchantByokBatch`) et serveur distant MCP v2.2 en Streamable HTTP."],
              ["`@openfiliate/ui` & `@openfiliate/web-app`", "Console Marchand (`/app`), Portail Partenaire (`/portal`) et Hub Documentaire (`/docs`) partagés en React 19 + TanStack Router avec repli SSR."],
              ["`apps/self-host`", "Point d’entrée Cloudflare Worker mono-locataire reliant D1, R2, KV, Queues, 3 Durable Objects et 4 Cloudflare Workflows."],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "Pourquoi les SQLite Durable Objects garantissent zéro course critique à solde négatif",
          paragraphs: [
            "Les applications d’affiliation auto-hébergées traditionnelles basées sur Postgres ou MySQL subissent les classiques conditions de concurrence `SELECT SUM(...) -> INSERT payout` lorsque des webhooks simultanés, des remboursements et des demandes de retrait entrent en collision.",
            "Dans OpenFiliate, chaque mutation financière d’un programme transite par une instance mono-thread **`ProgramLedgerDO`** indexée par `programId`. Au sein du stockage SQLite embarqué du Durable Object, OpenFiliate impose de manière atomique `SUM(debits) === SUM(credits)` ainsi que des garde-fous de solde positif sur chaque sous-compte (`pending`, `payable`, `locked`), tout en écrivant un enregistrement outbox répliqué de façon idempotente vers D1 (`DB`) pour des rapports SQL multi-partenaires ultra-rapides.",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Déploiement en production sur Cloudflare (CLI `cf` et `wrangler.jsonc`)",
      shortTitle: "Déploiement Cloudflare",
      summary:
        "Déploiement pas à pas en production via `cloudflare.config.ts` (`cf deploy`) ou `wrangler.jsonc` (`wrangler deploy`), incluant D1, R2, Queues, Workflows et les domaines personnalisés.",
      sections: {
        "bindings-reference": {
          heading: "Liaisons (Bindings) Cloudflare requises et optionnelles",
          paragraphs: [
            "L’environnement `SelfHostEnv` d’OpenFiliate (`apps/self-host/src/index.ts`) prend en charge l’amélioration progressive : l’attribution, le portail, la console et le grand livre fonctionnent avec seulement `DB`, `COUPON_DO`, `LEDGER_DO`, `LIVE_DO` et `SIGNING_SECRET`, tandis que Queues, Workflows, KV et R2 débloquent l’automatisation en arrière-plan et l’hébergement des ressources créatives :",
          ],
          table: {
            headers: ["Binding", "Type", "Requis ?", "Rôle"],
            rows: [
              ["`DB`", "Base de données D1", "Requis", "Stockage relationnel principal pour les programmes, affiliés, clics, conversions, profils fiscaux et projections comptables."],
              ["`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`", "SQLite Durable Objects", "Requis", "Comptabilité sérialisée en partie double, quotas atomiques de coupons et diffusions temps réel SSE/WebSocket."],
              ["`ASSETS`", "Workers Static Assets", "Recommandé", "Sert la SPA React 19 compilée (`/app`, `/portal`, `/docs`) ; bascule proprement sur le rendu HTML SSR si non lié."],
              ["`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`", "Cloudflare Workflows", "Recommandé", "Exécution durable multi-étapes pour la maturation après période de rétention, l’export des paiements, l’intégration partenaire et les relances de webhooks."],
              ["`EVENTS_QUEUE`", "Cloudflare Queue", "Optionnel", "Tampon d’ingestion asynchrone des clics et webhooks avec protection par file de lettres mortes (`*-dlq`)."],
              ["`ASSETS_R2` & `CACHE_KV`", "Bucket R2 et KV", "Optionnel", "Stockage des visuels du kit média et mise en cache edge à faible latence des liens courts et de la configuration."],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "Déploiement et attachement d’un domaine personnalisé first-party",
          paragraphs: [
            "Afin de maximiser la durée de vie des cookies face à Safari ITP / Firefox ETP et d’éviter le blocage par les bloqueurs de publicités, associez votre Worker auto-hébergé à un sous-domaine de votre propre zone principale (par exemple `affiliates.yourdomain.com` ou `partners.yourdomain.com`) :",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "Variables d’environnement, secrets et durcissement de sécurité dès le Jour 1",
      shortTitle: "Secrets et durcissement",
      summary:
        "Référence complète des variables SelfHostEnv et vérifications de sécurité obligatoires en production avant d’exposer votre instance auto-hébergée au trafic public sur Internet.",
      callouts: [
        {
          title: "Ne déployez jamais avec un SIGNING_SECRET par défaut",
          body: "SIGNING_SECRET signe les JWT marchands et partenaires ainsi que les jetons de conversion clients, et dérive les clés AES-256-GCM protégeant les numéros fiscaux W-9/W-8BEN chiffrés et les identifiants de paiement BYOK. L’exécution en production d’OpenFiliate rejette tout secret faible ou générique sur les origines publiques.",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "Référence complète des secrets et variables `SelfHostEnv`",
          paragraphs: [
            "Gardez les secrets hors des fichiers de configuration : avec `cf`, listez-les dans un `.env.production` ignoré par Git et passez-le avec `cf deploy --secrets-file .env.production` ; avec Wrangler, utilisez `wrangler secret put`. Ne committez jamais de secrets dans les `vars` de `cloudflare.config.ts` ou `wrangler.jsonc` :",
          ],
          table: {
            headers: ["Variable / Secret", "Requis ?", "Description"],
            rows: [
              ["`SIGNING_SECRET`", "Requis (Secret)", "Secret aléatoire de 32+ octets (`openssl rand -hex 32`) utilisé pour les jetons de session HMAC et le chiffrement AES-256-GCM du coffre-fort."],
              ["`SETUP_TOKEN`", "Optionnel (Secret)", "Jeton à usage unique requis pour créer le premier `owner` sur un nom d'hôte public. S'il n'est pas défini, il est dérivé de `SIGNING_SECRET` (voir le démarrage rapide). Sans effet une fois qu'un propriétaire existe."],
              ["`OF_PUBLIC_ORIGIN`", "Optionnel (Texte)", "Votre adresse publique, par exemple `https://partners.yourdomain.com`. Les e-mails de rappel quotidiens (candidatures en attente, ventes retenues) l'utilisent pour leurs boutons. Définissez-la dans l'environnement lorsque vous lancez `cf deploy`."],
              ["`BRAND_NAME`", "Optionnel (Texte)", "Titre d’affichage par défaut de l’espace de travail et du portail (`\"OpenFiliate Self-Hosted\"` par défaut)."],
              ["`RESEND_API_KEY`", "Optionnel (Secret)", "Clé Bearer Resend (ou API HTTP compatible Resend) pour l’envoi des e-mails d’approbation partenaire, de commissions et de paiements."],
              ["`EMAIL_FROM`", "Optionnel (Texte)", "Adresse d’expéditeur vérifiée, par ex. `\"Acme Partners <partners@yourdomain.com>\"`."],
              ["`EMAIL_API_BASE`", "Optionnel (Texte)", "Point de terminaison personnalisé compatible Resend (`https://api.resend.com` par défaut)."],
              ["`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`", "Optionnel (Texte)", "Remplace les URL d’API de paiement en amont uniquement lors de tests face à des serveurs simulés locaux ou sandbox."],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "Checklist obligatoire en 6 points pour le durcissement en production",
          paragraphs: [
            "Vérifiez ces six contrôles de sécurité avant d’inviter des affiliés externes :",
          ],
          steps: [
            "Générez un `SIGNING_SECRET` d’au moins 256 bits d’entropie cryptographique (`of_sec_` + 64 caractères hexadécimaux) et conservez-en une sauvegarde hors ligne dans le gestionnaire de mots de passe de votre équipe (une rotation ultérieure invalide les sessions actives et impose de réenregistrer les clés BYOK chiffrées).",
            "Servez le trafic exclusivement en HTTPS derrière Cloudflare TLS 1.2+ afin d’imposer les cookies de session `Secure; HttpOnly; SameSite=Lax` ainsi que l’en-tête HSTS.",
            "Activez la limitation de débit (Rate Limiting) du WAF Cloudflare sur `/api/auth/*`, `/portal/api/auth/*` et `/v1/sdk/coupons/redeem` (par ex. 60 requêtes/min par IP) en complément de la limitation applicative intégrée.",
            "Émettez des clés API `of_sk_live_...` suivant le principe du moindre privilège et limitées à des permissions RBAC précises (`conversions:write` pour vos backends de paiement ; `programs:read` + `conversions:read` pour les clients BI/MCP en lecture seule) — n’utilisez jamais de clés génériques `*` sur vos serveurs applicatifs.",
            "Configurez `oidc:<service-account-email>` sur les points de terminaison Google Play RTDN et vérifiez les secrets `whsec_...` sur chaque route webhook Stripe, Shopify, Paddle et Polar.",
            "Conservez intact le nettoyage des en-têtes entrants dans `apps/self-host/src/index.ts` — il supprime les en-têtes non fiables `X-OpenFiliate-Edge-Verified` et `X-OpenFiliate-Restricted-Program` sur toutes les requêtes externes.",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "Connecter les 14 SDK, Stripe et les webhooks IAP mobiles à votre instance",
      shortTitle: "Configuration SDK et webhooks",
      summary:
        "Chaque SDK et analyseur de webhook OpenFiliate est 100 % indépendant de l’hébergement — remplacez un unique attribut baseUrl ou data-endpoint pour router le trafic vers votre Worker auto-hébergé.",
      sections: {
        "sdk-baseurl-override": {
          heading: "Configuration unifiée de `baseUrl` sur les SDK Web, Backend et Mobiles",
          paragraphs: [
            "Le code de votre application reste strictement identique entre OpenFiliate Auto-hébergé et OpenFiliate Cloud — seule l’origine du point de terminaison (`{{API_ORIGIN}}`) change :",
          ],
        },
        "inbound-webhook-routes": {
          heading: "Points de terminaison entrants pour les webhooks de facturation et d’app stores",
          paragraphs: [
            "Enregistrez les URL de webhooks auto-hébergés dans chaque tableau de bord de facturation ou de boutique d’applications, puis sauvegardez le secret de signature correspondant dans les paramètres de votre Programme sur `/app` :",
          ],
          table: {
            headers: ["Prestataire", "URL du webhook auto-hébergé", "Vérification de signature"],
            rows: [
              ["Stripe Billing", "`{{API_ORIGIN}}/v1/ingest/stripe/:token`", "`Stripe-Signature` (`t=...,v1=...` HMAC-SHA256 sur octets bruts)"],
              ["Shopify", "`{{API_ORIGIN}}/v1/ingest/shopify/:token`", "`X-Shopify-Hmac-Sha256` (HMAC-SHA256 en base64 ; exclut les articles `gift_card: true`)"],
              ["Paddle Billing v2", "`{{API_ORIGIN}}/v1/ingest/paddle/:token`", "`Paddle-Signature` (`ts=...;h1=...` HMAC-SHA256)"],
              ["Polar.sh / Lemon Squeezy", "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`", "Standard Webhooks / `X-Signature` HMAC-SHA256"],
              ["Apple App Store V2", "`{{API_ORIGIN}}/v1/ingest/apple/:token`", "Chaîne X.509 Apple Root G3 `x5c` + ES256 JWS (`signedPayload`)"],
              ["Google Play RTDN", "`{{API_ORIGIN}}/v1/ingest/google_play/:token`", "JWT OIDC RS256 Google Cloud Pub/Sub (`oidc:<service-account>`)"],
              ["RevenueCat / Adapty", "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`", "Comparaison à temps constant `Authorization: Bearer <secret>` + isolation `SANDBOX`"],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "Exploitation du grand livre en partie double, paiements directs BYOK et coffres fiscaux",
      shortTitle: "Grand livre, BYOK et fiscalité",
      summary:
        "Gérez les tâches cron de maturation après période de rétention, exécutez des paiements directs BYOK via Stripe Connect, Wise, PayPal ou USDC, exportez des CSV groupés et vérifiez les formulaires W-9/W-8BEN/DAC7.",
      sections: {
        "maturation-and-workflows": {
          heading: "Cron horaire de maturation et Workflows durables",
          paragraphs: [
            "Le déclencheur cron horaire (`0 * * * *`) de votre Worker auto-hébergé analyse les commissions en attente dont la période de rétention pour remboursement (`holdDays`, 30 jours par défaut) est écoulée, revérifie le statut anti-fraude, transfère les fonds de `pending -> payable` dans `ProgramLedgerDO` et évalue les passages automatiques aux paliers VIP.",
            "Vous pouvez également déclencher n’importe quel workflow à la demande via des appels REST authentifiés :",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "Rails directs BYOK vs. règlement par CSV de paiement groupé",
          paragraphs: [
            "Les déploiements auto-hébergés prennent en charge deux workflows de décaissement à 0 % de frais de plateforme :",
          ],
          bullets: [
            "**API directes automatisées BYOK (`executeMerchantByokBatch`)** : Stockez votre propre clé Stripe restreinte (`rk_live_...` ; écriture sur les comptes Connect, liens de compte et virements, lecture du solde), jeton API Wise + clé RSA de webhook, identifiant/secret OAuth PayPal Payouts, clé Circle USDC ou webhook de trésorerie signé personnalisé dans le coffre-fort chiffré en AES-256-GCM. Chaque virement transmet une `Idempotency-Key` déterministe afin que les nouvelles tentatives réseau ne provoquent jamais de double paiement.",
            "**Export CSV de paiement groupé et rapprochement manuel** : Générez des fichiers CSV par lot Wise, PayPal MassPay ou CSV comptable générique depuis Console -> Paiements, importez-les sur votre portail bancaire ou de paiement, puis marquez le lot comme réglé afin d’effectuer la transition `locked -> paid` dans `ProgramLedgerDO`.",
            "**Contrôle fiscal et retenue préventive de 24 %** : Exigez des profils W-9 / W-8BEN / DAC7 UE vérifiés avant tout déblocage de fonds, prélevez automatiquement la retenue à la source IRS de 24 % sur un compte auxiliaire dédié lorsque requis, et exportez en fin d’année les déclarations 1099-NEC (seuil OBBBA 2026+ de 2 000 $) et DAC7.",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "Serveur MCP distant auto-hébergé (`/v1/mcp`), OpenAPI 3.1 et documentation IA isolée",
      shortTitle: "MCP et IA auto-hébergés",
      summary:
        "Chaque Worker OpenFiliate auto-hébergé embarque le serveur complet MCP v2.2 (`2025-11-25`), la spécification OpenAPI 3.1 et les points de terminaison localisés `llms.txt` / `.md` sur votre propre origine.",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "Connecter Claude Code, Cursor et Antigravity à votre Worker auto-hébergé",
          paragraphs: [
            "Contrairement aux solutions SaaS qui réservent les passerelles IA/MCP aux forfaits cloud Entreprise, `@openfiliate/api-engine` intègre directement dans votre Worker auto-hébergé le serveur complet MCP v2.2 en Streamable HTTP doté de 24 outils (`POST /v1/mcp` et `/mcp`), les ressources `skill://` Skills-over-MCP ainsi que l’interface SEP-1865 Program Pulse.",
            "Créez une clé API `of_sk_live_...` à portée restreinte dans `/app` (par exemple `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`) et pointez votre client MCP vers `{{API_ORIGIN}}/v1/mcp` :",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Opérations Jour 2 : sauvegardes D1 Time-Travel, audits du grand livre et mises à jour sûres",
      shortTitle: "Sauvegardes et mises à jour",
      summary:
        "Restauration à un instant donné avec Cloudflare D1 Time Travel, instantanés portables en bundles JSON signés, audits des invariants comptables et mises à jour Worker sans interruption.",
      sections: {
        "backups-and-pitr": {
          heading: "D1 Time Travel automatisé et instantanés portables avec somme de contrôle",
          paragraphs: [
            "Les données financières d’attribution exigent deux niveaux de sauvegarde complémentaires : une restauration SQLite à un instant donné au niveau de l’infrastructure et des instantanés portables au niveau applicatif :",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "Checklist de mise à jour sans interruption de service",
          paragraphs: [
            "Les migrations de base de données OpenFiliate dans `@openfiliate/db` sont strictement additives et idempotentes (`CREATE TABLE IF NOT EXISTS` + vérification d’existence des colonnes), et les classes Durable Objects conservent intact leur état SQLite embarqué lors des déploiements du code Worker :",
          ],
          steps: [
            "Réalisez un instantané portable (`create-openfiliate export`) ainsi qu’un export SQL (`wrangler d1 export`) avant toute montée de version majeure ou mineure.",
            "Récupérez la dernière étiquette de version (`git fetch --tags && git checkout vX.Y.Z`), puis exécutez `pnpm install && pnpm typecheck && pnpm test`.",
            "Ne supprimez ni ne renommez jamais les entrées existantes `migrations[].new_sqlite_classes` dans `wrangler.jsonc` — n’ajoutez une nouvelle étiquette `tag` de migration que si les notes de version introduisent explicitement une nouvelle classe de Durable Object.",
            "Déployez via `npx cf deploy --mode production` ou `npx wrangler deploy`, puis lancez l’outil MCP `audit_program_ledger` (ou `GET /v1/programs/:id/ledger/audit`) afin de confirmer `balanced: true` sur l’ensemble des programmes.",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "Développement local, fuzzing du grand livre sur 500 cycles de vie et connecteurs sur mesure",
      shortTitle: "Développement local et extension",
      summary:
        "Exécutez l’intégralité du monorepo OpenFiliate hors ligne avec SQLite natif de Node.js et Vitest, écrivez des analyseurs personnalisés de webhooks de paiement et adaptez les thèmes OKLCH et les dictionnaires en 10 langues.",
      sections: {
        "running-tests-and-dev": {
          heading: "Exécution du monorepo et tests de fuzzing basés sur les propriétés du grand livre",
          paragraphs: [
            "La suite de tests d’OpenFiliate s’exécute en moins de 2 secondes sans aucune dépendance réseau externe grâce au module natif `node:sqlite` de Node (`DatabaseSync(\":memory:\")`) qui émule D1 aux côtés de l’exécution réelle de `ProgramLedgerDO` et `CouponCoordinatorDO` :",
          ],
        },
        "extending-openfiliate": {
          heading: "Ajout d’analyseurs de facturation personnalisés et de surcharges de traduction",
          paragraphs: [
            "Puisque `@openfiliate/integrations` normalise chaque prestataire de paiement vers une unique union discriminée (`NormalizedBillingEvent` : `payment_succeeded` | `refund_or_dispute` | `ignored`), l’ajout d’un système de facturation interne ne demande qu’environ 30 lignes de TypeScript pur sans toucher au grand livre ni aux formules de commissions. Pour personnaliser les traductions de l’interface, importez vos surcharges JSON par langue dans Console -> Paramètres du Programme -> Localisation (`i18n_overrides_json`) sans recompiler le frontend.",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "Guide de contribution, invariants comptables et politique de divulgation de sécurité (`SECURITY.md`)",
      shortTitle: "Contribution et sécurité",
      summary:
        "Standards d’ingénierie pour les pull requests, invariants financiers et cryptographiques non négociables, et politique de divulgation responsable des vulnérabilités.",
      callouts: [
        {
          title: "Divulgation responsable des vulnérabilités de sécurité",
          body: "N’ouvrez jamais d’Issues publiques sur GitHub pour des failles d’authentification, de SSRF, de falsification de webhooks ou de comptabilité du grand livre. Signalez toute vulnérabilité en privé à security@openfiliate.com (accusé de réception sous 24 heures).",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "Invariants financiers et de sécurité non négociables pour les contributeurs",
          paragraphs: [
            "Chaque pull request modifiant `@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations` ou `@openfiliate/api-engine` doit préserver cinq invariants vérifiés en intégration continue (CI) :",
          ],
          bullets: [
            "**Unités monétaires mineures entières uniquement** : N’utilisez jamais de calcul en virgule flottante IEEE-754 pour des montants financiers ; utilisez l’arrondi bancaire `roundHalfToEven` et la mise à l’échelle entière `fxRateMicros`.",
            "**Écritures équilibrées en partie double** : Toute transaction dans `ProgramLedgerDO` doit respecter `SUM(debits) === SUM(credits)` et ne jamais faire passer les sous-soldes `pending`, `payable` ou `locked` en dessous de zéro.",
            "**Vérification de webhooks à temps constant sur octets bruts** : Vérifiez systématiquement les signatures HMAC/RSA/ECDSA sur les octets exacts de `request.arrayBuffer()` par comparaison à temps constant avant d’analyser le JSON.",
            "**Protection SSRF conforme à la RFC 6890** : Les envois sortants de webhooks doivent valider chaque URL via `isSafePublicHttpUrl` (bloquant le bouclage local, les réseaux privés RFC 1918, le lien local `169.254.169.254`, l’IPv6 mappé IPv4, le NAT64 `64:ff9b::/96` et Teredo).",
            "**Parité des clés sur les 10 langues** : Toute chaîne d’interface ajoutée à `en.json` doit être ajoutée dans l’ensemble des 10 catalogues linguistiques (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`).",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "Portabilité sans perte entre l’édition OSS auto-hébergée et OpenFiliate Cloud",
      shortTitle: "Portabilité OSS ↔ Cloud",
      summary:
        "Passez de l’édition OSS auto-hébergée à OpenFiliate Cloud (ou exportez vos données) en quelques minutes grâce à des bundles vérifiés par SHA-256, sans aucun lien de parrainage rompu ni perte de soldes créateurs.",
      sections: {
        "export-and-import-cloud": {
          heading: "Migration vérifiée en 2 commandes via `create-openfiliate`",
          paragraphs: [
            "Si votre équipe démarre sur l’édition OSS auto-hébergée et souhaite ultérieurement bénéficier des Paiements Consolidés sur Facture Unique, des applications Stripe et Shopify ou de la Marketplace de Créateurs, migrez sans aucune perte et sans modifier un seul `referral_handle` ni aucun `code` promotionnel de vos créateurs :",
          ],
          bullets: [
            "**Frontière de sécurité préservée à l’importation** : OpenFiliate Cloud vérifie le `checksum` du bundle, importe de manière idempotente les programmes, affiliés, slugs de parrainage, codes promo et soldes d’ouverture du grand livre, et supprime volontairement les champs bruts `password_hash` afin qu’aucune fiche affilié importée ne puisse détourner un Creator Passport global.",
            "**Zéro interruption des liens** : Faites pointer votre CNAME personnalisé de suivi ou de liens courts (`affiliates.yourdomain.com` -> `cname.openfiliate.com`) après avoir vérifié l’espace de travail importé en mode Sandbox/Production.",
          ],
        },
      },
    },
  },
};
