/**
 * The webhook events to turn on at each payment platform whose webhook the merchant adds by hand. The
 * consoles show this list next to the receiving address; `tests/provider-money-edges.test.ts` checks that
 * every event listed is one its parser reads.
 */
export const CONNECTOR_WEBHOOK_EVENTS: Readonly<Record<string, readonly string[]>> = {
  stripe: [
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "invoice.paid",
    "invoice.payment_failed",
    "charge.succeeded",
    "charge.captured",
    "charge.refunded",
    "charge.dispute.created",
    "charge.dispute.funds_withdrawn",
    "charge.dispute.closed",
    "credit_note.created",
    "customer.subscription.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
  ],
  polar: [
    "order.paid",
    "order.refunded",
    "dispute.created",
    "dispute.updated",
    "subscription.past_due",
    "subscription.canceled",
    "subscription.revoked",
  ],
  paddle: ["transaction.completed", "transaction.payment_failed", "adjustment.created", "adjustment.updated", "subscription.canceled"],
  lemonsqueezy: [
    "order_created",
    "order_refunded",
    "subscription_payment_success",
    "subscription_payment_failed",
    "subscription_payment_refunded",
    "subscription_cancelled",
    "subscription_expired",
    "dispute_created",
    "dispute_resolved",
  ],
};
