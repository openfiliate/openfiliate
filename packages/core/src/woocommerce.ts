/** Site keys are ten lowercase hex characters, so `<key>_<number>` splits in only one way. */
export const WOOCOMMERCE_SITE_KEY = /^[a-f0-9]{10}$/;

/**
 * The key the OpenFiliate WordPress plugin (1.8.5+) saves on each order to say which site it belongs to.
 * WooCommerce numbers orders and customers from 1 on every site, so two sites on one program would share
 * ids without it. Null for orders without the plugin or reported before 1.8.5: those keep their plain ids.
 */
export function readWooCommerceSiteKey(payload: Record<string, unknown>): string | null {
  const meta = Array.isArray(payload.meta_data) ? (payload.meta_data as Array<{ key?: unknown; value?: unknown } | null>) : [];
  const value = meta.find((m) => m?.key === "_openfiliate_site_key")?.value;
  return typeof value === "string" && WOOCOMMERCE_SITE_KEY.test(value) ? value : null;
}
