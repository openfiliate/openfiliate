/**
 * Customer ids OpenFiliate's store and form connections make themselves: `wc_cus_5`, `wc_guest_…`, `wc_ord_…`,
 * `wc_5` and `wc_<site key>_5` (WooCommerce), `wp_usr_`, `edd_guest_`, `mepr_cus_` (WordPress), `shp_cus_`, `shp_ord_`,
 * `shp_chk_` (Shopify), `wf_cus_`, `wf_lead_`, `wf_ord_cus_` (Webflow), `gh_acct_`, `gh_sponsor_` (GitHub), `hs_contact_`,
 * `hs_deal_cus_` (HubSpot), `polar_cus_` (Polar) and `crm_lead_` (Zapier and other CRM actions).
 *
 * They count up, are public, or come from an email, so anyone can guess the next ones. A browser that could register
 * them would tie shoppers who never clicked a link to a partner, who is then paid for their orders. The
 * connections send these ids from a server (webhook, OAuth token, secret key); no browser code of ours does.
 */
const CONNECTOR_CUSTOMER_ID =
  /^(?:wc_(?:cus|guest|ord)_|wc_(?:[a-f0-9]{10}_)?\d+$|wp_usr_|edd_guest_|mepr_cus_|shp_(?:cus|ord|chk)_|wf_(?:cus|lead|ord_cus)_|gh_(?:acct|sponsor)_|hs_(?:contact|deal_cus)_|polar_cus_|crm_lead_)/i;

/** Whether a customer id belongs to a store or form connection, so a public key may not register it. */
export function isConnectorCustomerId(externalId: string): boolean {
  return CONNECTOR_CUSTOMER_ID.test(externalId.trim());
}

/** The answer to a public-key call that sends one of these ids. */
export const CONNECTOR_CUSTOMER_ID_ERROR = {
  code: "reserved_customer_id",
  message: "This customer id belongs to a store connection (WooCommerce, Shopify, Webflow…). Send your own user id, or use a secret key from your server.",
} as const;
