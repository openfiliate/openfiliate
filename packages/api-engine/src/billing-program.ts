import { normalizeCouponCode, normalizeEmail, sha256Hex } from "@openfiliate/core";
import type { NormalizedBillingEvent } from "@openfiliate/integrations";

/**
 * The program a payment event belongs to when one payment account serves several programs (two brands paid
 * through one Stripe account). Each test narrows the candidates, strongest first:
 *
 * 1. the order itself: a refund, dispute or repeated event follows the sale it is about;
 *    then the program the app named (`openfiliate_pid`, which redeeming a code returns);
 * 2. the click, then the code the buyer came with;
 * 3. the customer, by payment id or the brand's own id, then by email.
 *
 * Returns one program, or several when nothing tells them apart. A sale no program knows has no partner in any
 * of them, so it may be recorded in the first; everything else (a refund that arrives before its sale, a
 * cancellation) has to reach each of them, where it does nothing unless that program knows the sale or customer.
 */
export async function programsForBillingEvent(
  db: Pick<D1Database, "prepare">,
  orgId: string,
  candidates: readonly string[],
  event: NormalizedBillingEvent,
): Promise<string[]> {
  let left = [...new Set(candidates.filter(Boolean))];
  if (left.length <= 1 || event.kind === "noop") return left;
  const e = event as unknown as Record<string, unknown>;
  const text = (key: string) => (typeof e[key] === "string" ? (e[key] as string).trim() : "");
  const list = (single: string, many: string) =>
    [...new Set([e[single], ...(Array.isArray(e[many]) ? (e[many] as unknown[]) : [])].filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()))];
  const env = event.envMode;

  /** Keeps the candidates the query finds; no match leaves them as they are. True once one is left. */
  const narrow = async (sql: string, ...binds: unknown[]): Promise<boolean> => {
    const found = new Set((await db.prepare(sql).bind(...binds).all<{ program_id: string }>()).results.map((r) => r.program_id));
    const kept = left.filter((id) => found.has(id));
    if (kept.length > 0) left = kept;
    return left.length === 1;
  };

  const orders = [...new Set([...list("externalOrderId", "additionalOrderIds"), text("alternateOrderId")].filter(Boolean))];
  if (orders.length > 0) {
    const ids = JSON.stringify(orders);
    if (
      await narrow(
        `SELECT DISTINCT program_id FROM conversions WHERE external_order_id IN (SELECT value FROM json_each(?)) AND org_id = ? AND env_mode = ?
         UNION SELECT DISTINCT program_id FROM conversions WHERE alternate_order_id IN (SELECT value FROM json_each(?)) AND org_id = ? AND env_mode = ?`,
        ids, orgId, env, ids, orgId, env,
      )
    ) return left;
  }

  const named = text("openfiliateProgramId");
  if (named && left.includes(named)) return [named];

  const clicks = [text("clickId"), text("firstClickId")].filter(Boolean);
  if (clicks.length > 0 && (await narrow("SELECT DISTINCT program_id FROM attributed_clicks WHERE id IN (SELECT value FROM json_each(?)) AND +org_id = ?", JSON.stringify(clicks), orgId))) return left;

  const codes = [...list("couponCode", "candidateCouponCodes"), text("storeOfferCode")].map(normalizeCouponCode).filter(Boolean);
  if (codes.length > 0 && (await narrow("SELECT DISTINCT program_id FROM coupons WHERE code IN (SELECT value FROM json_each(?)) AND org_id = ? AND env_mode = ?", JSON.stringify(codes), orgId, env))) return left;
  const promos = list("stripePromotionCodeId", "candidateStripePromotionCodeIds");
  if (
    promos.length > 0 &&
    (await narrow("SELECT DISTINCT program_id FROM coupons WHERE stripe_promotion_code_id IN (SELECT value FROM json_each(?)) AND stripe_promotion_code_id IS NOT NULL AND org_id = ? AND +env_mode = ?", JSON.stringify(promos), orgId, env))
  ) return left;

  const stripeCustomer = text("stripeCustomerId");
  if (stripeCustomer && (await narrow("SELECT DISTINCT program_id FROM customers WHERE stripe_customer_id = ? AND org_id = ? AND env_mode = ?", stripeCustomer, orgId, env))) return left;
  const customers = [...new Set([...list("customerExternalId", "fromCustomerExternalIds"), ...list("customerExternalId", "toCustomerExternalIds"), ...list("customerExternalId", "knownCustomerIds")])];
  if (customers.length > 0) {
    const ids = JSON.stringify(customers);
    if (
      await narrow(
        `SELECT DISTINCT program_id FROM customers WHERE external_id IN (SELECT value FROM json_each(?)) AND org_id = ? AND env_mode = ?
         UNION SELECT DISTINCT program_id FROM customer_aliases
           WHERE org_id = ? AND program_id IN (SELECT value FROM json_each(?)) AND env_mode = ? AND external_id IN (SELECT value FROM json_each(?))`,
        ids, orgId, env, orgId, JSON.stringify(left), env, ids,
      )
    ) return left;
  }
  const email = text("buyerEmail");
  if (email) await narrow("SELECT DISTINCT program_id FROM customers WHERE normalized_email_hash = ? AND org_id = ? AND env_mode = ?", await sha256Hex(normalizeEmail(email)), orgId, env);
  return left;
}
