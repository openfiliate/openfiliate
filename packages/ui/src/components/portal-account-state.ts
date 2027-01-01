import { blocksPayoutRequest, describePayoutBlock, type PayoutBlockContext, type PayoutBlockKind, type PayoutTranslate } from "./PayoutDisplay.js";

/** What a partner whose account isn't active is told, above every page of the portal. */
export function portalAccountNotice(account: { status: string; leftProgram?: boolean }, t: PayoutTranslate): string {
  if (account.status === "pending") {
    return t(
      "portal.pendingReviewNotice",
      undefined,
      "Your application is being reviewed by the brand. Your link, promo codes and payouts unlock as soon as you're approved.",
    );
  }
  if (account.status === "paused") {
    return account.leftProgram
      ? t(
          "portal.leftNotice",
          undefined,
          "You left this program, so your links and codes no longer earn. What you earned stays yours: cash out any amount under Earnings.",
        )
      : t(
          "portal.pausedByBrandNotice",
          undefined,
          "The brand paused your partnership. Your links and codes don't earn for now, and you can't request a payout. What you already earned is still paid when the brand runs payouts.",
        );
  }
  return t("portal.inactiveNotice", undefined, "Your partner account isn't active right now. Contact the brand team if you have questions.");
}

/** The reasons for no next payout that count for this partner: whoever left can cash out any amount. */
export function payoutBlocksFor(kinds: readonly PayoutBlockKind[], account: { leftProgram?: boolean; availableMinor: number }): PayoutBlockKind[] {
  return account.leftProgram && account.availableMinor > 0 ? kinds.filter((k) => k !== "below_minimum") : [...kinds];
}

/** Each reason the next payout can't happen yet, in plain words. */
export function nextPayoutBlockTexts(
  kinds: readonly PayoutBlockKind[],
  account: { leftProgram?: boolean; availableMinor: number },
  t: PayoutTranslate,
  ctx: PayoutBlockContext,
): string[] {
  const own = payoutBlocksFor(kinds, account)
    .map((k) => describePayoutBlock(k, t, ctx))
    .filter((s): s is string => Boolean(s));
  if (own.length < kinds.length && account.leftProgram) {
    own.unshift(t("portal.leftCashOut", undefined, "You left the program: request a payout to take out the rest, whatever the amount."));
  }
  return own;
}

/** Server reasons that also stop a payout request, without those shown already. */
export function requestBlockTexts(
  kinds: readonly PayoutBlockKind[],
  account: { leftProgram?: boolean; availableMinor: number },
  t: PayoutTranslate,
  ctx: PayoutBlockContext,
  hasOpenRequest: boolean,
): string[] {
  return [
    ...new Set(
      payoutBlocksFor(kinds, account)
        .filter((k) => blocksPayoutRequest(k) && !(k === "request_open" && hasOpenRequest))
        .map((k) => describePayoutBlock(k, t, ctx))
        .filter((s): s is string => Boolean(s)),
    ),
  ];
}
