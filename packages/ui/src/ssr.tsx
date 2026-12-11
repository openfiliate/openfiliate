import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getLocaleDirection, normalizeLocale } from "@openfiliate/core/i18n";
import { generateBrandThemeTokens } from "@openfiliate/core/oklch";
import { FallbackRouterShell } from "./fallback-router.js";
import { MerchantConsoleView } from "./merchant-console.js";
import { CreatorPortalView } from "./creator-portal.js";
import type { PortalRenderOptions } from "./index.js";

export type { PortalRenderOptions } from "./index.js";

export function renderMerchantConsoleHtml(opts: PortalRenderOptions): string {
  const theme = generateBrandThemeTokens(opts.primaryColorHex ?? "#5b6f00");
  const brand = opts.brandName ?? "OpenFiliate";
  const loc = normalizeLocale(opts.locale);
  const dir = getLocaleDirection(loc);
  const css = `
    :root {
      --brand: ${theme.primaryHex};
      --on-brand: ${theme.onPrimaryHex};
      --bg: #fcfcf8;
      --surface: #f7f7f2;
      --surface-2: #ffffff;
      --border: rgba(41, 41, 41, 0.12);
      --text: #292929;
      --muted: #686862;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--text); font-size: 14px; line-height: 1.5; }
    .layout { display: grid; grid-template-columns: 240px 1fr; min-height: 100vh; }
    aside { border-inline-end: 1px solid var(--border); background: var(--surface); padding: 18px 14px; display: flex; flex-direction: column; gap: 6px; }
    .brand { font-weight: 700; font-size: 16px; padding: 6px 10px 14px; display: flex; align-items: center; justify-content: space-between; }
    .pill { font-size: 11px; padding: 2px 9px; border-radius: 999px; font-weight: 600; background: #eef3d2; color: var(--brand); border: 1px solid #d1e043; }
    .nav-link { display: block; width: 100%; text-align: start; text-decoration: none; color: var(--muted); padding: 9px 12px; border-radius: 10px; font-size: 13.5px; font-weight: 500; }
    .nav-link:hover, .nav-link.active { background: var(--surface-2); color: var(--text); font-weight: 600; }
    main { padding: 28px 36px; max-width: 1200px; width: 100%; }
    .topbar { display: flex; justify-content: space-between; align-items: center; padding-bottom: 16px; border-bottom: 1px solid var(--border); margin-bottom: 22px; gap: 12px; flex-wrap: wrap; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 20px; margin-bottom: 16px; }
    .grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; margin-bottom: 18px; }
    .btn { display: inline-block; text-decoration: none; padding: 8px 16px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font-weight: 600; font-size: 13px; }
    .btn-primary { background: var(--brand); color: var(--on-brand); border-color: var(--brand); }
    @media (max-width: 768px) {
      .layout { grid-template-columns: minmax(0, 1fr); }
      aside { border-inline-end: none; border-bottom: 1px solid var(--border); flex-direction: row; flex-wrap: wrap; }
      .nav-link { width: auto; }
      main { padding: 18px 16px; }
    }
  `;

  const markup = renderToStaticMarkup(
    <html lang={loc} dir={dir}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <title>{`${brand} — Workspace`}</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <div id="root">
          <FallbackRouterShell initialPath="/app" locale={loc}>
            <MerchantConsoleView opts={opts} />
          </FallbackRouterShell>
        </div>
      </body>
    </html>,
  );

  return `<!doctype html>${markup}`;
}

export function renderCreatorPortalHtml(opts: PortalRenderOptions): string {
  const theme = generateBrandThemeTokens(opts.primaryColorHex ?? "#5b6f00");
  const brand = opts.brandName ?? "Partner";
  const loc = normalizeLocale(opts.locale);
  const dir = getLocaleDirection(loc);
  const css = `
    :root {
      --brand: ${theme.primaryHex};
      --on-brand: ${theme.onPrimaryHex};
      --bg: #fcfcf8;
      --surface: #f7f7f2;
      --border: rgba(41, 41, 41, 0.12);
      --text: #292929;
      --muted: #686862;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--text); padding-bottom: 84px; font-size: 14.5px; line-height: 1.5; }
    .shell { max-width: 600px; margin: 0 auto; padding: 22px 16px; }
    .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 18px; margin-bottom: 14px; }
    .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); font-weight: 700; }
    .btn { display: inline-block; width: 100%; text-align: center; text-decoration: none; padding: 11px 16px; border-radius: 999px; border: none; background: var(--brand); color: var(--on-brand); font-weight: 600; font-size: 14px; cursor: pointer; }
    .btn-sec { background: #ffffff; color: var(--text); border: 1px solid var(--border); }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .sub { font-size: 13px; color: var(--muted); margin-top: 3px; }
    @media (max-width: 480px) {
      .grid-2 { grid-template-columns: 1fr; }
    }
  `;

  const markup = renderToStaticMarkup(
    <html lang={loc} dir={dir}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <title>{`${brand} Portal`}</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <div id="root">
          <FallbackRouterShell initialPath="/portal" locale={loc}>
            <CreatorPortalView opts={opts} />
          </FallbackRouterShell>
        </div>
      </body>
    </html>,
  );

  return `<!doctype html>${markup}`;
}
