"use client";

import {
  createOpenFiliateClient,
  type CouponValidationResponse,
  type OpenFiliateWebClient,
  type OpenFiliateWebConfig,
} from "./index.js";

export { createOpenFiliateClient, type CouponValidationResponse, type OpenFiliateWebClient, type OpenFiliateWebConfig };

let activeClient: OpenFiliateWebClient | null = null;
let activeClientKey = "";
let lastCapturedSearch = "";

const REFERRAL_QUERY_PARAMS = ["via", "ref", "aff", "tap_s", "fpr", "dub_id", "am_id"] as const;
const COUPON_QUERY_PARAMS = ["promo", "coupon", "discount"] as const;

export function captureBrowserAttribution(client: OpenFiliateWebClient, rawSearch?: string): void {
  const search = rawSearch ?? (typeof location !== "undefined" ? location.search : "");
  if (!search || search === lastCapturedSearch) return;
  lastCapturedSearch = search;

  const sp = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const winDays = Number(sp.get("of_w")) || 30;
  const rawCid = (sp.get("of_cid") ?? sp.get("_of_clk") ?? "").replace(/^of_(?=clk_)/, "");
  if (/^[a-zA-Z0-9_-]{4,64}$/.test(rawCid)) {
    client.setClickId(rawCid, winDays);
  } else {
    for (const key of REFERRAL_QUERY_PARAMS) {
      const handle = sp.get(key);
      if (handle) {
        void client
          .trackClick({
            handle,
            isLegacyTap: key === "tap_s",
            sub1: sp.get("sub1") ?? sp.get("tm_subid1") ?? undefined,
            sub2: sp.get("sub2") ?? sp.get("tm_subid2") ?? undefined,
            sub3: sp.get("sub3") ?? undefined,
            sub4: sp.get("sub4") ?? undefined,
            sub5: sp.get("sub5") ?? undefined,
          })
          .catch(() => {});
        break;
      }
    }
  }

  for (const key of COUPON_QUERY_PARAMS) {
    const promo = sp.get(key);
    if (promo) {
      void client.applyCoupon(promo).catch(() => {});
      break;
    }
  }
}

export function initOpenFiliateWeb(
  config: OpenFiliateWebConfig,
  options?: { autoTrack?: boolean },
): OpenFiliateWebClient {
  const nextKey = `${config.publishableKey}::${config.endpoint ?? ""}::${config.cookieDomain ?? ""}::${config.attributionModel ?? ""}::${config.consentMode ?? ""}`;
  if (!activeClient || activeClientKey !== nextKey) {
    activeClient = createOpenFiliateClient(config);
    activeClientKey = nextKey;
  }
  if (options?.autoTrack !== false && typeof window !== "undefined") {
    captureBrowserAttribution(activeClient);
  }
  return activeClient;
}

export interface OpenFiliateProviderProps extends OpenFiliateWebConfig {
  autoTrack?: boolean;
  children?: unknown;
}

/**
 * Zero-dependency React 18/19 Provider component for OpenFiliate web attribution.
 */
export function OpenFiliateProvider(props: OpenFiliateProviderProps): any {
  const { children, autoTrack, ...config } = props;
  initOpenFiliateWeb(config, { autoTrack });
  return children ?? null;
}

export function useOpenFiliate(config?: OpenFiliateWebConfig): OpenFiliateWebClient {
  if (config) {
    return initOpenFiliateWeb(config);
  }
  if (!activeClient) {
    throw new Error("OpenFiliateWebClient is not initialized. Wrap your app in <OpenFiliateProvider> or pass config to useOpenFiliate(config).");
  }
  return activeClient;
}
