import {
  type AppStore,
  appStoreOf,
  generateBrandThemeTokens,
  getLocaleDirection,
  isSafePublicHttpUrl,
  jsonForInlineScript,
  parseCustomI18nOverridesJson,
  resolveRequestLocale,
  tForLocale,
} from "@openfiliate/core";
import type { Context } from "hono";

const escAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const STYLE = (primary: string, onPrimary: string, dir: string) =>
  `body{font-family:"Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,sans-serif;background:#fcfcf8;color:#292929;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:20px;direction:${dir}}
.card{max-width:410px;width:100%;background:#f7f7f2;border:1px solid #e5e5de;border-radius:24px;padding:30px;text-align:center;box-shadow:0 12px 32px -8px rgba(41,41,41,0.08)}
.code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;letter-spacing:3px;font-weight:700;background:#ffffff;border:1.5px dashed ${primary};color:#292929;padding:14px;border-radius:14px;margin:18px 0;cursor:pointer;direction:ltr}
.btn{display:block;width:100%;padding:14px 20px;border-radius:999px;border:none;font-weight:600;font-size:15px;cursor:pointer;background:${primary};color:${onPrimary};text-decoration:none;box-sizing:border-box}
.btn+.btn{margin-top:10px}`;

/** Product names, the same in every language. */
const STORE_NAMES: Record<AppStore, string> = { ios: "App Store", android: "Google Play" };

export interface StoreLink {
  /** Null when the address isn't an app store's. */
  store: AppStore | null;
  url: string;
}

/**
 * Where the page's buttons go: the visitor's own store on a phone, both stores on a computer (where neither can
 * install the app, but the visitor knows which phone they have). Empty when no usable address is known.
 *
 * Google Play hands `referrer` to the app after the install, so the partner and code get there without the visitor
 * typing anything (`handlePlayInstallReferrer` in the SDKs). The App Store has nothing like it.
 */
export function storeLinksFor(
  userAgent: string,
  urls: { ios: string | null | undefined; android: string | null | undefined; fallback: string | null | undefined },
  referrer: Record<string, string | null | undefined>,
): StoreLink[] {
  const link = (raw: string | null | undefined): StoreLink | null => {
    const safe = raw ? isSafePublicHttpUrl(raw, { allowLocalhost: true }) : null;
    return safe?.ok ? { store: appStoreOf(raw), url: withPlayReferrer(safe.url, referrer) } : null;
  };
  const ios = link(urls.ios);
  const android = link(urls.android);
  const fallback = link(urls.fallback);
  const isApplePhone = /iPhone|iPad|iPod|iOS/i.test(userAgent);
  const isAndroid = !isApplePhone && /Android/i.test(userAgent);
  const wanted = isAndroid ? [android ?? fallback] : isApplePhone ? [ios ?? fallback] : ios || android ? [ios, android] : [fallback];
  return wanted.filter((l): l is StoreLink => l !== null);
}

function withPlayReferrer(url: URL, values: Record<string, string | null | undefined>): string {
  if (appStoreOf(url.toString()) !== "android") return url.toString();
  // The brand's own campaign tags in the address stay.
  const referrer = new URLSearchParams(url.searchParams.get("referrer") ?? "");
  for (const [key, value] of Object.entries(values)) if (value) referrer.set(key, value);
  if (referrer.size > 0) url.searchParams.set("referrer", referrer.toString());
  return url.toString();
}

/** The partner's own labels on a link (`sub1`–`sub5`). */
export function subIdsOf(url: URL): Record<string, string> {
  const labels: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    if (/^sub[1-5]$/.test(key)) labels[key] = value.slice(0, 200);
  });
  return labels;
}

/** "MAYA20: copy it and open the store": app stores ignore link parameters, so the visitor carries the code. */
export function renderCodePage(
  c: Context,
  input: {
    programName: string;
    partnerName: string;
    code: string | null;
    offer: string | null;
    stores: StoreLink[];
    brandingJson: string | null;
    guard: { default_locale?: string | null; i18n_overrides_json?: string | null } | null;
  },
): Response {
  const { locale } = resolveRequestLocale(c.req.raw, input.guard?.default_locale);
  const dir = getLocaleDirection(locale);
  const overrides = parseCustomI18nOverridesJson(input.guard?.i18n_overrides_json);
  const tr = (key: string, vars?: Record<string, string>) => tForLocale(locale, key, vars, overrides);
  let primaryColor: string | undefined;
  try {
    primaryColor = (JSON.parse(input.brandingJson || "{}") as { primaryColor?: string } | null)?.primaryColor;
  } catch {
    // The default colour is used.
  }
  const theme = generateBrandThemeTokens(primaryColor ?? "#5b6f00");
  const code = input.code ? escAttr(input.code) : "";
  const buttons = input.stores
    .map(({ store, url }) => {
      const label = input.stores.length > 1 && store ? STORE_NAMES[store] : tr("bridge.copyAndContinue");
      return `<a class="btn" href="${escAttr(url)}" data-code="${code}">${escAttr(label)}</a>`;
    })
    .join("\n");
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const html = `<!doctype html>
<html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${escAttr(tr("bridge.pageTitle", { program: input.programName, name: input.partnerName }))}</title>
<style>${STYLE(theme.primaryHex, theme.onPrimaryHex, dir)}</style>
</head><body><div class="card">
<div style="font-size:11.5px;color:#686862;text-transform:uppercase;letter-spacing:0.08em;font-weight:600">${escAttr(input.programName)}</div>
<h1 style="font-size:24px;margin:10px 0 6px;font-weight:600">${escAttr(tr("bridge.invitedYou", { name: input.partnerName }))}</h1>
<p style="color:#686862;font-size:14.5px;margin:0">${escAttr(input.offer ?? tr("bridge.defaultOffer"))}</p>
${code ? `<div class="code" id="code" data-code="${code}">${code}</div>` : ""}
${buttons}
<script nonce="${nonce}">(function(){var copiedLabel=${jsonForInlineScript(tr("bridge.copied"))};var openingLabel=${jsonForInlineScript(tr("bridge.copiedOpeningStore"))};var copy=function(c){if(!c)return;if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(c).catch(function(){});}else{var t=document.createElement("textarea");t.value=c.toString();document.body.appendChild(t);t.select();try{document.execCommand("copy");}catch(e){}t.remove();}};var codeEl=document.getElementById("code");if(codeEl)codeEl.addEventListener("click",function(){copy(codeEl.getAttribute("data-code"));codeEl.textContent=copiedLabel;setTimeout(function(){codeEl.textContent=codeEl.getAttribute("data-code");},1500);});document.querySelectorAll(".btn").forEach(function(cta){cta.addEventListener("click",function(){var c=cta.getAttribute("data-code");if(c){copy(c);cta.textContent=openingLabel;}});});})();</script>
</div></body></html>`;
  c.header("X-Robots-Tag", "noindex, nofollow");
  // This page shows texts the brand wrote, on a host that may also hold sign-in sessions: only our
  // own script runs, and the page can't call any API.
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  return c.html(html, 200);
}

/** A link or code nobody owns (any more): a sentence for people, the usual error for programs. */
export function linkNotFound(c: Context, error: { code: string; message: string }): Response {
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  if (!/\btext\/html\b/i.test(c.req.header("Accept") ?? "")) return c.json({ error }, 404);
  const { locale } = resolveRequestLocale(c.req.raw);
  const dir = getLocaleDirection(locale);
  const title = escAttr(tForLocale(locale, "bridge.linkNotFoundTitle"));
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return c.html(
    `<!doctype html>
<html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${title}</title>
<style>${STYLE("#5b6f00", "#ffffff", dir)}</style>
</head><body><div class="card">
<h1 style="font-size:22px;margin:0 0 8px;font-weight:600">${title}</h1>
<p style="color:#686862;font-size:14.5px;margin:0">${escAttr(tForLocale(locale, "bridge.linkNotFoundBody"))}</p>
</div></body></html>`,
    404,
  );
}
