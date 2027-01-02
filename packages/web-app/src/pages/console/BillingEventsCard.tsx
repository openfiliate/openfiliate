import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useActionLock } from "@openfiliate/ui";
import { RefreshCw } from "lucide-react";
import { apiFetch } from "../../lib/auth-client";
import { useI18n } from "../../lib/i18n";
import type { ProgramItem } from "./OverviewAndPrograms";
import { useSearchParamState } from "./ConsoleShared";

/**
 * What happened to each event a connected provider sent, with the reason when a sale wasn't credited. The
 * provider counts those as delivered and won't send them again, so they can be processed again here.
 */

type BillingEvent = {
  id: string;
  provider: string;
  kind: string;
  orderId: string | null;
  outcome: string;
  reason: string | null;
  receivedAt: number;
  canReplay: boolean;
};
type T = ReturnType<typeof useI18n>["t"];

const PROVIDER_NAMES: Record<string, string> = {
  stripe: "Stripe",
  revenuecat: "RevenueCat",
  adapty: "Adapty",
  apple_app_store: "App Store",
  google_play: "Google Play",
  shopify: "Shopify",
  woocommerce: "WooCommerce",
  paddle: "Paddle",
  lemonsqueezy: "Lemon Squeezy",
  polar: "Polar",
  chargebee: "Chargebee",
};

export function BillingEventsCard({
  program,
  envMode,
  provider,
  canWrite,
  notify,
}: {
  program: ProgramItem;
  envMode: "live" | "test";
  /** Only this provider's events; every connected provider when left out. */
  provider?: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const [show, setShow] = useSearchParamState<"all" | "problems">("events", ["all", "problems"], "all");
  const query = new URLSearchParams({
    programId: program.id,
    limit: show === "problems" ? "100" : "30",
    ...(provider ? { provider } : {}),
    ...(show === "problems" ? { outcome: "refused,error" } : {}),
  });
  const events = useQuery({
    queryKey: ["billing-events", program.id, envMode, provider ?? "", show],
    queryFn: () => apiFetch<{ data: BillingEvent[] }>(`/v1/billing-events?${query}`),
  });
  const rows = events.data?.data ?? [];

  const replay = (id: string) =>
    void runLocked(`billing-event-replay-${id}`, async () => {
      try {
        const r = await apiFetch<{ data: { outcome: string; reason: string | null } }>(`/v1/billing-events/${id}/replay`, { method: "POST", body: "{}" });
        await qc.invalidateQueries({ queryKey: ["billing-events"] });
        const credited = r.data.outcome === "credited" || r.data.outcome === "duplicate";
        notify(
          [outcomeLabel(t, r.data.outcome), credited ? null : reasonLabel(t, r.data.reason)].filter(Boolean).join(": "),
          credited ? "info" : "error",
        );
      } catch (err) {
        notify(err instanceof Error && err.message ? err.message : t("billingEvents.replayFailed", undefined, "Couldn't process it. Try again."), "error");
      }
    });

  const replayAll = () =>
    void runLocked("billing-event-replay-all", async () => {
      let cursor: string | null = null;
      let total = 0;
      let credited = 0;
      try {
        do {
          const r: { data: { processed: number; credited: number; nextCursor: string | null } } = await apiFetch("/v1/billing-events/replay", {
            method: "POST",
            body: JSON.stringify({ programId: program.id, ...(provider ? { provider } : {}), ...(cursor ? { cursor } : {}) }),
          });
          total += r.data.processed;
          credited += r.data.credited;
          cursor = r.data.nextCursor;
        } while (cursor);
        notify(t("billingEvents.replayAllDone", { credited, total }, "Credited: {{credited}} of {{total}}"));
      } catch (err) {
        notify(err instanceof Error && err.message ? err.message : t("billingEvents.replayFailed", undefined, "Couldn't process it. Try again."), "error");
      }
      await qc.invalidateQueries({ queryKey: ["billing-events"] });
    });

  return (
    <section id="recent-events" className="of-card of-stack" style={{ gap: 10 }} aria-labelledby="of-billing-events-title" data-testid="billing-events">
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <h3 className="of-card-title" id="of-billing-events-title" style={{ margin: 0 }}>
          {t("billingEvents.title", undefined, "Recent events")}
        </h3>
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <div className="of-row" style={{ gap: 6 }} role="group" aria-label={t("billingEvents.filter", undefined, "Filter events")}>
            {(["all", "problems"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={show === value}
                className={`of-btn of-btn-sm ${show === value ? "of-btn-primary" : ""}`}
                onClick={() => setShow(value)}
              >
                {value === "all" ? t("billingEvents.showAll", undefined, "All") : t("billingEvents.oRefused", undefined, "Not recorded")}
              </button>
            ))}
          </div>
          {canWrite && rows.filter((e) => e.canReplay).length > 1 ? (
            <button type="button" className="of-btn of-btn-sm" disabled={isLocked("billing-event-replay-all")} onClick={replayAll}>
              {t("billingEvents.replayAll", undefined, "Process all again")}
            </button>
          ) : null}
          <button type="button" className="of-btn of-btn-sm" disabled={events.isFetching} onClick={() => void events.refetch()}>
            <RefreshCw size={12} aria-hidden /> {t("billingEvents.refresh", undefined, "Refresh")}
          </button>
        </div>
      </div>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {t("billingEvents.intro", undefined, "What happened to each event from your payment provider, for the last 30 days.")}
      </p>
      {events.isLoading ? (
        <p className="of-muted" aria-busy="true" style={{ margin: 0 }}>
          {t("billingEvents.loading", undefined, "Loading events…")}
        </p>
      ) : events.isError ? (
        <p role="alert" style={{ margin: 0 }}>
          {t("billingEvents.loadFailed", undefined, "Couldn't load recent events.")}
        </p>
      ) : rows.length === 0 ? (
        <p className="of-muted" style={{ margin: 0 }}>
          {show === "problems"
            ? t("billingEvents.noProblems", undefined, "Every sale was recorded.")
            : envMode === "live"
              ? t("billingEvents.emptyLive", undefined, "No live events yet. A test purchase shows up here in test mode.")
              : t("billingEvents.empty", undefined, "No events yet. Make a test purchase, then refresh.")}
        </p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="of-table of-table-cards of-table-plain" style={{ fontSize: 12.5 }}>
            <thead>
              <tr>
                <th scope="col">{t("billingEvents.colTime", undefined, "Received")}</th>
                <th scope="col">{t("billingEvents.colEvent", undefined, "Event")}</th>
                <th scope="col">{t("billingEvents.colResult", undefined, "Result")}</th>
                <th scope="col">
                  <span className="of-sr-only">{t("billingEvents.replay", undefined, "Process again")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td data-label={t("billingEvents.colTime", undefined, "Received")} style={{ whiteSpace: "nowrap" }}>
                    <span className="of-table-cell">{new Date(e.receivedAt).toLocaleString()}</span>
                  </td>
                  <td data-label={t("billingEvents.colEvent", undefined, "Event")}>
                    <span className="of-table-cell">
                      {provider ? null : `${PROVIDER_NAMES[e.provider] ?? e.provider} · `}
                      {kindLabel(t, e.kind)}
                      {e.orderId ? (
                        <>
                          {" "}
                          <code className="of-mono">{e.orderId}</code>
                        </>
                      ) : null}
                    </span>
                  </td>
                  <td data-label={t("billingEvents.colResult", undefined, "Result")}>
                    <span className="of-table-cell">
                      <span className={`of-badge ${e.outcome === "credited" ? "of-badge-ok" : e.outcome === "refused" || e.outcome === "error" ? "of-badge-err" : ""}`}>
                        {outcomeLabel(t, e.outcome)}
                      </span>
                      {e.reason && (e.outcome === "refused" || e.outcome === "not_credited" || e.outcome === "error" || e.reason === "no_commission_due") ? (
                        <span className="of-muted" style={{ marginInlineStart: 6 }}>
                          {reasonLabel(t, e.reason)}
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td>
                    <span className="of-table-cell">
                      {canWrite && e.canReplay ? (
                        <button type="button" className="of-btn of-btn-sm" disabled={isLocked(`billing-event-replay-${e.id}`)} onClick={() => replay(e.id)}>
                          {t("billingEvents.replay", undefined, "Process again")}
                        </button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function kindLabel(t: T, kind: string): string {
  switch (kind) {
    case "payment_succeeded":
      return t("billingEvents.kPayment", undefined, "Payment");
    case "trial_started":
      return t("billingEvents.kTrial", undefined, "Trial started");
    case "refund_or_dispute":
      return t("billingEvents.kRefund", undefined, "Refund or dispute");
    case "dispute_won":
      return t("billingEvents.kDisputeWon", undefined, "Refund or dispute reversed");
    case "subscription_canceled":
      return t("billingEvents.kCanceled", undefined, "Subscription canceled");
    case "payment_failed":
      return t("billingEvents.kFailed", undefined, "Payment failed");
    case "customer_alias":
      return t("billingEvents.kAlias", undefined, "Customer accounts merged");
    default:
      return kind.replace(/_/g, " ");
  }
}

function outcomeLabel(t: T, outcome: string): string {
  switch (outcome) {
    case "credited":
      return t("billingEvents.oCredited", undefined, "Credited");
    case "not_credited":
      return t("billingEvents.oNotCredited", undefined, "Not credited");
    case "refused":
      return t("billingEvents.oRefused", undefined, "Not recorded");
    case "applied":
      return t("billingEvents.oApplied", undefined, "Processed");
    case "no_match":
      return t("billingEvents.oNoMatch", undefined, "No partner sale to change");
    case "duplicate":
      return t("billingEvents.oDuplicate", undefined, "Already recorded");
    case "error":
      return t("billingEvents.oError", undefined, "Failed");
    default:
      return outcome;
  }
}

export function reasonLabel(t: T, reason: string | null): string {
  if (!reason) return "";
  if (reason.startsWith("org_billing_")) return t("billingEvents.rBilling", undefined, "Your OpenFiliate plan is paused. Update billing, then process it again.");
  if (reason === "program_inactive") return t("billingEvents.rProgram", undefined, "The program isn't active. Turn it on, then process it again.");
  if (reason === "no_valid_attribution_touchpoint") return t("billingEvents.rNoReferral", undefined, "No active partner link or code was found for this buyer.");
  if (reason === "store_offer_shared") return t("billingEvents.rStoreOffer", undefined, "The buyer used a store offer that several partners share, and no partner's code was typed in the app.");
  if (reason === "customer_in_live_mode") return t("billingEvents.rBuyerLive", undefined, "A test purchase, but the buyer typed the code in live mode. Use your test key in test builds.");
  if (reason === "customer_in_test_mode") return t("billingEvents.rBuyerTest", undefined, "A real purchase, but the buyer typed the code in test mode. The released app needs your live key.");
  if (reason === "code_in_live_mode") return t("billingEvents.rCodeLive", undefined, "A test purchase, but its code only exists in live mode. Create the code in test mode to try it out.");
  if (reason === "code_in_test_mode") return t("billingEvents.rCodeTest", undefined, "A real purchase, but its code only exists in test mode. Create the code in live mode.");
  if (reason === "sticky_affiliate_banned_or_inactive") return t("billingEvents.rPartner", undefined, "The partner isn't active.");
  if (reason.startsWith("house_promo_excluded")) return t("billingEvents.rHousePromo", undefined, "Your own promo code was used, and the program doesn't pay on those.");
  if (reason.startsWith("excluded_sku")) return t("billingEvents.rSku", undefined, "This product is excluded from commissions.");
  if (reason === "no_commission_due") return t("billingEvents.rNoCommission", undefined, "The partner earns nothing on this order under your commission rules.");
  if (reason === "test_event_on_live_connector") return t("billingEvents.rTestOnLive", undefined, "A test event, but this connection only takes live ones.");
  if (reason === "price_unknown") return t("billingEvents.rPriceUnknown", undefined, "The store didn't send the price. The customer is linked to the partner; add this sale yourself.");
  if (reason === "refund_amount_unknown") return t("billingEvents.rRefundUnknown", undefined, "The store didn't say how much was refunded. Refund the order yourself in Orders.");
  if (reason === "customer_attribution_rejected_fraud") return t("billingEvents.rFraud", undefined, "This customer was rejected in fraud review.");
  return reason.replace(/_/g, " ");
}
