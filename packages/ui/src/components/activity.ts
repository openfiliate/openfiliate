/** What "Recent activity" on the console's Home says about one event, in the reader's language, and where it leads. */

type Translate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

export interface ActivityEvent {
  type: string;
  /** The server's English line, shown only for an event this page doesn't know. */
  summary: string;
  payload?: Record<string, string | number | boolean | null> | null;
}

export interface ActivityLine {
  text: string;
  /** The page with the order, partner or payout it is about. */
  to: { section: "conversions" | "partners" | "ledger"; search?: Record<string, string> } | null;
  /** Something a person may have to act on. */
  attention: boolean;
}

export function describeActivity(e: ActivityEvent, t: Translate, formatMoney: (minor: number, currency: string) => string): ActivityLine {
  const p = e.payload ?? {};
  const str = (key: string) => (typeof p[key] === "string" && p[key] !== "" ? (p[key] as string) : null);
  const num = (key: string) => (typeof p[key] === "number" ? (p[key] as number) : null);
  const handle = str("referralHandle");
  const partner = handle ? `@${handle}` : str("displayName");
  const currency = str("currency");
  const amount = num("amountMinor") !== null && currency ? formatMoney(num("amountMinor")!, currency) : null;
  const order = str("conversionId");
  const toOrder: ActivityLine["to"] = order ? { section: "conversions", search: { order } } : { section: "conversions" };
  const toPartner: ActivityLine["to"] = handle ? { section: "partners", search: { q: handle } } : { section: "partners" };
  const line = (text: string | null, to: ActivityLine["to"], attention = false): ActivityLine => ({ text: text ?? e.summary, to, attention });
  /** The sentence, or null when the event was stored without a fact it needs. */
  const say = (key: string, facts: Record<string, string | number | null>, fallback: string) =>
    Object.values(facts).some((v) => v === null) ? null : t(`activity.${key}`, facts, fallback);

  switch (e.type) {
    case "click.recorded":
      return str("couponCode")
        ? line(say("codeApplied", { code: str("couponCode"), partner }, "Code {{code}} from {{partner}} used on your site"), toPartner)
        : line(say("click", { partner }, "Visit through {{partner}}'s link"), toPartner);
    case "coupon.redeemed":
      return line(say("codeRedeemed", { code: str("code") }, "Code {{code}} redeemed"), { section: "conversions" });
    case "customer.trial_started":
      return line(say("trial", { partner }, "Free trial started through {{partner}}"), { section: "conversions", search: { view: "customers" } });
    case "conversion.created":
      return line(say("sale", { amount, partner }, "Sale of {{amount}} through {{partner}}"), toOrder);
    case "conversion.flagged":
      return line(say("saleHeld", { amount, partner }, "Sale of {{amount}} through {{partner}} is waiting for your review"), toOrder, true);
    case "conversion.refunded":
      return line(say("refund", { amount, order: str("orderId") }, "{{amount}} refunded on order {{order}}"), toOrder);
    case "conversion.reinstated":
      return line(say("reinstated", { amount, order: str("orderId") }, "Dispute won: {{amount}} on order {{order}} counts again"), toOrder);
    case "commission.manual_granted":
      return line(say("bonus", { amount, partner }, "Bonus of {{amount}} for {{partner}}"), toPartner);
    case "affiliate.applied":
      return line(say("applied", { name: str("displayName") ?? partner }, "{{name}} applied to join"), toPartner, true);
    case "affiliate.joined":
      return line(say("joined", { name: str("displayName") ?? partner }, "{{name}} joined as a partner"), toPartner);
    case "affiliate.left":
      if (!handle) return line(t("activity.leftErased", undefined, "A partner left and erased their data"), { section: "partners" });
      return line(say("left", { partner }, "{{partner}} left the program"), toPartner);
    case "campaign.application_resubmitted":
      return line(say("briefAgain", { partner }, "{{partner}} applied again to a brief"), toPartner, true);
    case "creator.deliverable_approved":
      return line(say("contentApproved", { partner }, "Content from {{partner}} approved"), toPartner);
    case "creator.deliverable_rejected":
      return line(say("contentRejected", { partner }, "Content from {{partner}} declined"), toPartner);
    case "creator.deliverable_revision_requested":
      return line(say("contentRevision", { partner }, "Changes requested from {{partner}}"), toPartner);
    case "deal.registered":
      return line(say("deal", { partner, company: str("companyName") }, "{{partner}} registered a deal with {{company}}"), toPartner, true);
    case "payout.withdrawal_requested":
      return line(say("payoutAsked", { amount, partner }, "{{partner}} asked to be paid {{amount}}"), { section: "ledger", search: { view: "requests" } }, true);
    case "payout.completed":
      return line(say("payoutDone", { count: num("affiliateCount") }, "Payout finished for {{count}} {{count|partner|partners}}"), { section: "ledger", search: { view: "history" } });
    case "payout.item_failed":
      return line(say("payoutFailed", { amount }, "A payout of {{amount}} failed"), { section: "ledger" }, true);
    default:
      return line(null, null);
  }
}

/** The time of day, with the date in front when it wasn't today. */
export function activityTime(ms: number, locale: string, now = Date.now()): string {
  const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  const sameDay = new Date(ms).toDateString() === new Date(now).toDateString();
  return new Date(ms).toLocaleString(locale, sameDay ? time : { ...time, day: "numeric", month: "short" });
}
