import {
  generateBrandThemeTokens,
  getLocaleDirection,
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
.btn{display:block;width:100%;padding:14px 20px;border-radius:999px;border:none;font-weight:600;font-size:15px;cursor:pointer;background:${primary};color:${onPrimary};text-decoration:none;box-sizing:border-box}`;

/** Where the page's button goes on this visitor's device; "#" when no usable address is known. */
export function storeUrlFor(
  userAgent: string,
  urls: { ios: string | null | undefined; android: string | null | undefined; fallback: string | null | undefined },
): string {
  const raw = (/Android/i.test(userAgent) && !/iPhone|iPad|iOS/i.test(userAgent) ? urls.android : urls.ios) || urls.fallback;
  try {
    const parsed = new URL(String(raw ?? ""));
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
  } catch {
    // Not an address: the page still shows the code.
  }
  return "#";
}

/** "MAYA20: copy it and open the store": app stores ignore link parameters, so the visitor carries the code. */
export function renderCodePage(
  c: Context,
  input: {
    programName: string;
    partnerName: string;
    code: string | null;
    offer: string | null;
    storeUrl: string;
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
<a class="btn" id="cta" href="${escAttr(input.storeUrl)}" data-code="${code}">${escAttr(tr("bridge.copyAndContinue"))}</a>
<script nonce="${nonce}">(function(){var copiedLabel=${jsonForInlineScript(tr("bridge.copied"))};var openingLabel=${jsonForInlineScript(tr("bridge.copiedOpeningStore"))};var copy=function(c){if(!c)return;if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(c).catch(function(){});}else{var t=document.createElement("textarea");t.value=c.toString();document.body.appendChild(t);t.select();try{document.execCommand("copy");}catch(e){}t.remove();}};var codeEl=document.getElementById("code");if(codeEl)codeEl.addEventListener("click",function(){copy(codeEl.getAttribute("data-code"));codeEl.textContent=copiedLabel;setTimeout(function(){codeEl.textContent=codeEl.getAttribute("data-code");},1500);});var cta=document.getElementById("cta");if(cta)cta.addEventListener("click",function(){var c=cta.getAttribute("data-code");if(c){copy(c);cta.textContent=openingLabel;}});})();</script>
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
