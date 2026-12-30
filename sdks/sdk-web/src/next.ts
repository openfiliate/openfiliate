"use client";

import type { OpenFiliateWebClient, OpenFiliateWebConfig } from "./index.js";
import {
  OpenFiliateProvider,
  captureBrowserAttribution,
  createOpenFiliateClient,
  initOpenFiliateWeb,
  useOpenFiliate,
  type CouponValidationResponse,
  type OpenFiliateProviderProps,
} from "./react.js";

export {
  OpenFiliateProvider,
  captureBrowserAttribution,
  createOpenFiliateClient,
  initOpenFiliateWeb,
  useOpenFiliate,
  type CouponValidationResponse,
  type OpenFiliateProviderProps,
  type OpenFiliateWebClient,
  type OpenFiliateWebConfig,
};

export interface OpenFiliateAnalyticsProps extends OpenFiliateWebConfig {
  autoTrack?: boolean;
  scriptSrc?: string;
  welcomeBanner?: boolean;
  stripeAuto?: boolean;
}

let historyHookBound = false;

function bindNextSoftNavigationWatcher(client: OpenFiliateWebClient): void {
  if (historyHookBound || typeof window === "undefined") return;
  historyHookBound = true;
  const onNav = () => captureBrowserAttribution(client);
  window.addEventListener("popstate", onNav);
}

/**
 * Drop-in Next.js App Router & Pages Router analytics component (`<OpenFiliateAnalytics publishableKey="..." />`).
 */
export function OpenFiliateAnalytics(props: OpenFiliateAnalyticsProps): null {
  const { autoTrack, scriptSrc, welcomeBanner, stripeAuto, ...config } = props;
  const client = initOpenFiliateWeb(config, { autoTrack });
  if (autoTrack !== false && typeof window !== "undefined") {
    bindNextSoftNavigationWatcher(client);
  }
  if (scriptSrc && typeof document !== "undefined" && !document.querySelector("script[data-of-next-analytics]")) {
    const script = document.createElement("script");
    script.async = true;
    script.src = scriptSrc;
    script.setAttribute("data-of-next-analytics", "1");
    script.setAttribute("data-key", config.publishableKey);
    if (config.endpoint) script.setAttribute("data-endpoint", config.endpoint);
    if (config.cookieDomain) script.setAttribute("data-cookie-domain", config.cookieDomain);
    if (welcomeBanner) script.setAttribute("data-welcome-banner", "true");
    if (stripeAuto === false) script.setAttribute("data-stripe-auto", "false");
    document.head?.appendChild(script);
  }
  return null;
}

export function captureNextSearchParams(
  searchParams: { toString(): string } | string | null | undefined,
  configOrClient?: OpenFiliateWebConfig | OpenFiliateWebClient,
): void {
  if (!searchParams) return;
  const client =
    configOrClient && "getClickId" in configOrClient
      ? configOrClient
      : configOrClient
        ? initOpenFiliateWeb(configOrClient, { autoTrack: false })
        : useOpenFiliate();
  const qs = typeof searchParams === "string" ? searchParams : searchParams.toString();
  if (qs) captureBrowserAttribution(client, qs);
}
