import type { LocalizedOssDocsPack } from "../oss-docs-catalog.js";

export const DE_OSS_DOCS_PACK: LocalizedOssDocsPack = {
  editionUi: {
    editionCloudLabel: "Cloud-Plattform",
    editionOssLabel: "Self-Hosting (Quellcode verfügbar)",
    ossHeroBadge: "Quellcode verfügbar · ELv2 + MIT-SDKs",
    ossHeroHeading: "Betreibe OpenFiliate selbstgehostet auf deiner eigenen Cloudflare-Edge.",
    ossHeroBody:
      "Architektur, Deployment mit Wrangler / cf, Day-1-Sicherheitshärtung, BYOK-Auszahlungen, D1-Time-Travel-Backups und Air-Gapped-MCP-Dokumentation für das Single-Brand-Self-Hosting.",
    ossAiPromptTitle: "1-Klick-KI-Agenten-Prompt für Self-Host-DevOps",
    ossAiPromptSubtitle:
      "Generiere einen vollständigen Infrastruktur- und Sicherheitshärtungs-Prompt, damit Claude Code, Cursor oder Antigravity deinen selbstgehosteten OpenFiliate-Worker End-to-End bereitstellt und deployt.",
    ossDeployTargetLabel: "Self-Host-Deployment-Workflow",
    ossRepoLinkLabel: "GitHub-Repository & MIT-SDKs",
  },
  categories: {
    "oss-overview": "Open-Source & Architektur",
    "oss-deploy": "Deployment & Sicherheitshärtung",
    "oss-operations": "Day-2-Betrieb, Auszahlungen & KI",
    "oss-community": "Entwicklung, Sicherheit & Migration",
  },
  guides: {
    "oss-quickstart": {
      title: "5-Minuten-Schnellstart für Self-Hosting (CLI & Cloudflare Workers)",
      shortTitle: "Self-Host-Schnellstart",
      summary:
        "Initialisiere, verifiziere und deploye deine eigene Single-Tenant-Instanz von OpenFiliate auf Cloudflare Workers, D1, SQLite Durable Objects und Workflows in unter fünf Minuten.",
      callouts: [
        {
          title: "Keine künstlichen Funktionssperren im Self-Hosted-Modus",
          body: "OpenFiliate Self-Hosted läuft in deinem eigenen Cloudflare-Konto ohne Conversion-Limits, ohne Partner-Obergrenzen und mit 0 % Plattform-Auszahlungsgebühren für die Produkte und Storefronts deiner eigenen Marke.",
        },
      ],
      sections: {
        "prerequisites-and-doctor": {
          heading: "1. Voraussetzungen & Umgebungs-Doctor",
          paragraphs: [
            "OpenFiliate Self-Hosted läuft nativ auf der Cloudflare Developer Platform – ganz ohne Docker-Container, Postgres-Server oder Redis-Cluster, die gewartet werden müssen. Stelle vor dem Deployment sicher, dass **Node.js >= 22.18**, **pnpm >= 10** sowie ein Cloudflare-Konto mit aktiviertem Workers-Paid-Tarif (5 $/Monat Basistarif für SQLite Durable Objects und Queues) vorhanden sind.",
            "Führe den integrierten Umgebungs-Doctor aus `create-openfiliate` aus, um deine lokale Node.js-Laufzeitumgebung und die Anmeldedaten der Cloudflare-CLI (`cf` oder `wrangler`) zu überprüfen:",
          ],
        },
        "provision-and-deploy": {
          heading: "2. D1 bereitstellen, Secrets setzen & auf die Edge deployen",
          paragraphs: [
            "OpenFiliate initialisiert beim ersten Start automatisch alle relationalen Tabellen in D1 (`autoInitSchema: true`) und stellt über dein Worker-Migrations-Tag die SQLite-gestützten Durable Objects `ProgramLedgerDO`, `CouponCoordinatorDO` und `LiveStreamDO` bereit.",
          ],
          steps: [
            "Erstelle deine D1-Datenbank (`npx wrangler d1 create my-affiliates-db`), deinen R2-Bucket (`my-affiliates-assets`) und deine Queue (`my-affiliates-events`) und füge anschließend die `database_id` in `wrangler.jsonc` ein (oder lasse `cloudflare.config.ts` mit `cf deploy` die Ressourcen automatisch verknüpfen).",
            "Lege ein kryptografisch starkes Produktions-`SIGNING_SECRET` (>= 32 Zeichen) fest. Mit `cf`: trage `SIGNING_SECRET=...` in `apps/self-host/.env.production` ein (von Git ignoriert) und deploye mit `npx cf deploy --secrets-file .env.production`, damit das Secret nie in deinem Shell-Verlauf landet. Mit Wrangler: `npx wrangler secret put SIGNING_SECRET` (fragt den Wert ab).",
            "Optional: Setze vor dem Deploy `OF_PUBLIC_ORIGIN` auf deine öffentliche Adresse (z. B. `OF_PUBLIC_ORIGIN=https://partners.example.com`). Tägliche Erinnerungs-E-Mails zu wartenden Bewerbungen und zur Prüfung zurückgehaltenen Verkäufen nutzen sie für ihre Buttons; ohne sie werden sie ohne Link versendet.",
            "Deploye mit `pnpm run deploy` im Stammverzeichnis des Repositorys (ein einfaches `pnpm deploy` ist ein eingebauter pnpm-Befehl, nicht dieses Skript) oder mit `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`.",
            "Hol dir dein Setup-Token. Solange es keinen ersten Owner gibt, erfordert die Registrierung auf einem öffentlichen Hostnamen ein Token, das nur du kennst. Lege entweder ein eigenes `SETUP_TOKEN` fest (in `.env.production` oder per `npx wrangler secret put SETUP_TOKEN`) oder leite es aus deinem Signing-Secret ab: `SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`. Auf `localhost` wird kein Token abgefragt.",
            "Öffne `https://your-worker.workers.dev/auth/signup`, um das initiale `owner`-Administratorkonto anzulegen, dein erstes Programm (`prg_...`) zu erstellen und deine Schlüssel `of_pk_live_...` sowie `of_sk_live_...` zu generieren.",
          ],
        },
      },
    },

    "oss-edition-comparison": {
      title: "Funktionsvergleich Open-Source vs. Cloud & Lizenzierung (ELv2 + MIT)",
      shortTitle: "Editionsvergleich & Lizenz",
      summary:
        "Maximale Transparenz darüber, was in OpenFiliate Self-Hosted gegenüber OpenFiliate Cloud enthalten ist, sowie über die Funktionsweise der `ELv2`-Serverlizenz und der `MIT`-SDK-Lizenzierung.",
      callouts: [
        {
          title: "Wann Self-Hosting vs. OpenFiliate Cloud sinnvoll ist",
          body: "Wähle Self-Hosted, wenn strenge Vorgaben zur Datenresidenz verlangen, dass jede D1-Zeile und jedes Durable-Object-Ledger in deinem eigenen Cloudflare-Konto verbleibt. Wähle OpenFiliate Cloud, wenn du die Stripe- und Shopify-Apps, konsolidierte Einzelrechnungs-Auszahlungen, Custom Domains über Cloudflare for SaaS und null Day-2-Wartungsaufwand wünschst.",
        },
      ],
      sections: {
        "feature-parity-matrix": {
          heading: "Direkter Leistungsvergleich",
          paragraphs: [
            "OpenFiliate beschneidet in der Self-Hosted-Edition niemals Kernfunktionen für Attribution, Betrugsschutz oder doppelte Buchführung. Die Unterschiede ergeben sich allein aus dem eigenständigen Single-Tenant-Betrieb gegenüber einer verwalteten Multi-Tenant-Netzwerkinfrastruktur:",
          ],
          table: {
            headers: [
              "Fähigkeit",
              "Open-Source (Selbstgehostet, `openfiliate`)",
              "OpenFiliate Cloud (`openfiliate.com`)",
            ],
            rows: [
              [
                "First-Party-Web-Tracking (`of.js` < 4 KB) & Safari-ITP-Middleware",
                "✅ Enthalten (unbegrenzte Klicks)",
                "✅ Enthalten (0 $ Klick-Aufpreise)",
              ],
              [
                "Web- & Mobile-Creator-Promocodes (`StoreKit 2`, `Play Billing`, `RevenueCat`)",
                "✅ Enthalten (15 %/30 % Netto-Store-Gebührenberechnung)",
                "✅ Enthalten",
              ],
              [
                "Serialisiertes Doppik-Ledger (`ProgramLedgerDO`) & atomare Coupon-Limits",
                "✅ Enthalten",
                "✅ Enthalten (isolierte Mandantenzellen)",
              ],
              [
                "13 offizielle SDKs + Tracking-Skript (TS, React Native, Python, Go, PHP, Ruby, Java, C#, Rust, Swift, Kotlin, Flutter)",
                "✅ `MIT`-lizenziert (identischer `baseUrl`-Override)",
                "✅ `MIT`-lizenziert",
              ],
              [
                "Remote MCP v2.2 (`/v1/mcp`), OpenAPI 3.1 & `llms.txt`",
                "✅ Enthalten auf deiner eigenen Domain",
                "✅ Enthalten + gehostetes OAuth 2.1 DCR",
              ],
              [
                "W-9- / W-8BEN- / DAC7-Steuertresor (AES-256-GCM) & 1099-NEC-Exporte",
                "✅ Enthalten",
                "✅ Enthalten + markenübergreifende Wiederverwendung",
              ],
              [
                "Partner-Auszahlungen",
                "Direkte BYOK-APIs (Stripe/Wise/PayPal/USDC) + Mass-Pay-CSVs",
                "BYOK Direkt (0 $ Gebühr) + konsolidierte Einzelrechnungs-Auszahlungen",
              ],
              [
                "Billing- & RevOps-Integrationen",
                "Signierte Webhooks (`whsec_...`) & API-Keys",
                "Dazu die Stripe-App, die Shopify-App und das WordPress-Plugin, verbunden über die Cloud-Konsole (Store-Einträge in Prüfung)",
              ],
              [
                "Eigene Domains & White-Label-SSL",
                "Konfiguration auf deiner eigenen Cloudflare-Zone / Worker-Routen",
                "Automatisiertes Cloudflare-for-SaaS-CNAME + eigene SPF/DKIM-Absenderdomains",
              ],
              [
                "Creator Passport & öffentlicher Partner-Marktplatz",
                "Single-Brand-`/portal` pro Deployment",
                "Markenübergreifender Creator Passport (`/passport`) & verifizierter EPC-Marktplatz",
              ],
              [
                "Backups, Upgrades & SLA",
                "Selbstverwaltet über Wrangler D1 Time Travel",
                "Verwaltete Zero-Downtime-Upgrades; 99,99 % Verfügbarkeit nur im Enterprise-Vertrag garantiert",
              ],
            ],
          },
        },
        "licensing-elv2-and-mit": {
          heading: "`ELv2`-Serverlizenz & `MIT`-Lizenz für SDKs",
          paragraphs: [
            "Die OpenFiliate-Server-Engine (`packages/*`, `apps/self-host` und alles andere außerhalb von `sdks/`) steht unter der unveränderten Standardfassung der **Elastic License 2.0 (`ELv2`)**:",
          ],
          bullets: [
            "**Erlaubt (lizenzgebührenfrei)**: OpenFiliate frei nutzen, kopieren, ändern, weitergeben und selbst hosten.",
            "**Nicht erlaubt**: OpenFiliate anderen als gehosteten oder verwalteten Dienst bereitzustellen, der ihnen Zugriff auf einen wesentlichen Teil seiner Funktionen gibt; die Lizenzschlüssel-Funktionalität zu umgehen; Lizenz- oder Urheberrechtshinweise zu entfernen.",
            "**`MIT`-Lizenz für `sdks/*`**: Alles unter `sdks/`, also die 13 SDKs und das Tracking-Skript (`@openfiliate/tracking-script`, `@openfiliate/sdk-web`, `@openfiliate/sdk-server`, `@openfiliate/sdk-mobile`, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin und Flutter), ist **`MIT`-lizenziert** (`sdks/LICENSE`), sodass du sie in jede App einbinden und ausliefern kannst, auch in proprietäre kommerzielle Apps.",
          ],
        },
      },
    },

    "oss-architecture": {
      title: "Self-Hosted-Architektur: Workers, D1, SQLite Durable Objects & Workflows",
      shortTitle: "Systemarchitektur",
      summary:
        "Wie OpenFiliate Race Conditions und Container-Wildwuchs durch Cloudflare Workers, relationalen D1-Speicher, Single-Threaded SQLite Durable Objects und langlebige Workflows eliminiert.",
      sections: {
        "package-layering": {
          heading: "Saubere hexagonale Paketarchitektur (`openfiliate/`)",
          paragraphs: [
            "Das `openfiliate`-Repository ist als strikt Dependency-invertiertes TypeScript-Monorepo aufgebaut, damit reine Finanz- und Attributionsmathematik niemals von HTTP- oder Datenbank-Globals abhängt:",
          ],
          table: {
            headers: ["Workspace-Paket", "Verantwortlichkeit"],
            rows: [
              [
                "`@openfiliate/core`",
                "I/O-freier Domänenkern: kaufmännisches Runden (Banker's Rounding), FX-Micros, 10-Regel-Attributionsmatrix, Betrugsheuristiken, OKLCH-Kontrast-Tokens, AES-256-GCM- / HMAC-Kryptografie, 10-Sprachen-i18n und OpenAPI 3.1.",
              ],
              [
                "`@openfiliate/db`",
                "Idempotente D1-SQLite-Schemamigrationen (`applyDataPlaneSchema`) und typisierte Zeilenmodelle.",
              ],
              [
                "`@openfiliate/durable-objects`",
                "`ProgramLedgerDO` (serialisiertes Doppik-Ledger + transaktionale Outbox), `CouponCoordinatorDO` (atomare `max_redemptions`-Sperre) und `LiveStreamDO` (WebSocket-Echtzeitereignisse).",
              ],
              [
                "`@openfiliate/integrations`",
                "Kryptografische Webhook-Prüfer und Normalisierer für Stripe, Shopify, Apple V2 JWS (`x5c`), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy und WooCommerce.",
              ],
              [
                "`@openfiliate/auth`",
                "PBKDF2-SHA256- / Better-Auth-Sitzungsverwaltung, berechtigungsbeschränkte `of_pk_`- / `of_sk_`-API-Keys und 6-stufiges RBAC (`owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`).",
              ],
              [
                "`@openfiliate/api-engine`",
                "Hono-HTTP-Router, BYOK-Sammelauszahlungs-Executor (`executeMerchantByokBatch`) und Streamable-HTTP-Remote-MCP-v2.2-Server.",
              ],
              [
                "`@openfiliate/ui` & `@openfiliate/web-app`",
                "Gemeinsame React-19- + TanStack-Router-Händlerkonsole (`/app`), Partnerportal (`/portal`) und Docs-Hub (`/docs`) inklusive SSR-Fallbacks.",
              ],
              [
                "`apps/self-host`",
                "Single-Tenant-Cloudflare-Worker-Einstiegspunkt mit Anbindung von D1, R2, KV, Queues, 3 Durable Objects und 4 Cloudflare Workflows.",
              ],
            ],
          },
        },
        "state-and-consistency-model": {
          heading: "Warum SQLite Durable Objects negative Salden durch Race Conditions ausschließen",
          paragraphs: [
            "Klassische selbstgehostete Affiliate-Anwendungen auf Postgres/MySQL leiden unter typischen `SELECT SUM(...) -> INSERT payout`-Race-Conditions, sobald gleichzeitige Webhooks, Rückerstattungen und Auszahlungsanfragen aufeinandertreffen.",
            "In OpenFiliate läuft jede Finanztransaktion eines Programms über eine Single-Threaded-Instanz von **`ProgramLedgerDO`**, adressiert über `programId`. Im eingebetteten SQLite-Speicher des Durable Objects erzwingt OpenFiliate atomar `SUM(debits) === SUM(credits)` sowie nicht-negative Unterkonto-Untergrenzen (`pending`, `payable`, `locked`) und schreibt einen Outbox-Eintrag, der idempotent nach D1 (`DB`) übertragen wird, um schnelle partnerübergreifende SQL-Auswertungen zu ermöglichen.",
          ],
        },
      },
    },

    "oss-cloudflare-deploy": {
      title: "Produktions-Deployment auf Cloudflare (`cf`-CLI & `wrangler.jsonc`)",
      shortTitle: "Cloudflare-Deployment",
      summary:
        "Schritt-für-Schritt-Produktions-Deployment wahlweise mit `cloudflare.config.ts` (`cf deploy`) oder `wrangler.jsonc` (`wrangler deploy`), einschließlich D1, R2, Queues, Workflows und eigenen Domains.",
      sections: {
        "bindings-reference": {
          heading: "Erforderliche & optionale Cloudflare-Bindings",
          paragraphs: [
            "`SelfHostEnv` von OpenFiliate (`apps/self-host/src/index.ts`) unterstützt Progressive Enhancement: Kernattribution, Portal, Konsole und Ledger funktionieren bereits allein mit `DB`, `COUPON_DO`, `LEDGER_DO`, `LIVE_DO` und `SIGNING_SECRET`, während Queues, Workflows, KV und R2 Hintergrundautomatisierung und das Hosting von Werbemitteln freischalten:",
          ],
          table: {
            headers: ["Worker-Binding", "Typ", "Erforderlich?", "Zweck"],
            rows: [
              [
                "`DB`",
                "D1-Datenbank",
                "Erforderlich",
                "Primärer relationaler Speicher für Programme, Affiliates, Klicks, Conversions, Steuerprofile und Ledger-Projektionen.",
              ],
              [
                "`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`",
                "SQLite Durable Objects",
                "Erforderlich",
                "Serialisierte doppelte Buchführung, atomare Coupon-Kontingentlimits und Live-SSE-/WebSocket-Übertragungen.",
              ],
              [
                "`ASSETS`",
                "Workers Static Assets",
                "Empfohlen",
                "Liefert die kompilierte React-19-SPA (`/app`, `/portal`, `/docs`) aus; fällt ohne Binding sauber auf SSR-HTML zurück.",
              ],
              [
                "`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`",
                "Cloudflare Workflows",
                "Empfohlen",
                "Dauerhafte mehrstufige Ausführung für Sperrfrist-Freigabe, Auszahlungsexporte, Partner-Onboarding und Webhook-Wiederholungen.",
              ],
              [
                "`EVENTS_QUEUE`",
                "Cloudflare Queue",
                "Optional",
                "Asynchroner Puffer für Klick- und Webhook-Erfassung mit Dead-Letter-Queue-Schutz (`*-dlq`).",
              ],
              [
                "`ASSETS_R2` & `CACHE_KV`",
                "R2-Bucket & KV",
                "Optional",
                "Speicher für Media-Kit-Werbemittel sowie latenzarmes Edge-Caching für Kurzlinks und Konfigurationen.",
              ],
            ],
          },
        },
        "deploy-commands-and-custom-domains": {
          heading: "Deployment & Anbindung einer eigenen First-Party-Domain",
          paragraphs: [
            "Um die Cookie-Lebensdauer unter Safari ITP / Firefox ETP zu maximieren und Eingriffe durch Ad-Blocker zu vermeiden, verknüpfe deinen selbstgehosteten Worker mit einer Subdomain deiner eigenen Hauptzone (zum Beispiel `affiliates.yourdomain.com` oder `partners.yourdomain.com`):",
          ],
        },
      },
    },

    "oss-env-security": {
      title: "Umgebungsvariablen, Secrets & Day-1-Sicherheitshärtung",
      shortTitle: "Secrets & Härtung",
      summary:
        "Vollständige Referenz aller `SelfHostEnv`-Variablen sowie verbindliche Produktions-Sicherheitschecks, bevor deine selbstgehostete Instanz für öffentlichen Internet-Traffic freigegeben wird.",
      callouts: [
        {
          title: "Niemals mit einem Platzhalter-`SIGNING_SECRET` deployen",
          body: "`SIGNING_SECRET` signiert Händler-/Partner-JWTs sowie Client-Conversion-Tokens und leitet AES-256-GCM-Schlüssel für verschlüsselte W-9-/W-8BEN-Steuernummern und BYOK-Auszahlungszugangsdaten ab. Die Produktionslaufzeit von OpenFiliate lehnt schwache oder Standard-Platzhalter-Secrets auf öffentlichen Ursprungsdomains strikt ab.",
        },
      ],
      sections: {
        "env-variable-reference": {
          heading: "Vollständige Referenz der `SelfHostEnv`-Secrets & -Variablen",
          paragraphs: [
            "Halte Secrets aus Konfigurationsdateien heraus: Mit `cf` listest du sie in einer von Git ignorierten `.env.production` und übergibst sie mit `cf deploy --secrets-file .env.production`; mit Wrangler nutzt du `wrangler secret put`. Committe Secrets niemals in `vars` von `cloudflare.config.ts` oder `wrangler.jsonc`:",
          ],
          table: {
            headers: ["Umgebungsvariable / Secret", "Erforderlich?", "Beschreibung"],
            rows: [
              [
                "`SIGNING_SECRET`",
                "Erforderlich (Secret)",
                "Zufälliges Secret mit 32+ Bytes (`openssl rand -hex 32`) für HMAC-Sitzungstokens und die AES-256-GCM-Tresorverschlüsselung.",
              ],
              [
                "`SETUP_TOKEN`",
                "Optional (Secret)",
                "Einmaliges Token, das zum Anlegen des ersten `owner` auf einem öffentlichen Hostnamen nötig ist. Ohne Angabe wird es aus `SIGNING_SECRET` abgeleitet (siehe Schnellstart). Sobald ein Owner existiert, hat es keine Wirkung.",
              ],
              [
                "`OF_PUBLIC_ORIGIN`",
                "Optional (Text)",
                "Deine öffentliche Adresse, z. B. `https://partners.yourdomain.com`. Tägliche Erinnerungs-E-Mails (wartende Bewerbungen, zurückgehaltene Verkäufe) nutzen sie für ihre Buttons. Setze sie in der Umgebung, wenn du `cf deploy` ausführst.",
              ],
              [
                "`BRAND_NAME`",
                "Optional (Text)",
                "Standard-Anzeigename für Workspace & Portal (Standardwert: `\"OpenFiliate Self-Hosted\"`).",
              ],
              [
                "`RESEND_API_KEY`",
                "Optional (Secret)",
                "Bearer-Schlüssel für Resend (oder eine Resend-kompatible HTTP-API) zum Versand von E-Mails bei Partnerfreigaben, Provisionen und Auszahlungen.",
              ],
              [
                "`EMAIL_FROM`",
                "Optional (Text)",
                "Verifizierte Absenderadresse, z. B. `\"Acme Partners <partners@yourdomain.com>\"`.",
              ],
              [
                "`EMAIL_API_BASE`",
                "Optional (Text)",
                "Eigener Resend-kompatibler Endpunkt (Standardwert: `https://api.resend.com`).",
              ],
              [
                "`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`",
                "Optional (Text)",
                "Überschreibt Upstream-Auszahlungs-API-Endpunkte ausschließlich für Tests gegen lokale oder Sandbox-Mock-Server.",
              ],
            ],
          },
        },
        "production-hardening-checklist": {
          heading: "Verbindliche 6-Punkte-Checkliste zur Produktionshärtung",
          paragraphs: [
            "Überprüfe alle sechs Schutzmaßnahmen, bevor du externe Affiliates einlädst:",
          ],
          steps: [
            "Rotiere `SIGNING_SECRET` auf mindestens 256 Bit kryptografische Entropie (`of_sec_` + 64 Hex-Zeichen) und bewahre ein Offline-Backup im Team-Passwortmanager auf (ein späteres Rotieren macht aktive Sitzungen ungültig und erfordert das erneute Speichern verschlüsselter BYOK-Schlüssel).",
            "Stelle den Dienst ausschließlich über HTTPS hinter Cloudflare TLS 1.2+ bereit, damit `Secure; HttpOnly; SameSite=Lax`-Sitzungscookies und HSTS durchgesetzt werden.",
            "Aktiviere Cloudflare-WAF-Rate-Limiting auf `/api/auth/*`, `/portal/api/auth/*` und `/v1/sdk/coupons/redeem` (z. B. 60 Anfragen/Min. pro IP) als Ergänzung zur integrierten Drosselung auf Anwendungsebene.",
            "Vergib `of_sk_live_...`-API-Keys nach dem Least-Privilege-Prinzip mit eng gefassten RBAC-Berechtigungen (`conversions:write` für Checkout-Backends; `programs:read` + `conversions:read` für lesende BI-/MCP-Clients) — verwende niemals Wildcard-Schlüssel (`*`) in Anwendungsservern.",
            "Konfiguriere `oidc:<service-account-email>` auf Google-Play-RTDN-Endpunkten und verifiziere `whsec_...`-Secrets auf jeder Webhook-Route von Stripe, Shopify, Paddle und Polar.",
            "Lasse die Bereinigung eingehender Header in `apps/self-host/src/index.ts` unverändert — sie entfernt nicht vertrauenswürdige `X-OpenFiliate-Edge-Verified`- und `X-OpenFiliate-Restricted-Program`-Header bei externen Anfragen.",
          ],
        },
      },
    },

    "oss-webhooks-sdks": {
      title: "Alle 14 SDKs, Stripe- & Mobile-IAP-Webhooks mit deiner Instanz verbinden",
      shortTitle: "SDK- & Webhook-Setup",
      summary:
        "Jedes OpenFiliate-SDK und jeder Webhook-Parser ist zu 100 % host-unabhängig — überschreibe lediglich eine `baseUrl` oder das Attribut `data-endpoint`, um den gesamten Traffic an deinen selbstgehosteten Worker zu leiten.",
      sections: {
        "sdk-baseurl-override": {
          heading: "Einheitliche `baseUrl`-Konfiguration für Web-, Backend- & Mobile-SDKs",
          paragraphs: [
            "Dein Anwendungscode bleibt zwischen OpenFiliate Self-Hosted und OpenFiliate Cloud vollkommen identisch — lediglich die Endpunkt-Origin (`{{API_ORIGIN}}`) ändert sich:",
          ],
        },
        "inbound-webhook-routes": {
          heading: "Selbstgehostete Endpunkte für eingehende Billing- & Store-Webhooks",
          paragraphs: [
            "Hinterlege deine selbstgehosteten Webhook-URLs im jeweiligen Billing- oder App-Store-Dashboard und speichere das zugehörige Signatur-Secret in den Programmeinstellungen unter `/app`:",
          ],
          table: {
            headers: ["Anbieter", "Selbstgehostete Webhook-URL", "Signaturprüfung"],
            rows: [
              [
                "Stripe Billing",
                "`{{API_ORIGIN}}/v1/ingest/stripe/:token`",
                "`Stripe-Signature` (`t=...,v1=...` Raw-Byte-HMAC-SHA256)",
              ],
              [
                "Shopify",
                "`{{API_ORIGIN}}/v1/ingest/shopify/:token`",
                "`X-Shopify-Hmac-Sha256` (Base64-HMAC-SHA256; schließt Positionen mit `gift_card: true` aus)",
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
                "Apple Root G3 X.509 `x5c`-Zertifikatskette + ES256 JWS (`signedPayload`)",
              ],
              [
                "Google Play RTDN",
                "`{{API_ORIGIN}}/v1/ingest/google_play/:token`",
                "Google Cloud Pub/Sub RS256 OIDC JWT (`oidc:<service-account>`)",
              ],
              [
                "RevenueCat / Adapty",
                "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`",
                "Zeitkonstanter Vergleich von `Authorization: Bearer <secret>` + `SANDBOX`-Isolierung",
              ],
            ],
          },
        },
      },
    },

    "oss-ledger-byok-payouts": {
      title: "Betrieb von Doppik-Ledgern, direkten BYOK-Auszahlungen & Steuer-Tresoren",
      shortTitle: "Ledger-, BYOK- & Steuerbetrieb",
      summary:
        "Steuere Sperrfrist-Crons zur Provisionsfreigabe, führe direkte BYOK-Auszahlungen über Stripe Connect, Wise, PayPal oder USDC aus, exportiere Mass-Pay-CSVs und prüfe W-9-/W-8BEN-/DAC7-Steuerformulare.",
      sections: {
        "maturation-and-workflows": {
          heading: "Stündlicher Freigabe-Cron & langlebige Workflows",
          paragraphs: [
            "Der stündliche Cron-Trigger deines selbstgehosteten Workers (`0 * * * *`) prüft ausstehende Provisionen, deren Rückerstattungs-Sperrfrist (`holdDays`, Standard: 30 Tage) abgelaufen ist, kontrolliert erneut den Betrugsstatus, bucht Guthaben innerhalb von `ProgramLedgerDO` von `pending -> payable` um und wertet automatische VIP-Stufenaufstiege aus.",
            "Du kannst jeden Workflow außerdem jederzeit bei Bedarf über authentifizierte REST-Aufrufe auslösen:",
          ],
        },
        "byok-and-csv-settlement": {
          heading: "Direkte BYOK-Zahlungswege vs. Mass-Pay-CSV-Abrechnung",
          paragraphs: [
            "Selbstgehostete Deployments unterstützen zwei Auszahlungs-Workflows mit 0 % Plattformgebühr:",
          ],
          bullets: [
            "**Automatisierte direkte BYOK-APIs (`executeMerchantByokBatch`)**: Hinterlege deinen eigenen eingeschränkten Stripe-Schlüssel (`rk_live_...`; Schreibzugriff auf Connect-Konten, Kontolinks und Überweisungen, Lesezugriff auf das Guthaben), dein Wise-API-Token samt RSA-Webhook-Schlüssel, deine PayPal-Payouts-OAuth-Zugangsdaten, deinen Circle-USDC-Schlüssel oder einen signierten Treasury-Webhook im AES-256-GCM-verschlüsselten Anbieter-Tresor. Jede Überweisung sendet einen deterministischen `Idempotency-Key`, sodass Netzwerk-Wiederholungen niemals zu Doppelauszahlungen führen.",
            "**Mass-Pay-CSV-Export & manueller Abgleich**: Erzeuge Wise-Batch-CSV-, PayPal-MassPay-CSV- oder allgemeine Buchhaltungs-CSV-Dateien unter Konsole -> Auszahlungen, lade sie in dein Bank- oder Zahlungsportal hoch und markiere den Stapel als abgerechnet, um in `ProgramLedgerDO` den Übergang `locked -> paid` zu verbuchen.",
            "**Steuer-Gate & 24 % Quellensteuereinbehalt**: Verlange vor der Auszahlungsfreigabe verifizierte W-9- / W-8BEN- / EU-DAC7-Profile, behalte bei Bedarf automatisch 24 % US-IRS-Quellensteuer (Backup Withholding) auf einem dedizierten Ledger-Konto ein und exportiere zum Jahresende 1099-NEC- (2.000-$-OBBBA-Schwelle ab 2026+) sowie DAC7-Meldungen.",
          ],
        },
      },
    },

    "oss-mcp-ai": {
      title: "Selbstgehosteter Remote-MCP-Server (`/v1/mcp`), OpenAPI 3.1 & Air-Gapped-KI-Dokumentation",
      shortTitle: "Self-Hosted MCP & KI",
      summary:
        "Jeder selbstgehostete OpenFiliate-Worker liefert den vollständigen MCP-v2.2-Server (`2025-11-25`), die OpenAPI-3.1-Spezifikation sowie lokalisierte `llms.txt`- und `.md`-Endpunkte direkt unter deiner eigenen Origin aus.",
      sections: {
        "connect-mcp-to-self-host": {
          heading: "Claude Code, Cursor & Antigravity mit deinem selbstgehosteten Worker verbinden",
          paragraphs: [
            "Anders als SaaS-Anbieter, die KI-/MCP-Gateways hinter Enterprise-Cloud-Tarifen sperren, bettet `@openfiliate/api-engine` den kompletten Streamable-HTTP-MCP-v2.2-Server mit 24 Tools (`POST /v1/mcp` & `/mcp`), `skill://`-Skills-over-MCP-Ressourcen und die SEP-1865-Program-Pulse-UI direkt in deinen selbstgehosteten Worker ein.",
            "Erstelle in `/app` einen berechtigungsbeschränkten API-Key `of_sk_live_...` (zum Beispiel `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`) und richte deinen MCP-Client auf `{{API_ORIGIN}}/v1/mcp` ein:",
          ],
        },
      },
    },

    "oss-backups-upgrades": {
      title: "Day-2-Betrieb: D1-Time-Travel-Backups, Ledger-Audits & sichere Upgrades",
      shortTitle: "Datensicherung & Upgrades",
      summary:
        "Zeitpunktgenaue Wiederherstellung mit Cloudflare D1 Time Travel, kryptografisch geprüfte JSON-Bundle-Snapshots, Ledger-Invarianten-Audits und unterbrechungsfreie Worker-Upgrades.",
      sections: {
        "backups-and-pitr": {
          heading: "Automatisiertes D1 Time Travel & portable Prüfsummen-Snapshots",
          paragraphs: [
            "Finanzielle Attributionsdaten erfordern zwei sich ergänzende Sicherungsebenen: zeitpunktgenaue SQLite-Wiederherstellung auf Infrastrukturebene sowie portable Snapshots auf Anwendungsebene:",
          ],
        },
        "safe-upgrade-procedure": {
          heading: "Checkliste für Zero-Downtime-Upgrades",
          paragraphs: [
            "Datenbankmigrationen von OpenFiliate in `@openfiliate/db` sind strikt additiv und idempotent (`CREATE TABLE IF NOT EXISTS` + Prüfung auf Spaltenexistenz), und Durable-Object-Klassen behalten ihren eingebetteten SQLite-Zustand über Worker-Code-Deployments hinweg bei:",
          ],
          steps: [
            "Erstelle vor einem Major- oder Minor-Versionsupgrade einen portablen Snapshot (`create-openfiliate export`) sowie einen SQL-Dump (`wrangler d1 export`).",
            "Hole das neueste Release-Tag (`git fetch --tags && git checkout vX.Y.Z`) und führe anschließend `pnpm install && pnpm typecheck && pnpm test` aus.",
            "Lösche oder benenne niemals bestehende `migrations[].new_sqlite_classes`-Einträge in `wrangler.jsonc` um — füge ein neues Migrations-`tag` nur dann hinzu, wenn die Release Notes ausdrücklich eine neue Durable-Object-Klasse einführen.",
            "Deploye über `npx cf deploy --mode production` oder `npx wrangler deploy` und führe danach das MCP-Tool `audit_program_ledger` (oder `GET /v1/programs/:id/ledger/audit`) aus, um `balanced: true` für alle Programme zu bestätigen.",
          ],
        },
      },
    },

    "oss-local-dev-testing": {
      title: "Lokale Entwicklung, 500-Lifecycle-Ledger-Fuzzing & eigene Konnektoren",
      shortTitle: "Lokale Entwicklung & Erweiterung",
      summary:
        "Betreibe das gesamte OpenFiliate-Monorepo komplett offline mit Node.js SQLite & Vitest, entwickle eigene Billing-Webhook-Parser und passe OKLCH-Themes sowie 10-Sprachen-Wörterbücher individuell an.",
      sections: {
        "running-tests-and-dev": {
          heading: "Ausführen des Monorepos & eigenschaftsbasierter Ledger-Fuzz-Tests",
          paragraphs: [
            "Die Test-Suite von OpenFiliate läuft in unter 2 Sekunden ganz ohne externe Netzwerkabhängigkeiten und nutzt das native `node:sqlite` von Node (`DatabaseSync(\":memory:\")`), um D1 gemeinsam mit echten `ProgramLedgerDO`- und `CouponCoordinatorDO`-Instanzen zu emulieren:",
          ],
        },
        "extending-openfiliate": {
          heading: "Eigene Billing-Parser & Lokalisierungs-Overrides hinzufügen",
          paragraphs: [
            "Da `@openfiliate/integrations` jeden Zahlungsanbieter in eine einzige diskriminierte Union überführt (`NormalizedBillingEvent`: `payment_succeeded` | `refund_or_dispute` | `ignored`), genügen rund 30 Zeilen reines TypeScript, um ein internes Abrechnungssystem anzubinden – ohne Ledger- oder Provisionslogik anzufassen. Für UI-Übersetzungen kannst du unter Konsole -> Programmeinstellungen -> Lokalisierung (`i18n_overrides_json`) eigene sprachspezifische JSON-Overrides hochladen, ohne das Frontend neu zu bauen.",
          ],
        },
      },
    },

    "oss-contributing-security": {
      title: "Beitragsleitfaden, Ledger-Invarianten & Sicherheitsmeldungen (`SECURITY.md`)",
      shortTitle: "Mitwirken & Sicherheit",
      summary:
        "Engineering-Standards für Pull Requests, unverhandelbare finanzielle und kryptografische Invarianten sowie verantwortungsvolle Offenlegung von Sicherheitslücken.",
      callouts: [
        {
          title: "Verantwortungsvolle Meldung von Sicherheitslücken",
          body: "Eröffne niemals öffentliche GitHub-Issues für Schwachstellen in den Bereichen Authentifizierung, SSRF, Webhook-Fälschung oder Ledger-Buchhaltung. Melde Sicherheitsfunde vertraulich an security@openfiliate.com (Bestätigung innerhalb von 24 Stunden).",
        },
      ],
      sections: {
        "pr-and-financial-invariants": {
          heading: "Unverhandelbare Finanz- & Sicherheitsinvarianten für Mitwirkende",
          paragraphs: [
            "Jeder Pull Request, der `@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations` oder `@openfiliate/api-engine` berührt, muss fünf in der CI geprüfte Invarianten einhalten:",
          ],
          bullets: [
            "**Ausschließlich ganzzahlige Kleinsteinheiten**: Verwende für Währungsbeträge niemals IEEE-754-Gleitkommamathematik; nutze kaufmännisches Runden über `roundHalfToEven` sowie ganzzahlige Wechselkurs-Skalierung über `fxRateMicros`.",
            "**Ausgeglichene Doppik-Buchungen**: Jede `ProgramLedgerDO`-Transaktion muss `SUM(debits) === SUM(credits)` erfüllen und darf die Unterkontosalden `pending`, `payable` oder `locked` niemals unter null fallen lassen.",
            "**Zeitkonstante Webhook-Prüfung auf Raw Bytes**: Verifiziere HMAC-/RSA-/ECDSA-Signaturen stets über die exakten Bytes aus `request.arrayBuffer()` mittels zeitkonstantem Digest-Vergleich, bevor JSON geparst wird.",
            "**SSRF-Schutz nach RFC 6890**: Ausgehende Webhook-Zustellungen müssen Ziel-URLs über `isSafePublicHttpUrl` validieren (Blockierung von Loopback, RFC 1918, Link-Local `169.254.169.254`, IPv4-mapped IPv6, NAT64 `64:ff9b::/96` und Teredo).",
            "**Schlüsselparität über alle 10 Sprachen**: Jeder in `en.json` neu hinzugefügte UI-Textschlüssel muss zeitgleich in allen 10 Sprachkatalogen (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`) ergänzt werden.",
          ],
        },
      },
    },

    "oss-cloud-migration": {
      title: "Verlustfreie Portabilität zwischen Self-Hosted-OSS & OpenFiliate Cloud",
      shortTitle: "OSS ↔ Cloud-Portabilität",
      summary:
        "Wechsle in wenigen Minuten von Self-Hosted-OSS zu OpenFiliate Cloud (oder exportiere wieder zurück) mit SHA-256-verifizierten Bundles – ohne defekte Empfehlungslinks oder verlorene Creator-Salden.",
      sections: {
        "export-and-import-cloud": {
          heading: "Verifizierte 2-Befehl-Migration über `create-openfiliate`",
          paragraphs: [
            "Wenn dein Team mit Self-Hosted-OSS startet und später konsolidierte Einzelrechnungs-Auszahlungen, die Stripe- und Shopify-Apps oder den Creator-Marktplatz nutzen möchte, gelingt die Migration verlustfrei, ohne auch nur einen einzigen `referral_handle` oder Promo-`code` eines Creators zu ändern:",
          ],
          bullets: [
            "**Sicherheitsgrenze beim Import gewahrt**: OpenFiliate Cloud prüft die `checksum` des Bundles, importiert Programme, Affiliates, Empfehlungs-Slugs, Coupon-Codes und Ledger-Eröffnungssalden idempotent und entfernt bewusst rohe `password_hash`-Felder, damit importierte Affiliate-Datensätze niemals globale Creator Passports übernehmen können.",
            "**Null Ausfallzeit für Links**: Richte deinen eigenen Tracking-/Kurzlink-CNAME (`affiliates.yourdomain.com` -> `cname.openfiliate.com`) erst dann um, nachdem du den importierten Workspace im Sandbox-/Live-Modus überprüft hast.",
          ],
        },
      },
    },
  },
};
