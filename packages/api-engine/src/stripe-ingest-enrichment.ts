import { parseStripeWebhook, type NormalizedBillingEvent } from "@openfiliate/integrations";

/**
 * Fills in what a Stripe webhook payload leaves out, using a Stripe API key for the account that sent it
 * (a restricted key on a self-hosted connector, or a Stripe App install's access token on Cloud).
 * Every lookup is best effort: on any failure the event is returned as parsed.
 *
 * 1. Subscriptions created without Checkout send `invoice.paid` whose `discounts` are bare `di_…` ids,
 *    so the creator's promotion code is not in the payload: expand them (and the code behind each) once.
 * 2. Stripe API 2025-03-31.basil removed `invoice.charge` / `invoice.payment_intent` and the reverse
 *    `charge.invoice` pointer, and invoice payloads do not include the `payments` list. A sale recorded
 *    from `invoice.paid` therefore shares no id with the `charge.refunded` or dispute that later reverses
 *    it. On a paid invoice, record its payment intents and charges as order aliases; on a refund or
 *    dispute that names only a charge / payment intent, find the invoice that payment paid.
 */
export async function enrichStripeEventForIngest(
  json: Record<string, unknown>,
  normalized: NormalizedBillingEvent,
  opts: { apiKey?: string | null; fetchImpl?: typeof fetch; apiBase?: string },
): Promise<NormalizedBillingEvent> {
  const apiKey = (opts.apiKey ?? "").trim();
  if (!apiKey) return normalized;
  const doFetch = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  const get = async (path: string, version?: string): Promise<Record<string, unknown> | null> => {
    try {
      const res = await doFetch(`${base}${path}`, {
        headers: { Authorization: `Bearer ${apiKey}`, ...(version ? { "Stripe-Version": version } : {}) },
        redirect: "manual",
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const idOf = (v: unknown): string | null => {
    if (typeof v === "string" && v) return v;
    if (v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string") return (v as { id: string }).id;
    return null;
  };

  let out = normalized;
  const dataObj = (((json.data as Record<string, unknown> | undefined)?.object ?? {}) as Record<string, unknown>);

  // 1. Bare discount ids on an invoice.
  const bareDiscountIds = Array.isArray(dataObj.discounts)
    ? (dataObj.discounts as unknown[]).filter((d): d is string => typeof d === "string" && d.startsWith("di_"))
    : [];
  if (
    bareDiscountIds.length > 0 &&
    typeof dataObj.id === "string" &&
    dataObj.id.startsWith("in_") &&
    (out.kind === "payment_succeeded" || out.kind === "trial_started") &&
    !out.clickId &&
    !out.stripePromotionCodeId &&
    !(out.candidateCouponCodes ?? []).length
  ) {
    const expanded = await get(`/v1/invoices/${encodeURIComponent(dataObj.id)}?expand[]=discounts&expand[]=discounts.promotion_code`, "2024-06-20");
    if (expanded && Array.isArray(expanded.discounts) && expanded.discounts.some((d) => d && typeof d === "object")) {
      out = parseStripeWebhook({
        ...json,
        data: { ...(json.data as Record<string, unknown>), object: { ...dataObj, discounts: expanded.discounts } },
      });
    }
  }

  // 2a. Paid invoice: record the payments that paid it.
  if (
    out.kind === "payment_succeeded" &&
    out.alternateOrderId?.startsWith("in_") &&
    !(out.additionalOrderIds ?? []).some((id) => id.startsWith("pi_") || id.startsWith("ch_"))
  ) {
    const list = await get(`/v1/invoice_payments?invoice=${encodeURIComponent(out.alternateOrderId)}&limit=10`);
    const rows = Array.isArray(list?.data) ? (list.data as Array<{ payment?: Record<string, unknown> }>) : [];
    const refs = rows.flatMap((row) => [idOf(row.payment?.payment_intent), idOf(row.payment?.charge)]).filter((v): v is string => Boolean(v));
    if (refs.length > 0) {
      out = { ...out, additionalOrderIds: [...new Set([...(out.additionalOrderIds ?? []), ...refs])] };
    }
  }

  // 2b. Refund / dispute naming only a charge or payment intent: find the invoice it paid.
  if (
    (out.kind === "refund_or_dispute" || out.kind === "dispute_won") &&
    ![out.externalOrderId, out.alternateOrderId, ...(out.additionalOrderIds ?? [])].some((id) => id?.startsWith("in_"))
  ) {
    const piId = [out.alternateOrderId, out.externalOrderId, idOf(dataObj.payment_intent)].find((id) => id?.startsWith("pi_")) ?? null;
    const chId = [out.externalOrderId, idOf(dataObj.charge)].find((id) => id?.startsWith("ch_")) ?? null;
    const query = piId
      ? `payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(piId)}`
      : chId
        ? `payment[type]=charge&payment[charge]=${encodeURIComponent(chId)}`
        : null;
    if (query) {
      const list = await get(`/v1/invoice_payments?${query}&limit=1`);
      const row = Array.isArray(list?.data) ? (list.data[0] as { invoice?: unknown } | undefined) : undefined;
      const invoiceId = idOf(row?.invoice);
      if (invoiceId?.startsWith("in_")) {
        // A sale recorded from `invoice.paid` has the invoice id as its order id.
        out = { ...out, additionalOrderIds: [...new Set([...(out.additionalOrderIds ?? []), invoiceId])] };
      }
    }
  }
  return out;
}
