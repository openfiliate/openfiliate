/**
 * Translations for the per-provider and per-SDK articles, and the retitled overview / Stripe / mobile pages.
 * Merged over each language pack in index.ts. New articles: title, short title and summary (sections fall back
 * to English for now); the overview page is fully translated.
 */
import type { LocalizedSectionOverlay } from "./types.js";

export const SPLIT_DOC_OVERLAYS: Record<string, { categories: Record<string, string>; guides: Record<string, { title: string; shortTitle: string; summary: string; sections?: Record<string, LocalizedSectionOverlay> }> }> = {
  "de": {
    "categories": {
      "partners": "Partner verwalten",
      "sdks": "SDKs",
      "commerce": "Zahlungsanbieter"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "Polar-Checkouts, Abos und Rabattcodes Partnern gutschreiben; Erstattungen werden automatisch zurückgebucht."
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "Paddle-Billing-Transaktionen und Verlängerungen über Paddle Custom Data Partnern gutschreiben; Anpassungen werden zurückgebucht."
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "Lemon-Squeezy-Bestellungen und Abo-Zahlungen über Checkout Custom Data Partnern gutschreiben."
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "Schreibe Chargebee-Abonnements, Verlängerungen und Rechnungen Partnern gut; Erstattungen und Gutschriften ziehen die Provision genau einmal zurück."
      },
      "woocommerce": {
        "title": "WordPress & WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "Das OpenFiliate-Plugin schreibt WooCommerce-Bestellungen und Abo-Verlängerungen Partnern gut und ergänzt ein Partnerportal."
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "Creem ohne Code verbinden: eine Webhook-Adresse einfügen, einen Test senden, und Checkouts, Verlängerungen und Erstattungen werden Partnern gutgeschrieben."
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "Dodo Payments ohne Code verbinden: eine Webhook-Adresse einfügen, einen Test senden, und Zahlungen, Erstattungen und Streitfälle werden Partnern gutgeschrieben."
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "Razorpay ohne Code verbinden: eine Webhook-Adresse einfügen, einen Test senden, und Zahlungen, Abo-Abbuchungen, Erstattungen und Streitfälle werden Partnern gutgeschrieben."
      },
      "any-provider": {
        "title": "Jeder andere Anbieter (ohne Code)",
        "shortTitle": "Jeder Anbieter (ohne Code)",
        "summary": "Clink, regionale Zahlungsanbieter oder eigene Abrechnung: Sendet er Webhooks, verbinde ihn ohne Code. OpenFiliate prüft die Signatur und ordnet die Felder anhand einer echten Lieferung zu."
      },
      "server-events": {
        "title": "Verkäufe vom eigenen Server melden",
        "shortTitle": "Vom eigenen Server",
        "summary": "Für Anbieter, deren Webhooks du schon verarbeitest (Gumroad, PayPal, Chargebee, Braintree, eigene Abrechnung): Verkäufe, Verlängerungen und Erstattungen per API oder signierten Ereignissen melden."
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "iOS-In-App-Käufe und Abos über App Store Server Notifications V2 Partnern gutschreiben, inklusive Apple-Gebühr und Erstattungen."
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "Android-In-App-Käufe und Abos über Echtzeit-Entwicklerbenachrichtigungen von Google Play Partnern gutschreiben."
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "Käufe aus App Store, Google Play und Amazon über RevenueCat-Webhooks und Subscriber-Attribute Partnern gutschreiben."
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "Von Adapty erfasste Käufe über Adapty-Webhooks und Profilattribute Partnern gutschreiben."
      },
      "clerk-auth0": {
        "title": "Anmeldungen mit Clerk & Auth0",
        "shortTitle": "Clerk & Auth0",
        "summary": "Jede neue Anmeldung schon vor der Zahlung dem werbenden Partner zuordnen, über Clerk- oder Auth0-Webhooks."
      },
      "sdk-web": {
        "title": "Web-SDK (React, Next.js, Vue)",
        "shortTitle": "Web (React, Next.js)",
        "summary": "Typisierte Browser-Attribution für Single-Page-Apps: Partnerlinks und -codes erfassen, Einwilligungsmodus, Checkout-Links ergänzen."
      },
      "sdk-node": {
        "title": "Node.js & TypeScript-SDK",
        "shortTitle": "Node.js",
        "summary": "Node.js-Client für Node.js, Cloudflare Workers, Bun, Deno: Verkäufe und Erstattungen erfassen, Empfehlungs-Cookies lesen, Webhooks prüfen."
      },
      "sdk-python": {
        "title": "Python-SDK",
        "shortTitle": "Python",
        "summary": "Python-Client für Django, FastAPI, Flask: Verkäufe und Erstattungen erfassen, Empfehlungs-Cookies lesen, Webhooks prüfen."
      },
      "sdk-go": {
        "title": "Go-SDK",
        "shortTitle": "Go",
        "summary": "Go-Client für net/http, Gin, Chi: Verkäufe und Erstattungen erfassen, Empfehlungs-Cookies lesen, Webhooks prüfen."
      },
      "sdk-php": {
        "title": "PHP-SDK",
        "shortTitle": "PHP",
        "summary": "PHP-Client für Laravel, Symfony: Verkäufe und Erstattungen erfassen, Empfehlungs-Cookies lesen, Webhooks prüfen."
      },
      "sdk-ruby": {
        "title": "Ruby-SDK",
        "shortTitle": "Ruby",
        "summary": "Ruby-Client für Rails, Sinatra: Verkäufe und Erstattungen erfassen, Empfehlungs-Cookies lesen, Webhooks prüfen."
      },
      "sdk-java": {
        "title": "Java-SDK",
        "shortTitle": "Java",
        "summary": "Java-17+-Client für Spring Boot und Quarkus: Conversions und Erstattungen senden, Webhooks prüfen."
      },
      "sdk-dotnet": {
        "title": ".NET-SDK (C#)",
        "shortTitle": ".NET",
        "summary": ".NET-8+-Client für ASP.NET Core: Conversions erfassen und Webhooks prüfen."
      },
      "sdk-rust": {
        "title": "Rust-SDK",
        "shortTitle": "Rust",
        "summary": "Asynchroner Rust-Client für Axum und Actix: Conversions erfassen und Webhooks prüfen."
      },
      "sdk-swift": {
        "title": "Swift-SDK (iOS & macOS)",
        "shortTitle": "Swift (iOS)",
        "summary": "OpenFiliateKit für iOS 15+ und macOS 13+: Partnercodes einlösen und das StoreKit-2-appAccountToken übergeben, ohne IDFA."
      },
      "sdk-kotlin": {
        "title": "Kotlin-SDK (Android)",
        "shortTitle": "Kotlin (Android)",
        "summary": "Android-Client: Partnercodes einlösen und die Play-Billing-obfuscatedAccountId setzen, damit Käufe und Verlängerungen gutgeschrieben werden."
      },
      "sdk-react-native": {
        "title": "React-Native- & Expo-SDK",
        "shortTitle": "React Native",
        "summary": "Partnercodes in React-Native- und Expo-Apps einlösen, Angebote freischalten und die Attribution an RevenueCat übergeben."
      },
      "sdk-flutter": {
        "title": "Flutter-SDK",
        "shortTitle": "Flutter",
        "summary": "Partnercodes in Flutter-Apps auf iOS, Android und Web einlösen und das Angebot des Partners freischalten."
      },
      "ecommerce-mor": {
        "title": "Zahlungsanbieter: die passende Anleitung",
        "shortTitle": "Übersicht",
        "summary": "Welche Anleitung zu deinem Zahlungsanbieter passt: native Verbindungen, Webhook-Quellen ohne Code für jeden Anbieter, App-Stores oder Meldungen vom eigenen Server.",
        "sections": {
          "choose": {
            "heading": "Wähle deinen Zahlungsanbieter",
            "paragraphs": [
              "Jede Einrichtung endet gleich: Partnerlinks und Gutscheincodes werden gutgeschrieben, Verlängerungen zahlen weiter an den Partner, der den Kunden gebracht hat, Erstattungen und Rückbuchungen holen die Provision zurück, und der Testmodus zahlt nie aus. Wähle die Anleitung für deine Zahlungsart:"
            ],
            "table": {
              "headers": [
                "Du nimmst Zahlungen an mit",
                "Einrichtung"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "Mit einem Klick verbinden"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "Shopify-App installieren"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "WordPress-Plugin installieren"
                ],
                [
                  "[Polar](guide:polar)",
                  "Mit einem Klick verbinden"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "Webhook-Secret einfügen"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "Webhook-Secret einfügen"
                ],
                [
                  "[Creem](guide:creem)",
                  "Ohne Code: eine Webhook-Adresse einfügen"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "Ohne Code: eine Webhook-Adresse einfügen"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "Ohne Code: eine Webhook-Adresse einfügen"
                ],
                [
                  "[Clink, ein regionaler Anbieter oder jeder Anbieter mit Webhooks](guide:any-provider)",
                  "Ohne Code: Felder aus einer Testlieferung zuordnen"
                ],
                [
                  "[Gumroad, PayPal, Chargebee, Braintree, eigene Abrechnung](guide:server-events)",
                  "API-Aufruf oder signiertes Ereignis"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "Webhooks des Stores oder Abrechnungsdienstes"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "Steuern, Gebühren und Merchants of Record",
            "paragraphs": [
              "Provisionen werden auf das berechnet, was du tatsächlich behältst. Steuern sind ausgenommen; Merchants of Record (Polar, Paddle, Lemon Squeezy, Creem) erheben und führen Umsatzsteuer ab, und diese Steuer wird nie verprovisioniert. Die 15 % oder 30 % der App-Stores werden ebenfalls abgezogen. Geschenkkarten-Zahlungen bei Shopify-Bestellungen werden nicht verprovisioniert.",
              "Beträge in anderen Währungen werden zum Kurs am Verkaufstag umgerechnet, und Erstattungen nutzen denselben Kurs, sodass eine Erstattung nie mehr zurückholt, als gezahlt wurde."
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "Stripe mit einem Klick verbinden: Checkouts, Abo-Verlängerungen und Promotion Codes werden Partnern gutgeschrieben; Erstattungen, Gutschriften und Streitfälle werden für dich erledigt."
      },
      "mobile": {
        "title": "Mobile Apps: Partnercodes ohne IDFA",
        "shortTitle": "Mobile Apps",
        "summary": "Partner bewerben deine iOS- und Android-App mit Codes und Links, ohne IDFA und ohne ATT-Abfrage; Käufe kommen aus App Store, Google Play, RevenueCat oder Adapty."
      }
    }
  },
  "es": {
    "categories": {
      "partners": "Gestión de partners",
      "sdks": "SDKs",
      "commerce": "Proveedores de pago"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "Acredita a los partners los pagos, suscripciones y códigos de descuento de Polar; los reembolsos se descuentan solos."
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "Acredita a los partners las transacciones y renovaciones de Paddle Billing mediante custom data; los ajustes se descuentan."
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "Acredita a los partners los pedidos y pagos de suscripción de Lemon Squeezy mediante los datos personalizados del checkout."
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "Atribuye a los socios las suscripciones, renovaciones y facturas de Chargebee; los reembolsos y las notas de crédito retiran la comisión una sola vez."
      },
      "woocommerce": {
        "title": "WordPress y WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "El plugin de OpenFiliate acredita a los partners los pedidos y renovaciones de WooCommerce y añade un portal de partners a tu web."
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "Conecta Creem sin código: pega una dirección de webhook, envía una prueba y los pagos, renovaciones y reembolsos se acreditan a los partners."
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "Conecta Dodo Payments sin código: pega una dirección de webhook, envía una prueba y los pagos, reembolsos y disputas se acreditan a los partners."
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "Conecta Razorpay sin código: pega una dirección de webhook, envía una prueba y los pagos, cargos de suscripción, reembolsos y disputas se acreditan a los partners."
      },
      "any-provider": {
        "title": "Cualquier otro proveedor (sin código)",
        "shortTitle": "Cualquier proveedor (sin código)",
        "summary": "Clink, pasarelas regionales o tu propia facturación: si envía webhooks, conéctalo sin código. OpenFiliate verifica su firma y asigna los campos a partir de un envío real."
      },
      "server-events": {
        "title": "Registra ventas desde tu servidor",
        "shortTitle": "Desde tu servidor",
        "summary": "Para proveedores cuyos webhooks ya gestionas (Gumroad, PayPal, Chargebee, Braintree, facturación propia): registra ventas, renovaciones y reembolsos con la API o eventos firmados."
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "Acredita a los partners las compras y suscripciones de iOS con App Store Server Notifications V2, descontando la comisión de Apple y los reembolsos."
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "Acredita a los partners las compras y suscripciones de Android con las notificaciones en tiempo real de Google Play."
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "Acredita a los partners las compras de App Store, Google Play y Amazon con los webhooks y atributos de suscriptor de RevenueCat."
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "Acredita a los partners las compras registradas por Adapty con sus webhooks y atributos de perfil."
      },
      "clerk-auth0": {
        "title": "Registros con Clerk y Auth0",
        "shortTitle": "Clerk y Auth0",
        "summary": "Vincula cada nuevo registro al partner que lo trajo, antes de que pague, con los webhooks de usuario de Clerk o Auth0."
      },
      "sdk-web": {
        "title": "SDK web (React, Next.js, Vue)",
        "shortTitle": "Web (React, Next.js)",
        "summary": "Atribución tipada para apps de una sola página: capta enlaces y códigos de partners, modo de consentimiento y enlaces de checkout."
      },
      "sdk-node": {
        "title": "SDK de Node.js & TypeScript",
        "shortTitle": "Node.js",
        "summary": "Cliente Node.js para Node.js, Cloudflare Workers, Bun, Deno: registra ventas y reembolsos, lee las cookies de referencia y verifica webhooks."
      },
      "sdk-python": {
        "title": "SDK de Python",
        "shortTitle": "Python",
        "summary": "Cliente Python para Django, FastAPI, Flask: registra ventas y reembolsos, lee las cookies de referencia y verifica webhooks."
      },
      "sdk-go": {
        "title": "SDK de Go",
        "shortTitle": "Go",
        "summary": "Cliente Go para net/http, Gin, Chi: registra ventas y reembolsos, lee las cookies de referencia y verifica webhooks."
      },
      "sdk-php": {
        "title": "SDK de PHP",
        "shortTitle": "PHP",
        "summary": "Cliente PHP para Laravel, Symfony: registra ventas y reembolsos, lee las cookies de referencia y verifica webhooks."
      },
      "sdk-ruby": {
        "title": "SDK de Ruby",
        "shortTitle": "Ruby",
        "summary": "Cliente Ruby para Rails, Sinatra: registra ventas y reembolsos, lee las cookies de referencia y verifica webhooks."
      },
      "sdk-java": {
        "title": "SDK de Java",
        "shortTitle": "Java",
        "summary": "Cliente Java 17+ para Spring Boot y Quarkus: envía conversiones y reembolsos y verifica webhooks."
      },
      "sdk-dotnet": {
        "title": "SDK de .NET (C#)",
        "shortTitle": ".NET",
        "summary": "Cliente .NET 8+ para ASP.NET Core: registra conversiones y verifica webhooks."
      },
      "sdk-rust": {
        "title": "SDK de Rust",
        "shortTitle": "Rust",
        "summary": "Cliente Rust asíncrono para Axum y Actix: registra conversiones y verifica webhooks."
      },
      "sdk-swift": {
        "title": "SDK de Swift (iOS y macOS)",
        "shortTitle": "Swift (iOS)",
        "summary": "OpenFiliateKit para iOS 15+ y macOS 13+: canjea códigos de partners y pasa el appAccountToken de StoreKit 2, sin IDFA."
      },
      "sdk-kotlin": {
        "title": "SDK de Kotlin (Android)",
        "shortTitle": "Kotlin (Android)",
        "summary": "Cliente Android: canjea códigos de partners y fija el obfuscatedAccountId de Play Billing para acreditar compras y renovaciones."
      },
      "sdk-react-native": {
        "title": "SDK de React Native y Expo",
        "shortTitle": "React Native",
        "summary": "Canjea códigos de partners en apps de React Native y Expo, desbloquea ofertas y pasa la atribución a RevenueCat."
      },
      "sdk-flutter": {
        "title": "SDK de Flutter",
        "shortTitle": "Flutter",
        "summary": "Canjea códigos de partners en apps de Flutter para iOS, Android y web y desbloquea la oferta del partner."
      },
      "ecommerce-mor": {
        "title": "Proveedores de pago: elige tu configuración",
        "shortTitle": "Resumen",
        "summary": "Qué guía seguir según tu proveedor de pago: conexiones nativas, fuentes de webhooks sin código, tiendas de apps o registro desde tu servidor.",
        "sections": {
          "choose": {
            "heading": "Elige tu proveedor",
            "paragraphs": [
              "Toda configuración termina igual: los enlaces y códigos de partners se acreditan, las renovaciones siguen pagando al partner que trajo al cliente, los reembolsos y contracargos retiran la comisión, y el modo de prueba nunca paga. Elige la guía según cómo cobras:"
            ],
            "table": {
              "headers": [
                "Cobras con",
                "Configuración"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "Conexión en un clic"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "Instala la app de Shopify"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "Instala el plugin de WordPress"
                ],
                [
                  "[Polar](guide:polar)",
                  "Conexión en un clic"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "Pega un secreto de webhook"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "Pega un secreto de webhook"
                ],
                [
                  "[Creem](guide:creem)",
                  "Sin código: pega una dirección de webhook"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "Sin código: pega una dirección de webhook"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "Sin código: pega una dirección de webhook"
                ],
                [
                  "[Clink, una pasarela regional o cualquier proveedor que envíe webhooks](guide:any-provider)",
                  "Sin código: asigna sus campos desde un envío de prueba"
                ],
                [
                  "[Gumroad, PayPal, Chargebee, Braintree, facturación propia](guide:server-events)",
                  "Llamada a la API o evento firmado"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "Webhooks de la tienda o del servicio de facturación"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "Impuestos, comisiones y merchants of record",
            "paragraphs": [
              "Las comisiones se calculan sobre lo que realmente conservas. Los impuestos se excluyen; los merchants of record (Polar, Paddle, Lemon Squeezy, Creem) cobran y liquidan el IVA, y ese impuesto nunca genera comisión. También se descuenta el 15 % o 30 % de las tiendas de apps. El pago con tarjeta regalo en pedidos de Shopify no genera comisión.",
              "Los importes en otras monedas se convierten al tipo del día de la venta, y los reembolsos usan el mismo tipo, así que un reembolso nunca retira más de lo pagado."
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "Conecta Stripe con un clic: los pagos, renovaciones y códigos promocionales se acreditan a los partners, y nosotros gestionamos reembolsos, notas de crédito y disputas."
      },
      "mobile": {
        "title": "Apps móviles: códigos de partner sin IDFA",
        "shortTitle": "Apps móviles",
        "summary": "Los partners promocionan tu app de iOS y Android con códigos y enlaces, sin IDFA ni aviso ATT; las compras llegan desde App Store, Google Play, RevenueCat o Adapty."
      }
    }
  },
  "fr": {
    "categories": {
      "partners": "Gérer les partenaires",
      "sdks": "SDK",
      "commerce": "Prestataires de paiement"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "Créditez aux partenaires les paiements, abonnements et codes promo Polar ; les remboursements sont repris automatiquement."
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "Créditez aux partenaires les transactions et renouvellements Paddle Billing via les custom data ; les ajustements sont repris."
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "Créditez aux partenaires les commandes et paiements d'abonnement Lemon Squeezy via les données personnalisées du paiement."
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "Attribuez les abonnements, renouvellements et factures Chargebee aux partenaires ; les remboursements et les avoirs reprennent la commission une seule fois."
      },
      "woocommerce": {
        "title": "WordPress et WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "Le plugin OpenFiliate crédite aux partenaires les commandes et renouvellements WooCommerce et ajoute un espace partenaires à votre site."
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "Connectez Creem sans code : collez une adresse webhook, envoyez un test, et les paiements, renouvellements et remboursements sont crédités aux partenaires."
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "Connectez Dodo Payments sans code : collez une adresse webhook, envoyez un test, et les paiements, remboursements et litiges sont crédités aux partenaires."
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "Connectez Razorpay sans code : collez une adresse webhook, envoyez un test, et les paiements, prélèvements d'abonnement, remboursements et litiges sont crédités aux partenaires."
      },
      "any-provider": {
        "title": "Tout autre prestataire (sans code)",
        "shortTitle": "Tout prestataire (sans code)",
        "summary": "Clink, passerelles régionales ou votre propre facturation : s'il envoie des webhooks, connectez-le sans code. OpenFiliate vérifie sa signature et associe ses champs à partir d'un envoi réel."
      },
      "server-events": {
        "title": "Déclarer les ventes depuis votre serveur",
        "shortTitle": "Depuis votre serveur",
        "summary": "Pour les prestataires dont vous traitez déjà les webhooks (Gumroad, PayPal, Chargebee, Braintree, facturation maison) : déclarez ventes, renouvellements et remboursements via l'API ou des événements signés."
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "Créditez aux partenaires les achats et abonnements iOS via App Store Server Notifications V2, commission Apple et remboursements compris."
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "Créditez aux partenaires les achats et abonnements Android via les notifications en temps réel de Google Play."
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "Créditez aux partenaires les achats App Store, Google Play et Amazon via les webhooks et attributs d'abonné RevenueCat."
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "Créditez aux partenaires les achats suivis par Adapty via ses webhooks et attributs de profil."
      },
      "clerk-auth0": {
        "title": "Inscriptions avec Clerk et Auth0",
        "shortTitle": "Clerk et Auth0",
        "summary": "Reliez chaque nouvelle inscription au partenaire qui l'a apportée, avant le paiement, via les webhooks utilisateur de Clerk ou Auth0."
      },
      "sdk-web": {
        "title": "SDK web (React, Next.js, Vue)",
        "shortTitle": "Web (React, Next.js)",
        "summary": "Attribution typée pour les applications monopages : liens et codes partenaires, mode consentement, décoration des liens de paiement."
      },
      "sdk-node": {
        "title": "SDK Node.js & TypeScript",
        "shortTitle": "Node.js",
        "summary": "Client Node.js pour Node.js, Cloudflare Workers, Bun, Deno : enregistrez ventes et remboursements, lisez les cookies de recommandation, vérifiez les webhooks."
      },
      "sdk-python": {
        "title": "SDK Python",
        "shortTitle": "Python",
        "summary": "Client Python pour Django, FastAPI, Flask : enregistrez ventes et remboursements, lisez les cookies de recommandation, vérifiez les webhooks."
      },
      "sdk-go": {
        "title": "SDK Go",
        "shortTitle": "Go",
        "summary": "Client Go pour net/http, Gin, Chi : enregistrez ventes et remboursements, lisez les cookies de recommandation, vérifiez les webhooks."
      },
      "sdk-php": {
        "title": "SDK PHP",
        "shortTitle": "PHP",
        "summary": "Client PHP pour Laravel, Symfony : enregistrez ventes et remboursements, lisez les cookies de recommandation, vérifiez les webhooks."
      },
      "sdk-ruby": {
        "title": "SDK Ruby",
        "shortTitle": "Ruby",
        "summary": "Client Ruby pour Rails, Sinatra : enregistrez ventes et remboursements, lisez les cookies de recommandation, vérifiez les webhooks."
      },
      "sdk-java": {
        "title": "SDK Java",
        "shortTitle": "Java",
        "summary": "Client Java 17+ pour Spring Boot et Quarkus : envoyez conversions et remboursements, vérifiez les webhooks."
      },
      "sdk-dotnet": {
        "title": "SDK .NET (C#)",
        "shortTitle": ".NET",
        "summary": "Client .NET 8+ pour ASP.NET Core : enregistrez les conversions et vérifiez les webhooks."
      },
      "sdk-rust": {
        "title": "SDK Rust",
        "shortTitle": "Rust",
        "summary": "Client Rust asynchrone pour Axum et Actix : enregistrez les conversions et vérifiez les webhooks."
      },
      "sdk-swift": {
        "title": "SDK Swift (iOS et macOS)",
        "shortTitle": "Swift (iOS)",
        "summary": "OpenFiliateKit pour iOS 15+ et macOS 13+ : utilisez les codes partenaires et transmettez l'appAccountToken StoreKit 2, sans IDFA."
      },
      "sdk-kotlin": {
        "title": "SDK Kotlin (Android)",
        "shortTitle": "Kotlin (Android)",
        "summary": "Client Android : utilisez les codes partenaires et définissez l'obfuscatedAccountId de Play Billing pour créditer achats et renouvellements."
      },
      "sdk-react-native": {
        "title": "SDK React Native et Expo",
        "shortTitle": "React Native",
        "summary": "Utilisez les codes partenaires dans les apps React Native et Expo, débloquez les offres et transmettez l'attribution à RevenueCat."
      },
      "sdk-flutter": {
        "title": "SDK Flutter",
        "shortTitle": "Flutter",
        "summary": "Utilisez les codes partenaires dans les apps Flutter sur iOS, Android et le web, et débloquez l'offre du partenaire."
      },
      "ecommerce-mor": {
        "title": "Prestataires de paiement : choisir son installation",
        "shortTitle": "Vue d'ensemble",
        "summary": "Quel guide suivre selon votre prestataire : connexions natives, sources webhook sans code, boutiques d'applications ou déclaration depuis votre serveur.",
        "sections": {
          "choose": {
            "heading": "Choisissez votre prestataire",
            "paragraphs": [
              "Chaque installation aboutit au même résultat : liens et codes partenaires crédités, renouvellements payés au partenaire qui a apporté le client, remboursements et rétrofacturations qui reprennent la commission, et mode test qui ne paie jamais. Choisissez le guide selon votre mode d'encaissement :"
            ],
            "table": {
              "headers": [
                "Vous encaissez avec",
                "Installation"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "Connexion en un clic"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "Installer l'app Shopify"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "Installer le plugin WordPress"
                ],
                [
                  "[Polar](guide:polar)",
                  "Connexion en un clic"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "Coller un secret de webhook"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "Coller un secret de webhook"
                ],
                [
                  "[Creem](guide:creem)",
                  "Sans code : coller une adresse webhook"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "Sans code : coller une adresse webhook"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "Sans code : coller une adresse webhook"
                ],
                [
                  "[Clink, une passerelle régionale ou tout prestataire qui envoie des webhooks](guide:any-provider)",
                  "Sans code : associer ses champs depuis un envoi test"
                ],
                [
                  "[Gumroad, PayPal, Chargebee, Braintree, votre facturation](guide:server-events)",
                  "Appel API ou événement signé"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "Webhooks de la boutique ou du service de facturation"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "Taxes, frais et merchants of record",
            "paragraphs": [
              "Les commissions sont calculées sur ce que vous gardez réellement. Les taxes sont exclues ; les merchants of record (Polar, Paddle, Lemon Squeezy, Creem) collectent et reversent la TVA, qui n'est jamais commissionnée. Les 15 % ou 30 % des boutiques d'applications sont aussi déduits. Le paiement par carte cadeau sur les commandes Shopify n'est pas commissionné.",
              "Les montants dans d'autres devises sont convertis au taux du jour de la vente, et les remboursements utilisent le même taux : un remboursement ne reprend jamais plus que ce qui a été payé."
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "Connectez Stripe en un clic : paiements, renouvellements et codes promo sont crédités aux partenaires ; remboursements, avoirs et litiges sont gérés pour vous."
      },
      "mobile": {
        "title": "Applications mobiles : codes partenaires sans IDFA",
        "shortTitle": "Applications mobiles",
        "summary": "Les partenaires promeuvent votre app iOS et Android avec des codes et des liens, sans IDFA ni demande ATT ; les achats viennent de l'App Store, Google Play, RevenueCat ou Adapty."
      }
    }
  },
  "pt-BR": {
    "categories": {
      "partners": "Gestão de parceiros",
      "sdks": "SDKs",
      "commerce": "Provedores de pagamento"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "Credite aos parceiros os checkouts, assinaturas e cupons do Polar; reembolsos são estornados automaticamente."
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "Credite aos parceiros as transações e renovações do Paddle Billing via custom data; ajustes são estornados."
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "Credite aos parceiros os pedidos e pagamentos de assinatura do Lemon Squeezy via dados personalizados do checkout."
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "Credite assinaturas, renovações e faturas do Chargebee aos parceiros; reembolsos e notas de crédito estornam a comissão uma única vez."
      },
      "woocommerce": {
        "title": "WordPress e WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "O plugin do OpenFiliate credita aos parceiros os pedidos e renovações do WooCommerce e adiciona um portal de parceiros ao seu site."
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "Conecte o Creem sem código: cole um endereço de webhook, envie um teste e pagamentos, renovações e reembolsos são creditados aos parceiros."
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "Conecte o Dodo Payments sem código: cole um endereço de webhook, envie um teste e pagamentos, reembolsos e contestações são creditados aos parceiros."
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "Conecte o Razorpay sem código: cole um endereço de webhook, envie um teste e pagamentos, cobranças de assinatura, reembolsos e contestações são creditados aos parceiros."
      },
      "any-provider": {
        "title": "Qualquer outro provedor (sem código)",
        "shortTitle": "Qualquer provedor (sem código)",
        "summary": "Clink, gateways regionais ou sua própria cobrança: se ele envia webhooks, conecte sem código. O OpenFiliate verifica a assinatura e mapeia os campos a partir de um envio real."
      },
      "server-events": {
        "title": "Registre vendas pelo seu servidor",
        "shortTitle": "Pelo seu servidor",
        "summary": "Para provedores cujos webhooks você já trata (Gumroad, PayPal, Chargebee, Braintree, cobrança própria): registre vendas, renovações e reembolsos pela API ou por eventos assinados."
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "Credite aos parceiros compras e assinaturas no iOS via App Store Server Notifications V2, já descontando a taxa da Apple e os reembolsos."
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "Credite aos parceiros compras e assinaturas no Android via notificações em tempo real do Google Play."
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "Credite aos parceiros compras da App Store, Google Play e Amazon via webhooks e atributos de assinante do RevenueCat."
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "Credite aos parceiros as compras registradas pelo Adapty via webhooks e atributos de perfil."
      },
      "clerk-auth0": {
        "title": "Cadastros com Clerk e Auth0",
        "shortTitle": "Clerk e Auth0",
        "summary": "Ligue cada novo cadastro ao parceiro que o trouxe, antes do pagamento, com os webhooks de usuário do Clerk ou Auth0."
      },
      "sdk-web": {
        "title": "SDK web (React, Next.js, Vue)",
        "shortTitle": "Web (React, Next.js)",
        "summary": "Atribuição tipada para apps de página única: capture links e cupons de parceiros, modo de consentimento e links de checkout."
      },
      "sdk-node": {
        "title": "SDK Node.js & TypeScript",
        "shortTitle": "Node.js",
        "summary": "Cliente Node.js para Node.js, Cloudflare Workers, Bun, Deno: registre vendas e reembolsos, leia cookies de indicação e verifique webhooks."
      },
      "sdk-python": {
        "title": "SDK Python",
        "shortTitle": "Python",
        "summary": "Cliente Python para Django, FastAPI, Flask: registre vendas e reembolsos, leia cookies de indicação e verifique webhooks."
      },
      "sdk-go": {
        "title": "SDK Go",
        "shortTitle": "Go",
        "summary": "Cliente Go para net/http, Gin, Chi: registre vendas e reembolsos, leia cookies de indicação e verifique webhooks."
      },
      "sdk-php": {
        "title": "SDK PHP",
        "shortTitle": "PHP",
        "summary": "Cliente PHP para Laravel, Symfony: registre vendas e reembolsos, leia cookies de indicação e verifique webhooks."
      },
      "sdk-ruby": {
        "title": "SDK Ruby",
        "shortTitle": "Ruby",
        "summary": "Cliente Ruby para Rails, Sinatra: registre vendas e reembolsos, leia cookies de indicação e verifique webhooks."
      },
      "sdk-java": {
        "title": "SDK Java",
        "shortTitle": "Java",
        "summary": "Cliente Java 17+ para Spring Boot e Quarkus: envie conversões e reembolsos e verifique webhooks."
      },
      "sdk-dotnet": {
        "title": "SDK .NET (C#)",
        "shortTitle": ".NET",
        "summary": "Cliente .NET 8+ para ASP.NET Core: registre conversões e verifique webhooks."
      },
      "sdk-rust": {
        "title": "SDK Rust",
        "shortTitle": "Rust",
        "summary": "Cliente Rust assíncrono para Axum e Actix: registre conversões e verifique webhooks."
      },
      "sdk-swift": {
        "title": "SDK Swift (iOS e macOS)",
        "shortTitle": "Swift (iOS)",
        "summary": "OpenFiliateKit para iOS 15+ e macOS 13+: resgate cupons de parceiros e passe o appAccountToken do StoreKit 2, sem IDFA."
      },
      "sdk-kotlin": {
        "title": "SDK Kotlin (Android)",
        "shortTitle": "Kotlin (Android)",
        "summary": "Cliente Android: resgate cupons de parceiros e defina o obfuscatedAccountId do Play Billing para creditar compras e renovações."
      },
      "sdk-react-native": {
        "title": "SDK React Native e Expo",
        "shortTitle": "React Native",
        "summary": "Resgate cupons de parceiros em apps React Native e Expo, libere ofertas e passe a atribuição ao RevenueCat."
      },
      "sdk-flutter": {
        "title": "SDK Flutter",
        "shortTitle": "Flutter",
        "summary": "Resgate cupons de parceiros em apps Flutter no iOS, Android e web e libere a oferta do parceiro."
      },
      "ecommerce-mor": {
        "title": "Provedores de pagamento: escolha sua configuração",
        "shortTitle": "Visão geral",
        "summary": "Qual guia seguir para o seu provedor: conexões nativas, fontes de webhook sem código, lojas de apps ou registro pelo seu servidor.",
        "sections": {
          "choose": {
            "heading": "Escolha seu provedor",
            "paragraphs": [
              "Toda configuração termina igual: links e cupons de parceiros são creditados, renovações continuam pagando o parceiro que trouxe o cliente, reembolsos e chargebacks estornam a comissão, e o modo de teste nunca paga. Escolha o guia conforme sua forma de receber:"
            ],
            "table": {
              "headers": [
                "Você recebe pagamentos com",
                "Configuração"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "Conexão em um clique"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "Instale o app da Shopify"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "Instale o plugin do WordPress"
                ],
                [
                  "[Polar](guide:polar)",
                  "Conexão em um clique"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "Cole um segredo de webhook"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "Cole um segredo de webhook"
                ],
                [
                  "[Creem](guide:creem)",
                  "Sem código: cole um endereço de webhook"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "Sem código: cole um endereço de webhook"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "Sem código: cole um endereço de webhook"
                ],
                [
                  "[Clink, um gateway regional ou qualquer provedor que envie webhooks](guide:any-provider)",
                  "Sem código: mapeie os campos de um envio de teste"
                ],
                [
                  "[Gumroad, PayPal, Chargebee, Braintree, cobrança própria](guide:server-events)",
                  "Chamada de API ou evento assinado"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "Webhooks da loja ou do serviço de cobrança"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "Impostos, taxas e merchants of record",
            "paragraphs": [
              "As comissões são calculadas sobre o que você realmente fica. Impostos são excluídos; merchants of record (Polar, Paddle, Lemon Squeezy, Creem) cobram e recolhem os impostos, e esse imposto nunca gera comissão. Os 15% ou 30% das lojas de apps também são descontados. Pagamentos com cartão-presente em pedidos da Shopify não geram comissão.",
              "Valores em outras moedas são convertidos pela cotação do dia da venda, e os reembolsos usam a mesma cotação, então um reembolso nunca estorna mais do que foi pago."
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "Conecte o Stripe com um clique: checkouts, renovações e códigos promocionais são creditados aos parceiros, e reembolsos, notas de crédito e contestações são tratados para você."
      },
      "mobile": {
        "title": "Apps móveis: cupons de parceiros sem IDFA",
        "shortTitle": "Apps móveis",
        "summary": "Parceiros divulgam seu app iOS e Android com cupons e links, sem IDFA nem aviso ATT; as compras vêm da App Store, Google Play, RevenueCat ou Adapty."
      }
    }
  },
  "ja": {
    "categories": {
      "partners": "パートナー管理",
      "sdks": "SDK",
      "commerce": "決済サービス"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "Polar の購入、サブスクリプション、割引コードをパートナーに付与。返金は自動で取り消されます。"
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "Paddle Billing の取引と更新を custom data でパートナーに付与。調整(返金)は取り消されます。"
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "Lemon Squeezy の注文とサブスクリプション支払いを、チェックアウトのカスタムデータでパートナーに付与。"
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "Chargebee のサブスクリプション、更新、請求書をパートナーに計上します。返金とクレジットノートではコミッションが一度だけ取り消されます。"
      },
      "woocommerce": {
        "title": "WordPress と WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "OpenFiliate の WordPress プラグインが、WooCommerce の注文と更新をパートナーに付与し、サイトにパートナーポータルを追加します。"
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "Creem をコード不要で接続。Webhook アドレスを貼り付けてテストを送るだけで、購入・更新・返金がパートナーに付与されます。"
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "Dodo Payments をコード不要で接続。Webhook アドレスを貼り付けてテストを送るだけで、支払い・返金・異議申し立てがパートナーに付与されます。"
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "Razorpay をコード不要で接続。Webhook アドレスを貼り付けてテストを送るだけで、支払い・サブスクリプション課金・返金・異議申し立てがパートナーに付与されます。"
      },
      "any-provider": {
        "title": "その他の決済サービス(コード不要)",
        "shortTitle": "その他(コード不要)",
        "summary": "Clink、地域の決済ゲートウェイ、自社の課金システムでも、Webhook を送れればコード不要で接続できます。署名を検証し、実際の配信から項目を対応付けます。"
      },
      "server-events": {
        "title": "自社サーバーから売上を報告",
        "shortTitle": "自社サーバーから",
        "summary": "Webhook を自社で処理している場合(Gumroad、PayPal、Chargebee、Braintree、自社課金):API または署名付きイベントで売上・更新・返金を報告。"
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "App Store Server Notifications V2 で iOS のアプリ内課金とサブスクリプションをパートナーに付与。Apple の手数料と返金も処理します。"
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "Google Play のリアルタイム デベロッパー通知で、Android のアプリ内課金とサブスクリプションをパートナーに付与。"
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "RevenueCat の Webhook とサブスクライバー属性で、App Store・Google Play・Amazon の購入をパートナーに付与。"
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "Adapty の Webhook とプロフィール属性で、Adapty が記録した購入をパートナーに付与。"
      },
      "clerk-auth0": {
        "title": "Clerk と Auth0 での新規登録",
        "shortTitle": "Clerk と Auth0",
        "summary": "Clerk や Auth0 のユーザー Webhook で、新規登録を支払い前の時点で紹介元パートナーに紐付け。"
      },
      "sdk-web": {
        "title": "Web SDK(React・Next.js・Vue)",
        "shortTitle": "Web(React・Next.js)",
        "summary": "SPA 向けの型付きアトリビューション。パートナーのリンクとコードの取得、同意モード、チェックアウトリンクへの付与。"
      },
      "sdk-node": {
        "title": "Node.js & TypeScript SDK",
        "shortTitle": "Node.js",
        "summary": "Node.js, Cloudflare Workers, Bun, Deno 向けの Node.js クライアント。売上と返金の記録、紹介 Cookie の読み取り、Webhook の検証。"
      },
      "sdk-python": {
        "title": "Python SDK",
        "shortTitle": "Python",
        "summary": "Django, FastAPI, Flask 向けの Python クライアント。売上と返金の記録、紹介 Cookie の読み取り、Webhook の検証。"
      },
      "sdk-go": {
        "title": "Go SDK",
        "shortTitle": "Go",
        "summary": "net/http, Gin, Chi 向けの Go クライアント。売上と返金の記録、紹介 Cookie の読み取り、Webhook の検証。"
      },
      "sdk-php": {
        "title": "PHP SDK",
        "shortTitle": "PHP",
        "summary": "Laravel, Symfony 向けの PHP クライアント。売上と返金の記録、紹介 Cookie の読み取り、Webhook の検証。"
      },
      "sdk-ruby": {
        "title": "Ruby SDK",
        "shortTitle": "Ruby",
        "summary": "Rails, Sinatra 向けの Ruby クライアント。売上と返金の記録、紹介 Cookie の読み取り、Webhook の検証。"
      },
      "sdk-java": {
        "title": "Java SDK",
        "shortTitle": "Java",
        "summary": "Spring Boot・Quarkus 向け Java 17+ クライアント。コンバージョンと返金の送信、Webhook の検証。"
      },
      "sdk-dotnet": {
        "title": ".NET SDK(C#)",
        "shortTitle": ".NET",
        "summary": "ASP.NET Core 向け .NET 8+ クライアント。コンバージョンの記録と Webhook の検証。"
      },
      "sdk-rust": {
        "title": "Rust SDK",
        "shortTitle": "Rust",
        "summary": "Axum・Actix 向けの非同期 Rust クライアント。コンバージョンの記録と Webhook の検証。"
      },
      "sdk-swift": {
        "title": "Swift SDK(iOS・macOS)",
        "shortTitle": "Swift(iOS)",
        "summary": "iOS 15+・macOS 13+ 向け OpenFiliateKit。パートナーコードを引き換え、StoreKit 2 の appAccountToken を渡します。IDFA 不要。"
      },
      "sdk-kotlin": {
        "title": "Kotlin SDK(Android)",
        "shortTitle": "Kotlin(Android)",
        "summary": "Android クライアント。パートナーコードを引き換え、Play Billing の obfuscatedAccountId を設定して購入と更新を付与。"
      },
      "sdk-react-native": {
        "title": "React Native・Expo SDK",
        "shortTitle": "React Native",
        "summary": "React Native・Expo アプリでパートナーコードを引き換え、特典を解放し、アトリビューションを RevenueCat に渡します。"
      },
      "sdk-flutter": {
        "title": "Flutter SDK",
        "shortTitle": "Flutter",
        "summary": "iOS・Android・Web の Flutter アプリでパートナーコードを引き換え、パートナーの特典を解放。"
      },
      "ecommerce-mor": {
        "title": "決済サービス:設定方法を選ぶ",
        "shortTitle": "概要",
        "summary": "決済サービスごとに読むべきガイド:ネイティブ連携、コード不要の Webhook 受信、アプリストア、自社サーバーからの報告。",
        "sections": {
          "choose": {
            "heading": "決済サービスを選ぶ",
            "paragraphs": [
              "どの設定でも結果は同じです。パートナーのリンクやコードが付与され、更新は顧客を紹介したパートナーに支払われ続け、返金やチャージバックでは報酬が取り消され、テストモードでは支払いが発生しません。決済方法に合うガイドを選んでください:"
            ],
            "table": {
              "headers": [
                "利用している決済",
                "設定方法"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "ワンクリックで接続"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "Shopify アプリをインストール"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "WordPress プラグインをインストール"
                ],
                [
                  "[Polar](guide:polar)",
                  "ワンクリックで接続"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "Webhook シークレットを貼り付け"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "Webhook シークレットを貼り付け"
                ],
                [
                  "[Creem](guide:creem)",
                  "コード不要:Webhook アドレスを貼り付け"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "コード不要:Webhook アドレスを貼り付け"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "コード不要:Webhook アドレスを貼り付け"
                ],
                [
                  "[Clink、地域の決済ゲートウェイ、Webhook を送れる任意のサービス](guide:any-provider)",
                  "コード不要:テスト配信から項目を対応付け"
                ],
                [
                  "[Gumroad、PayPal、Chargebee、Braintree、自社課金](guide:server-events)",
                  "API 呼び出しまたは署名付きイベント"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "ストアまたは課金サービスの Webhook"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "税金・手数料と Merchant of Record",
            "paragraphs": [
              "報酬は実際に手元に残る金額で計算されます。税金は除外され、Merchant of Record(Polar、Paddle、Lemon Squeezy、Creem)が徴収・納付する税には報酬が発生しません。アプリストアの 15% または 30% の手数料も差し引かれます。Shopify 注文のギフトカード支払い分には報酬が発生しません。",
              "他の通貨の金額は販売日のレートで換算され、返金にも同じレートが使われるため、支払額を超えて取り消されることはありません。"
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "Stripe をワンクリックで接続。購入、更新、プロモーションコードがパートナーに付与され、返金・クレジットノート・異議申し立ても処理されます。"
      },
      "mobile": {
        "title": "モバイルアプリ:IDFA 不要のパートナーコード",
        "shortTitle": "モバイルアプリ",
        "summary": "パートナーがコードやリンクで iOS・Android アプリを紹介。IDFA や ATT の確認は不要で、購入は App Store・Google Play・RevenueCat・Adapty から記録されます。"
      }
    }
  },
  "ko": {
    "categories": {
      "partners": "파트너 관리",
      "sdks": "SDK",
      "commerce": "결제 서비스"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "Polar 결제, 구독, 할인 코드를 파트너에게 적립하고 환불은 자동으로 회수합니다."
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "Paddle Billing 거래와 갱신을 custom data로 파트너에게 적립하고 조정(환불)은 회수합니다."
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "Lemon Squeezy 주문과 구독 결제를 체크아웃 커스텀 데이터로 파트너에게 적립합니다."
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "Chargebee 구독, 갱신, 인보이스를 파트너 실적으로 적립합니다. 환불과 대변 메모는 커미션을 한 번만 회수합니다."
      },
      "woocommerce": {
        "title": "WordPress & WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "OpenFiliate WordPress 플러그인이 WooCommerce 주문과 구독 갱신을 파트너에게 적립하고 사이트에 파트너 포털을 추가합니다."
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "Creem를 코드 없이 연결: 웹훅 주소를 붙여 넣고 테스트를 보내면 결제·갱신·환불이 파트너에게 적립됩니다."
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "Dodo Payments를 코드 없이 연결: 웹훅 주소를 붙여 넣고 테스트를 보내면 결제·환불·분쟁이 파트너에게 적립됩니다."
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "Razorpay를 코드 없이 연결: 웹훅 주소를 붙여 넣고 테스트를 보내면 결제·구독 청구·환불·분쟁이 파트너에게 적립됩니다."
      },
      "any-provider": {
        "title": "기타 결제 서비스 (코드 없이)",
        "shortTitle": "기타 서비스 (코드 없이)",
        "summary": "Clink, 지역 결제 게이트웨이, 자체 결제 시스템도 웹훅을 보낼 수 있으면 코드 없이 연결됩니다. 서명을 검증하고 실제 전송 내용으로 필드를 매핑합니다."
      },
      "server-events": {
        "title": "자체 서버에서 판매 보고",
        "shortTitle": "자체 서버에서",
        "summary": "웹훅을 이미 직접 처리한다면(Gumroad, PayPal, Chargebee, Braintree, 자체 결제): API나 서명된 이벤트로 판매·갱신·환불을 보고하세요."
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "App Store Server Notifications V2로 iOS 인앱 구매와 구독을 파트너에게 적립합니다. Apple 수수료와 환불도 처리합니다."
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "Google Play 실시간 개발자 알림으로 Android 인앱 구매와 구독을 파트너에게 적립합니다."
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "RevenueCat 웹훅과 구독자 속성으로 App Store, Google Play, Amazon 구매를 파트너에게 적립합니다."
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "Adapty 웹훅과 프로필 속성으로 Adapty가 기록한 구매를 파트너에게 적립합니다."
      },
      "clerk-auth0": {
        "title": "Clerk & Auth0 가입",
        "shortTitle": "Clerk & Auth0",
        "summary": "Clerk 또는 Auth0 사용자 웹훅으로, 결제 전에 새 가입자를 데려온 파트너와 연결합니다."
      },
      "sdk-web": {
        "title": "웹 SDK (React, Next.js, Vue)",
        "shortTitle": "웹 (React, Next.js)",
        "summary": "SPA용 타입 지원 어트리뷰션: 파트너 링크·코드 수집, 동의 모드, 결제 링크 자동 연결."
      },
      "sdk-node": {
        "title": "Node.js & TypeScript SDK",
        "shortTitle": "Node.js",
        "summary": "Node.js, Cloudflare Workers, Bun, Deno용 Node.js 클라이언트: 판매·환불 기록, 추천 쿠키 읽기, 웹훅 검증."
      },
      "sdk-python": {
        "title": "Python SDK",
        "shortTitle": "Python",
        "summary": "Django, FastAPI, Flask용 Python 클라이언트: 판매·환불 기록, 추천 쿠키 읽기, 웹훅 검증."
      },
      "sdk-go": {
        "title": "Go SDK",
        "shortTitle": "Go",
        "summary": "net/http, Gin, Chi용 Go 클라이언트: 판매·환불 기록, 추천 쿠키 읽기, 웹훅 검증."
      },
      "sdk-php": {
        "title": "PHP SDK",
        "shortTitle": "PHP",
        "summary": "Laravel, Symfony용 PHP 클라이언트: 판매·환불 기록, 추천 쿠키 읽기, 웹훅 검증."
      },
      "sdk-ruby": {
        "title": "Ruby SDK",
        "shortTitle": "Ruby",
        "summary": "Rails, Sinatra용 Ruby 클라이언트: 판매·환불 기록, 추천 쿠키 읽기, 웹훅 검증."
      },
      "sdk-java": {
        "title": "Java SDK",
        "shortTitle": "Java",
        "summary": "Spring Boot·Quarkus용 Java 17+ 클라이언트: 전환과 환불 전송, 웹훅 검증."
      },
      "sdk-dotnet": {
        "title": ".NET SDK (C#)",
        "shortTitle": ".NET",
        "summary": "ASP.NET Core용 .NET 8+ 클라이언트: 전환 기록과 웹훅 검증."
      },
      "sdk-rust": {
        "title": "Rust SDK",
        "shortTitle": "Rust",
        "summary": "Axum·Actix용 비동기 Rust 클라이언트: 전환 기록과 웹훅 검증."
      },
      "sdk-swift": {
        "title": "Swift SDK (iOS & macOS)",
        "shortTitle": "Swift (iOS)",
        "summary": "iOS 15+·macOS 13+용 OpenFiliateKit: 파트너 코드를 사용하고 StoreKit 2 appAccountToken을 전달합니다. IDFA 불필요."
      },
      "sdk-kotlin": {
        "title": "Kotlin SDK (Android)",
        "shortTitle": "Kotlin (Android)",
        "summary": "Android 클라이언트: 파트너 코드를 사용하고 Play Billing obfuscatedAccountId를 설정해 구매와 갱신을 적립합니다."
      },
      "sdk-react-native": {
        "title": "React Native & Expo SDK",
        "shortTitle": "React Native",
        "summary": "React Native·Expo 앱에서 파트너 코드를 사용하고 혜택을 열며 어트리뷰션을 RevenueCat으로 전달합니다."
      },
      "sdk-flutter": {
        "title": "Flutter SDK",
        "shortTitle": "Flutter",
        "summary": "iOS·Android·웹 Flutter 앱에서 파트너 코드를 사용하고 파트너 혜택을 엽니다."
      },
      "ecommerce-mor": {
        "title": "결제 서비스: 설정 방법 선택",
        "shortTitle": "개요",
        "summary": "결제 서비스별로 볼 가이드: 기본 연동, 코드 없는 웹훅 소스, 앱 스토어, 자체 서버 보고.",
        "sections": {
          "choose": {
            "heading": "결제 서비스 선택",
            "paragraphs": [
              "어떤 설정이든 결과는 같습니다. 파트너 링크와 코드가 적립되고, 갱신은 고객을 데려온 파트너에게 계속 지급되며, 환불과 지불 거절은 커미션을 회수하고, 테스트 모드는 지급하지 않습니다. 결제 방식에 맞는 가이드를 고르세요:"
            ],
            "table": {
              "headers": [
                "사용하는 결제",
                "설정 방법"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "클릭 한 번으로 연결"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "Shopify 앱 설치"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "WordPress 플러그인 설치"
                ],
                [
                  "[Polar](guide:polar)",
                  "클릭 한 번으로 연결"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "웹훅 시크릿 붙여 넣기"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "웹훅 시크릿 붙여 넣기"
                ],
                [
                  "[Creem](guide:creem)",
                  "코드 없이: 웹훅 주소 붙여 넣기"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "코드 없이: 웹훅 주소 붙여 넣기"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "코드 없이: 웹훅 주소 붙여 넣기"
                ],
                [
                  "[Clink, 지역 결제 게이트웨이, 웹훅을 보내는 모든 서비스](guide:any-provider)",
                  "코드 없이: 테스트 전송으로 필드 매핑"
                ],
                [
                  "[Gumroad, PayPal, Chargebee, Braintree, 자체 결제](guide:server-events)",
                  "API 호출 또는 서명된 이벤트"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "스토어 또는 결제 서비스 웹훅"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "세금, 수수료, Merchant of Record",
            "paragraphs": [
              "커미션은 실제로 남는 금액을 기준으로 계산됩니다. 세금은 제외되며, Merchant of Record(Polar, Paddle, Lemon Squeezy, Creem)가 징수·납부하는 세금에는 커미션이 붙지 않습니다. 앱 스토어의 15% 또는 30% 수수료도 차감됩니다. Shopify 주문의 기프트 카드 결제분에는 커미션이 붙지 않습니다.",
              "다른 통화 금액은 판매일 환율로 환산되고 환불에도 같은 환율이 적용되므로, 환불이 결제액보다 많이 회수되는 일은 없습니다."
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "클릭 한 번으로 Stripe 연결: 결제, 구독 갱신, 프로모션 코드가 파트너에게 적립되고 환불·대변 메모·분쟁도 처리됩니다."
      },
      "mobile": {
        "title": "모바일 앱: IDFA 없는 파트너 코드",
        "shortTitle": "모바일 앱",
        "summary": "파트너가 코드와 링크로 iOS·Android 앱을 홍보합니다. IDFA와 ATT 확인 없이, 구매는 App Store·Google Play·RevenueCat·Adapty에서 기록됩니다."
      }
    }
  },
  "zh-CN": {
    "categories": {
      "partners": "管理合作伙伴",
      "sdks": "SDK",
      "commerce": "支付服务商"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "把 Polar 的结账、订阅和折扣码计入伙伴,退款会自动扣回。"
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "通过 Paddle custom data 把 Paddle Billing 交易和续费计入伙伴,调整(退款)会被扣回。"
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "通过结账自定义数据,把 Lemon Squeezy 订单和订阅付款计入伙伴。"
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "将 Chargebee 订阅、续订和发票计入合作伙伴名下；退款和贷项通知单只会收回一次佣金。"
      },
      "woocommerce": {
        "title": "WordPress 和 WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "OpenFiliate WordPress 插件把 WooCommerce 订单和订阅续费计入伙伴,并为网站添加伙伴中心。"
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "无需代码连接 Creem:粘贴一个 Webhook 地址并发送测试,付款、续费和退款即可计入伙伴。"
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "无需代码连接 Dodo Payments:粘贴一个 Webhook 地址并发送测试,付款、退款和争议即可计入伙伴。"
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "无需代码连接 Razorpay:粘贴一个 Webhook 地址并发送测试,付款、订阅扣款、退款和争议即可计入伙伴。"
      },
      "any-provider": {
        "title": "其他任意服务商(无需代码)",
        "shortTitle": "任意服务商(无需代码)",
        "summary": "Clink、区域支付网关或自建计费:只要能发送 Webhook,就能无需代码连接。OpenFiliate 验证其签名,并根据真实推送对应字段。"
      },
      "server-events": {
        "title": "从你的服务器上报销售",
        "shortTitle": "从你的服务器",
        "summary": "适用于你已自行处理 Webhook 的服务商(Gumroad、PayPal、Chargebee、Braintree、自建计费):用 API 或签名事件上报销售、续费和退款。"
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "通过 App Store Server Notifications V2 把 iOS 应用内购买和订阅计入伙伴,自动处理 Apple 抽成和退款。"
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "通过 Google Play 实时开发者通知,把 Android 应用内购买和订阅计入伙伴。"
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "通过 RevenueCat Webhook 和订阅者属性,把 App Store、Google Play 和 Amazon 的购买计入伙伴。"
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "通过 Adapty Webhook 和用户属性,把 Adapty 记录的购买计入伙伴。"
      },
      "clerk-auth0": {
        "title": "Clerk 和 Auth0 注册",
        "shortTitle": "Clerk 和 Auth0",
        "summary": "通过 Clerk 或 Auth0 用户 Webhook,在付款前就把每个新注册关联到带来他的伙伴。"
      },
      "sdk-web": {
        "title": "Web SDK(React、Next.js、Vue)",
        "shortTitle": "Web(React、Next.js)",
        "summary": "面向单页应用的类型化归因:获取伙伴链接和优惠码、同意模式、自动补全结账链接。"
      },
      "sdk-node": {
        "title": "Node.js & TypeScript SDK",
        "shortTitle": "Node.js",
        "summary": "适用于 Node.js, Cloudflare Workers, Bun, Deno 的 Node.js 客户端:记录销售和退款、读取推荐 Cookie、验证 Webhook。"
      },
      "sdk-python": {
        "title": "Python SDK",
        "shortTitle": "Python",
        "summary": "适用于 Django, FastAPI, Flask 的 Python 客户端:记录销售和退款、读取推荐 Cookie、验证 Webhook。"
      },
      "sdk-go": {
        "title": "Go SDK",
        "shortTitle": "Go",
        "summary": "适用于 net/http, Gin, Chi 的 Go 客户端:记录销售和退款、读取推荐 Cookie、验证 Webhook。"
      },
      "sdk-php": {
        "title": "PHP SDK",
        "shortTitle": "PHP",
        "summary": "适用于 Laravel, Symfony 的 PHP 客户端:记录销售和退款、读取推荐 Cookie、验证 Webhook。"
      },
      "sdk-ruby": {
        "title": "Ruby SDK",
        "shortTitle": "Ruby",
        "summary": "适用于 Rails, Sinatra 的 Ruby 客户端:记录销售和退款、读取推荐 Cookie、验证 Webhook。"
      },
      "sdk-java": {
        "title": "Java SDK",
        "shortTitle": "Java",
        "summary": "适用于 Spring Boot 和 Quarkus 的 Java 17+ 客户端:发送转化和退款、验证 Webhook。"
      },
      "sdk-dotnet": {
        "title": ".NET SDK(C#)",
        "shortTitle": ".NET",
        "summary": "适用于 ASP.NET Core 的 .NET 8+ 客户端:记录转化、验证 Webhook。"
      },
      "sdk-rust": {
        "title": "Rust SDK",
        "shortTitle": "Rust",
        "summary": "适用于 Axum 和 Actix 的异步 Rust 客户端:记录转化、验证 Webhook。"
      },
      "sdk-swift": {
        "title": "Swift SDK(iOS 和 macOS)",
        "shortTitle": "Swift(iOS)",
        "summary": "适用于 iOS 15+ 和 macOS 13+ 的 OpenFiliateKit:兑换伙伴优惠码并传入 StoreKit 2 appAccountToken,无需 IDFA。"
      },
      "sdk-kotlin": {
        "title": "Kotlin SDK(Android)",
        "shortTitle": "Kotlin(Android)",
        "summary": "Android 客户端:兑换伙伴优惠码并设置 Play Billing obfuscatedAccountId,让购买和续费计入伙伴。"
      },
      "sdk-react-native": {
        "title": "React Native 和 Expo SDK",
        "shortTitle": "React Native",
        "summary": "在 React Native 和 Expo 应用中兑换伙伴优惠码、解锁优惠,并把归因传给 RevenueCat。"
      },
      "sdk-flutter": {
        "title": "Flutter SDK",
        "shortTitle": "Flutter",
        "summary": "在 iOS、Android 和 Web 的 Flutter 应用中兑换伙伴优惠码,解锁伙伴专属优惠。"
      },
      "ecommerce-mor": {
        "title": "支付服务商:选择你的接入方式",
        "shortTitle": "概览",
        "summary": "按支付服务商选择指南:原生连接、无需代码的 Webhook 来源、应用商店,或从你的服务器上报。",
        "sections": {
          "choose": {
            "heading": "选择你的支付服务商",
            "paragraphs": [
              "无论哪种接入方式,结果都一样:伙伴链接和优惠码会被计入,续费持续计入带来客户的伙伴,退款和拒付会收回佣金,测试模式永远不会付款。按你的收款方式选择指南:"
            ],
            "table": {
              "headers": [
                "你用来收款的是",
                "接入方式"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "一键连接"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "安装 Shopify 应用"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "安装 WordPress 插件"
                ],
                [
                  "[Polar](guide:polar)",
                  "一键连接"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "粘贴 Webhook 密钥"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "粘贴 Webhook 密钥"
                ],
                [
                  "[Creem](guide:creem)",
                  "无需代码:粘贴一个 Webhook 地址"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "无需代码:粘贴一个 Webhook 地址"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "无需代码:粘贴一个 Webhook 地址"
                ],
                [
                  "[Clink、区域支付网关,或任何会发送 Webhook 的服务商](guide:any-provider)",
                  "无需代码:根据测试推送对应字段"
                ],
                [
                  "[Gumroad、PayPal、Chargebee、Braintree、自建计费](guide:server-events)",
                  "API 调用或签名事件"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "应用商店或计费服务的 Webhook"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "税费、手续费与 Merchant of Record",
            "paragraphs": [
              "佣金按你实际留存的金额计算。税费被排除在外;Merchant of Record(Polar、Paddle、Lemon Squeezy、Creem)代收代缴的税费不计佣金。应用商店 15% 或 30% 的抽成也会扣除。Shopify 订单中用礼品卡支付的部分不计佣金。",
              "其他币种的金额按销售当天的汇率换算,退款使用同一汇率,因此退款收回的金额永远不会超过实付金额。"
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "一键连接 Stripe:结账、订阅续费和促销码计入伙伴,退款、贷记单和争议自动处理。"
      },
      "mobile": {
        "title": "移动应用:无需 IDFA 的伙伴优惠码",
        "shortTitle": "移动应用",
        "summary": "伙伴用优惠码和链接推广你的 iOS 和 Android 应用,无需 IDFA 和 ATT 弹窗;购买由 App Store、Google Play、RevenueCat 或 Adapty 记录。"
      }
    }
  },
  "zh-TW": {
    "categories": {
      "partners": "管理合作夥伴",
      "sdks": "SDK",
      "commerce": "付款服務商"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "把 Polar 的結帳、訂閱和折扣碼計入夥伴,退款會自動扣回。"
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "透過 Paddle custom data 把 Paddle Billing 交易和續訂計入夥伴,調整(退款)會被扣回。"
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "透過結帳自訂資料,把 Lemon Squeezy 訂單和訂閱付款計入夥伴。"
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "將 Chargebee 訂閱、續訂和發票計入合作夥伴名下；退款和折讓單只會收回一次佣金。"
      },
      "woocommerce": {
        "title": "WordPress 和 WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "OpenFiliate WordPress 外掛把 WooCommerce 訂單和訂閱續訂計入夥伴,並為網站新增夥伴中心。"
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "不需程式碼連接 Creem:貼上一個 Webhook 網址並傳送測試,付款、續訂和退款即可計入夥伴。"
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "不需程式碼連接 Dodo Payments:貼上一個 Webhook 網址並傳送測試,付款、退款和爭議即可計入夥伴。"
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "不需程式碼連接 Razorpay:貼上一個 Webhook 網址並傳送測試,付款、訂閱扣款、退款和爭議即可計入夥伴。"
      },
      "any-provider": {
        "title": "其他任何服務商(不需程式碼)",
        "shortTitle": "任何服務商(不需程式碼)",
        "summary": "Clink、區域付款閘道或自建計費:只要能傳送 Webhook,就能不需程式碼連接。OpenFiliate 驗證其簽章,並依真實推送對應欄位。"
      },
      "server-events": {
        "title": "從你的伺服器回報銷售",
        "shortTitle": "從你的伺服器",
        "summary": "適用於你已自行處理 Webhook 的服務商(Gumroad、PayPal、Chargebee、Braintree、自建計費):用 API 或簽章事件回報銷售、續訂和退款。"
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "透過 App Store Server Notifications V2 把 iOS App 內購買和訂閱計入夥伴,自動處理 Apple 抽成和退款。"
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "透過 Google Play 即時開發人員通知,把 Android App 內購買和訂閱計入夥伴。"
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "透過 RevenueCat Webhook 和訂閱者屬性,把 App Store、Google Play 和 Amazon 的購買計入夥伴。"
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "透過 Adapty Webhook 和使用者屬性,把 Adapty 記錄的購買計入夥伴。"
      },
      "clerk-auth0": {
        "title": "Clerk 和 Auth0 註冊",
        "shortTitle": "Clerk 和 Auth0",
        "summary": "透過 Clerk 或 Auth0 使用者 Webhook,在付款前就把每個新註冊連結到帶來他的夥伴。"
      },
      "sdk-web": {
        "title": "Web SDK(React、Next.js、Vue)",
        "shortTitle": "Web(React、Next.js)",
        "summary": "適用於單頁應用的型別化歸因:取得夥伴連結和優惠碼、同意模式、自動補上結帳連結。"
      },
      "sdk-node": {
        "title": "Node.js & TypeScript SDK",
        "shortTitle": "Node.js",
        "summary": "適用於 Node.js, Cloudflare Workers, Bun, Deno 的 Node.js 用戶端:記錄銷售和退款、讀取推薦 Cookie、驗證 Webhook。"
      },
      "sdk-python": {
        "title": "Python SDK",
        "shortTitle": "Python",
        "summary": "適用於 Django, FastAPI, Flask 的 Python 用戶端:記錄銷售和退款、讀取推薦 Cookie、驗證 Webhook。"
      },
      "sdk-go": {
        "title": "Go SDK",
        "shortTitle": "Go",
        "summary": "適用於 net/http, Gin, Chi 的 Go 用戶端:記錄銷售和退款、讀取推薦 Cookie、驗證 Webhook。"
      },
      "sdk-php": {
        "title": "PHP SDK",
        "shortTitle": "PHP",
        "summary": "適用於 Laravel, Symfony 的 PHP 用戶端:記錄銷售和退款、讀取推薦 Cookie、驗證 Webhook。"
      },
      "sdk-ruby": {
        "title": "Ruby SDK",
        "shortTitle": "Ruby",
        "summary": "適用於 Rails, Sinatra 的 Ruby 用戶端:記錄銷售和退款、讀取推薦 Cookie、驗證 Webhook。"
      },
      "sdk-java": {
        "title": "Java SDK",
        "shortTitle": "Java",
        "summary": "適用於 Spring Boot 和 Quarkus 的 Java 17+ 用戶端:傳送轉換和退款、驗證 Webhook。"
      },
      "sdk-dotnet": {
        "title": ".NET SDK(C#)",
        "shortTitle": ".NET",
        "summary": "適用於 ASP.NET Core 的 .NET 8+ 用戶端:記錄轉換、驗證 Webhook。"
      },
      "sdk-rust": {
        "title": "Rust SDK",
        "shortTitle": "Rust",
        "summary": "適用於 Axum 和 Actix 的非同步 Rust 用戶端:記錄轉換、驗證 Webhook。"
      },
      "sdk-swift": {
        "title": "Swift SDK(iOS 和 macOS)",
        "shortTitle": "Swift(iOS)",
        "summary": "適用於 iOS 15+ 和 macOS 13+ 的 OpenFiliateKit:兌換夥伴優惠碼並傳入 StoreKit 2 appAccountToken,不需 IDFA。"
      },
      "sdk-kotlin": {
        "title": "Kotlin SDK(Android)",
        "shortTitle": "Kotlin(Android)",
        "summary": "Android 用戶端:兌換夥伴優惠碼並設定 Play Billing obfuscatedAccountId,讓購買和續訂計入夥伴。"
      },
      "sdk-react-native": {
        "title": "React Native 和 Expo SDK",
        "shortTitle": "React Native",
        "summary": "在 React Native 和 Expo App 中兌換夥伴優惠碼、解鎖優惠,並把歸因傳給 RevenueCat。"
      },
      "sdk-flutter": {
        "title": "Flutter SDK",
        "shortTitle": "Flutter",
        "summary": "在 iOS、Android 和 Web 的 Flutter App 中兌換夥伴優惠碼,解鎖夥伴專屬優惠。"
      },
      "ecommerce-mor": {
        "title": "付款服務商:選擇你的接入方式",
        "shortTitle": "概覽",
        "summary": "依付款服務商選擇指南:原生連接、不需程式碼的 Webhook 來源、App 商店,或從你的伺服器回報。",
        "sections": {
          "choose": {
            "heading": "選擇你的付款服務商",
            "paragraphs": [
              "無論哪種接入方式,結果都一樣:夥伴連結和優惠碼會被計入,續訂持續計入帶來客戶的夥伴,退款和拒付會收回佣金,測試模式永遠不會付款。依你的收款方式選擇指南:"
            ],
            "table": {
              "headers": [
                "你用來收款的是",
                "接入方式"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "一鍵連接"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "安裝 Shopify App"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "安裝 WordPress 外掛"
                ],
                [
                  "[Polar](guide:polar)",
                  "一鍵連接"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "貼上 Webhook 密鑰"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "貼上 Webhook 密鑰"
                ],
                [
                  "[Creem](guide:creem)",
                  "不需程式碼:貼上一個 Webhook 網址"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "不需程式碼:貼上一個 Webhook 網址"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "不需程式碼:貼上一個 Webhook 網址"
                ],
                [
                  "[Clink、區域付款閘道,或任何會傳送 Webhook 的服務商](guide:any-provider)",
                  "不需程式碼:依測試推送對應欄位"
                ],
                [
                  "[Gumroad、PayPal、Chargebee、Braintree、自建計費](guide:server-events)",
                  "API 呼叫或簽章事件"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "App 商店或計費服務的 Webhook"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "稅費、手續費與 Merchant of Record",
            "paragraphs": [
              "佣金依你實際留存的金額計算。稅費不計入;Merchant of Record(Polar、Paddle、Lemon Squeezy、Creem)代收代繳的稅費不計佣金。App 商店 15% 或 30% 的抽成也會扣除。Shopify 訂單中以禮品卡支付的部分不計佣金。",
              "其他幣別的金額依銷售當天的匯率換算,退款使用同一匯率,因此退款收回的金額永遠不會超過實付金額。"
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "一鍵連接 Stripe:結帳、訂閱續訂和促銷碼計入夥伴,退款、貸項通知單和爭議自動處理。"
      },
      "mobile": {
        "title": "行動 App:不需 IDFA 的夥伴優惠碼",
        "shortTitle": "行動 App",
        "summary": "夥伴用優惠碼和連結推廣你的 iOS 和 Android App,不需 IDFA 和 ATT 提示;購買由 App Store、Google Play、RevenueCat 或 Adapty 記錄。"
      }
    }
  },
  "ar": {
    "categories": {
      "partners": "إدارة الشركاء",
      "sdks": "حزم SDK",
      "commerce": "مزوّدو الدفع"
    },
    "guides": {
      "polar": {
        "title": "Polar",
        "shortTitle": "Polar",
        "summary": "احتسب للشركاء عمليات الدفع والاشتراكات ورموز الخصم في Polar، مع استرجاع العمولة تلقائيًا عند الاسترداد."
      },
      "paddle": {
        "title": "Paddle",
        "shortTitle": "Paddle",
        "summary": "احتسب للشركاء معاملات Paddle Billing وتجديداتها عبر custom data، مع استرجاع العمولة عند التعديلات."
      },
      "lemonsqueezy": {
        "title": "Lemon Squeezy",
        "shortTitle": "Lemon Squeezy",
        "summary": "احتسب للشركاء طلبات Lemon Squeezy ودفعات الاشتراك عبر البيانات المخصّصة في صفحة الدفع."
      },
      "chargebee": {
        "title": "Chargebee",
        "shortTitle": "Chargebee",
        "summary": "انسب اشتراكات Chargebee وتجديداتها وفواتيرها إلى الشركاء؛ وتستعيد عمليات الاسترداد والإشعارات الدائنة العمولةَ مرة واحدة فقط."
      },
      "woocommerce": {
        "title": "WordPress و WooCommerce",
        "shortTitle": "WooCommerce",
        "summary": "إضافة OpenFiliate لـ WordPress تحتسب للشركاء طلبات WooCommerce وتجديدات الاشتراكات وتضيف بوابة للشركاء إلى موقعك."
      },
      "creem": {
        "title": "Creem",
        "shortTitle": "Creem",
        "summary": "اربط Creem بدون برمجة: الصق عنوان Webhook واحدًا وأرسل اختبارًا، فتُحتسب المدفوعات والتجديدات والاستردادات للشركاء."
      },
      "dodo-payments": {
        "title": "Dodo Payments",
        "shortTitle": "Dodo Payments",
        "summary": "اربط Dodo Payments بدون برمجة: الصق عنوان Webhook واحدًا وأرسل اختبارًا، فتُحتسب المدفوعات والاستردادات والنزاعات للشركاء."
      },
      "razorpay": {
        "title": "Razorpay",
        "shortTitle": "Razorpay",
        "summary": "اربط Razorpay بدون برمجة: الصق عنوان Webhook واحدًا وأرسل اختبارًا، فتُحتسب المدفوعات ورسوم الاشتراك والاستردادات والنزاعات للشركاء."
      },
      "any-provider": {
        "title": "أي مزوّد آخر (بدون برمجة)",
        "shortTitle": "أي مزوّد (بدون برمجة)",
        "summary": "Clink أو بوابات الدفع الإقليمية أو نظام الفوترة الخاص بك: إن كان يرسل Webhook فاربطه بدون برمجة. يتحقق OpenFiliate من توقيعه ويربط حقوله من إرسال حقيقي."
      },
      "server-events": {
        "title": "أبلغ عن المبيعات من خادمك",
        "shortTitle": "من خادمك",
        "summary": "للمزوّدين الذين تعالج رسائل Webhook الخاصة بهم بنفسك (Gumroad وPayPal وChargebee وBraintree والفوترة الخاصة): أبلغ عن المبيعات والتجديدات والاستردادات عبر الواجهة البرمجية أو أحداث موقّعة."
      },
      "app-store": {
        "title": "Apple App Store",
        "shortTitle": "Apple App Store",
        "summary": "احتسب للشركاء مشتريات واشتراكات iOS داخل التطبيق عبر App Store Server Notifications V2، مع معالجة رسوم Apple والاستردادات."
      },
      "google-play": {
        "title": "Google Play",
        "shortTitle": "Google Play",
        "summary": "احتسب للشركاء مشتريات واشتراكات Android داخل التطبيق عبر إشعارات Google Play الفورية للمطوّرين."
      },
      "revenuecat": {
        "title": "RevenueCat",
        "shortTitle": "RevenueCat",
        "summary": "احتسب للشركاء مشتريات App Store وGoogle Play وAmazon عبر رسائل Webhook وسمات المشتركين في RevenueCat."
      },
      "adapty": {
        "title": "Adapty",
        "shortTitle": "Adapty",
        "summary": "احتسب للشركاء المشتريات التي يسجّلها Adapty عبر رسائل Webhook وسمات الملف الشخصي."
      },
      "clerk-auth0": {
        "title": "التسجيل عبر Clerk و Auth0",
        "shortTitle": "Clerk و Auth0",
        "summary": "اربط كل تسجيل جديد بالشريك الذي جلبه قبل الدفع، عبر رسائل Webhook للمستخدمين في Clerk أو Auth0."
      },
      "sdk-web": {
        "title": "حزمة الويب SDK (React وNext.js وVue)",
        "shortTitle": "الويب (React وNext.js)",
        "summary": "إسناد مُنمّط لتطبيقات الصفحة الواحدة: التقاط روابط الشركاء ورموزهم، ووضع الموافقة، واستكمال روابط الدفع."
      },
      "sdk-node": {
        "title": "Node.js & TypeScript SDK",
        "shortTitle": "Node.js",
        "summary": "عميل Node.js لـ Node.js, Cloudflare Workers, Bun, Deno: سجّل المبيعات والاستردادات، واقرأ ملفات تعريف الإحالة، وتحقّق من رسائل Webhook."
      },
      "sdk-python": {
        "title": "Python SDK",
        "shortTitle": "Python",
        "summary": "عميل Python لـ Django, FastAPI, Flask: سجّل المبيعات والاستردادات، واقرأ ملفات تعريف الإحالة، وتحقّق من رسائل Webhook."
      },
      "sdk-go": {
        "title": "Go SDK",
        "shortTitle": "Go",
        "summary": "عميل Go لـ net/http, Gin, Chi: سجّل المبيعات والاستردادات، واقرأ ملفات تعريف الإحالة، وتحقّق من رسائل Webhook."
      },
      "sdk-php": {
        "title": "PHP SDK",
        "shortTitle": "PHP",
        "summary": "عميل PHP لـ Laravel, Symfony: سجّل المبيعات والاستردادات، واقرأ ملفات تعريف الإحالة، وتحقّق من رسائل Webhook."
      },
      "sdk-ruby": {
        "title": "Ruby SDK",
        "shortTitle": "Ruby",
        "summary": "عميل Ruby لـ Rails, Sinatra: سجّل المبيعات والاستردادات، واقرأ ملفات تعريف الإحالة، وتحقّق من رسائل Webhook."
      },
      "sdk-java": {
        "title": "Java SDK",
        "shortTitle": "Java",
        "summary": "عميل Java 17+ لـ Spring Boot وQuarkus: أرسل التحويلات والاستردادات وتحقّق من رسائل Webhook."
      },
      "sdk-dotnet": {
        "title": ".NET SDK (C#)",
        "shortTitle": ".NET",
        "summary": "عميل ‎.NET 8+ لـ ASP.NET Core: سجّل التحويلات وتحقّق من رسائل Webhook."
      },
      "sdk-rust": {
        "title": "Rust SDK",
        "shortTitle": "Rust",
        "summary": "عميل Rust غير متزامن لـ Axum وActix: سجّل التحويلات وتحقّق من رسائل Webhook."
      },
      "sdk-swift": {
        "title": "Swift SDK (iOS و macOS)",
        "shortTitle": "Swift (iOS)",
        "summary": "OpenFiliateKit لـ iOS 15+ وmacOS 13+: استبدل رموز الشركاء ومرّر appAccountToken الخاص بـ StoreKit 2، دون IDFA."
      },
      "sdk-kotlin": {
        "title": "Kotlin SDK (Android)",
        "shortTitle": "Kotlin (Android)",
        "summary": "عميل Android: استبدل رموز الشركاء واضبط obfuscatedAccountId في Play Billing لاحتساب المشتريات والتجديدات."
      },
      "sdk-react-native": {
        "title": "React Native و Expo SDK",
        "shortTitle": "React Native",
        "summary": "استبدل رموز الشركاء في تطبيقات React Native وExpo وافتح العروض ومرّر الإسناد إلى RevenueCat."
      },
      "sdk-flutter": {
        "title": "Flutter SDK",
        "shortTitle": "Flutter",
        "summary": "استبدل رموز الشركاء في تطبيقات Flutter على iOS وAndroid والويب وافتح عرض الشريك."
      },
      "ecommerce-mor": {
        "title": "مزوّدو الدفع: اختر طريقة الإعداد",
        "shortTitle": "نظرة عامة",
        "summary": "أي دليل تتبع حسب مزوّد الدفع: ربط مباشر، أو مصادر Webhook بدون برمجة، أو متاجر التطبيقات، أو الإبلاغ من خادمك.",
        "sections": {
          "choose": {
            "heading": "اختر مزوّد الدفع",
            "paragraphs": [
              "تنتهي كل طرق الإعداد بالنتيجة نفسها: تُحتسب روابط الشركاء ورموزهم، وتستمر التجديدات في الدفع للشريك الذي جلب العميل، وتسترجع الاستردادات ورد المبالغ العمولة، ولا يدفع وضع الاختبار أبدًا. اختر الدليل حسب طريقة استلامك للمدفوعات:"
            ],
            "table": {
              "headers": [
                "تستلم المدفوعات عبر",
                "الإعداد"
              ],
              "rows": [
                [
                  "[Stripe](guide:billing)",
                  "ربط بنقرة واحدة"
                ],
                [
                  "[Shopify](guide:shopify)",
                  "ثبّت تطبيق Shopify"
                ],
                [
                  "[WordPress & WooCommerce](guide:woocommerce)",
                  "ثبّت إضافة WordPress"
                ],
                [
                  "[Polar](guide:polar)",
                  "ربط بنقرة واحدة"
                ],
                [
                  "[Paddle](guide:paddle)",
                  "الصق مفتاح Webhook"
                ],
                [
                  "[Lemon Squeezy](guide:lemonsqueezy)",
                  "الصق مفتاح Webhook"
                ],
                [
                  "[Creem](guide:creem)",
                  "بدون برمجة: الصق عنوان Webhook واحدًا"
                ],
                [
                  "[Dodo Payments](guide:dodo-payments)",
                  "بدون برمجة: الصق عنوان Webhook واحدًا"
                ],
                [
                  "[Razorpay](guide:razorpay)",
                  "بدون برمجة: الصق عنوان Webhook واحدًا"
                ],
                [
                  "[Clink أو بوابة دفع إقليمية أو أي مزوّد يرسل Webhook](guide:any-provider)",
                  "بدون برمجة: اربط الحقول من إرسال تجريبي"
                ],
                [
                  "[Gumroad وPayPal وChargebee وBraintree والفوترة الخاصة](guide:server-events)",
                  "استدعاء API أو حدث موقّع"
                ],
                [
                  "[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)",
                  "رسائل Webhook من المتجر أو خدمة الفوترة"
                ]
              ]
            }
          },
          "mor-tax-and-fees": {
            "heading": "الضرائب والرسوم وتاجر السجل",
            "paragraphs": [
              "تُحسب العمولات على ما تحتفظ به فعلًا. تُستبعد الضرائب؛ ويجمع تجّار السجل (Polar وPaddle وLemon Squeezy وCreem) الضرائب ويوردونها، ولا تُحتسب عليها عمولة أبدًا. وتُخصم كذلك نسبة متاجر التطبيقات البالغة 15% أو 30%. ولا تُحتسب عمولة على الدفع ببطاقات الهدايا في طلبات Shopify.",
              "تُحوَّل المبالغ بالعملات الأخرى بسعر يوم البيع، وتستخدم الاستردادات السعر نفسه، فلا يسترجع الاسترداد أكثر مما دُفع."
            ]
          }
        }
      },
      "billing": {
        "title": "Stripe",
        "shortTitle": "Stripe",
        "summary": "اربط Stripe بنقرة واحدة: تُحتسب عمليات الدفع وتجديدات الاشتراكات والرموز الترويجية للشركاء، وتُعالَج الاستردادات وإشعارات الدائن والنزاعات تلقائيًا."
      },
      "mobile": {
        "title": "تطبيقات الجوال: رموز الشركاء دون IDFA",
        "shortTitle": "تطبيقات الجوال",
        "summary": "يروّج الشركاء لتطبيقك على iOS وAndroid برموز وروابط، دون IDFA ولا نافذة ATT؛ وتُسجَّل المشتريات من App Store أو Google Play أو RevenueCat أو Adapty."
      }
    }
  }
};
