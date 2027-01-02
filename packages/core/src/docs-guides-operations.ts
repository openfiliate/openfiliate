/**
 * Test mode and the payout lifecycle. The defaults quoted here come from the code: program defaults in
 * packages/db/src/schema.ts, payout settings in `DEFAULT_PAYOUT_SETTINGS`
 * (packages/integrations/src/payout-providers.ts). Keep them in step when either changes.
 */
import type { DocGuideEntry } from "./docs-catalog.js";

export const TEST_MODE_GUIDE: DocGuideEntry = {
  id: "test-mode",
  aliases: ["sandbox", "test-keys", "test-orders"],
  category: "getting-started",
  categoryLabel: "Getting Started",
  title: "Test Mode",
  shortTitle: "Test mode",
  summary:
    "Try every part of your setup with test keys and test orders. Test data is kept apart from live data and never pays anyone.",
  readingMinutes: 3,
  surfaces: ["cloud", "oss"],
  sections: [
    {
      id: "what-test-mode-is",
      heading: "What test mode is",
      paragraphs: [
        "Every workspace has live and test data side by side. Partners, promo codes, clicks, orders, commissions, payout runs, deals and announcements belong to one mode or the other, and each program keeps a separate test balance, so nothing you do in test mode changes live numbers. Programs and settings are shared by both modes.",
        "Switch the console with the **Live** / **Test** button in the top bar. In test mode a **Test mode** banner is shown with **Back to live data**, and you can choose **Record a test order** on **Orders** or skip the hold on test commissions.",
      ],
    },
    {
      id: "test-keys",
      heading: "Test keys",
      paragraphs: [
        "Keys decide the mode of API calls: `of_pk_test_…` and `of_sk_test_…` always read and write test data, `of_pk_live_…` and `of_sk_live_…` live data. Create both under **Settings** → **Developers**. A key used on the other mode's data gets `403 env_mode_mismatch`, and a live ID looked up with a test key returns `404 not_found`.",
        "Put the test publishable key on a staging copy of your site (or temporarily on your own) to test links: `<script async src=\"{{TRACKING_ORIGIN}}/of.js\" data-key=\"{{TEST_PUBLISHABLE_KEY}}\"></script>`. Send test sales from your server with the test secret key (see [Start here](guide:quickstart)).",
        "A program's status counts in test mode too: while it is a draft, paused or archived, new clicks and first sales are refused with `program_inactive`. Activate the program before you test.",
      ],
    },
    {
      id: "provider-test-events",
      heading: "Test payments from your billing provider",
      paragraphs: [
        "Test payments from connected providers are recorded in test mode automatically: Stripe test-mode events, Shopify orders paid through the test gateway, App Store and Google Play sandbox purchases through RevenueCat or Adapty, and webhook sources marked as test. Refunds of those orders are matched in test mode too. Postbacks to partners' trackers are never called for test sales.",
      ],
    },
  ],
};

export const PAYOUTS_GUIDE: DocGuideEntry = {
  id: "payouts",
  aliases: ["payout-schedule", "payout-lifecycle", "holds", "minimum-payout", "failed-payouts"],
  category: "finance-tax",
  categoryLabel: "Ledger, Payouts & Tax",
  title: "Payouts: Holds, Minimums, Schedules and Failed Payments",
  shortTitle: "Payouts",
  summary:
    "How a commission becomes payable, when partners get paid, what holds a payment back, and what happens when a payment fails.",
  readingMinutes: 6,
  surfaces: ["cloud", "oss"],
  sections: [
    {
      id: "commission-lifecycle",
      heading: "From sale to payment",
      paragraphs: [
        "A new commission is **pending** for the program's hold period (30 days by default; set it to at least your refund window). A refund during the hold simply reduces it. When the hold ends the commission becomes **payable**; holds are released every hour. App store sales (iOS and Android) wait at least 30 days whatever the hold. A [tier](guide:groups-tiers) can have its own hold. To release holds early, choose **Release holds…** on **Payouts**, or call `POST /v1/programs/{id}/mature` (`payouts:execute`).",
        "To change the hold with the API, send `{ \"holdWindowDays\": 45 }` (0 to 365) to `PATCH /v1/programs/{id}`. It applies to new commissions; existing ones keep their date.",
        "A payout run takes payable balances and pays them; while it runs the money is set aside so it can't be paid twice. A refund after a commission was paid is taken from the partner's next earnings (their balance can go negative). Every step is a balanced entry in the [ledger](guide:ledger-payouts).",
        "A program's refund rule can let partners keep commission that was already paid, or only take it back for refunds within a set number of days of the sale; chargebacks always take it back. Set it under **Programs** → program settings → **Rules**, or per tier (see [Stripe billing](guide:billing) for the API fields).",
        "To approve commissions yourself, set **Approve commissions** under **Programs** → program settings → **Rules** (`commissionReview`: `first_sale` holds each new customer's first sale, `all` holds every sale). Held sales wait under **Orders** → **To review** with the reason `manual_review`; nothing is paid until you approve, and a rejected sale earns nothing. A commission rule paid for a limited time counts either **months** from the first payment (so 12 months on an annual plan is one payment; `maxRecurringDays` in the API, where 12 months is 350 days) or a number of **payments** (`maxRecurringPayments`).",
      ],
    },
    {
      id: "rate-changes-and-limits",
      heading: "Rates that change, minimums and limits",
      paragraphs: [
        "Open **More options** under **Programs** → program settings → **Reward**, or in a special rate, to add any of these. They apply to sales from then on.",
        "**Change the rate later on**: pay, for example, 20% for the first 12 months and 10% after that. Months count from the customer's first payment. A promo code with its own rate drops to the later rate too, if that is lower. In the API: `laterRateBps` and `laterRateAfterDays`.",
        "**Customer must spend first**: commission starts with the payment that brings the customer's total, after refunds, to your minimum. That payment earns in full and counts as the first one, so a first-payment commission is paid then. Earlier payments earn nothing. A limit in months or payments still counts from the customer's first payment. In the API: `minCustomerRevenueMinor`.",
        "**Maximum per partner**: the most one partner can earn in total from their sales. The sale that reaches it is paid in part, and later sales earn nothing. Commission taken back by a refund frees that amount again. Bonuses, and what a partner earns from people they recruited, don't count. In the API: `maxCommissionPerPartnerMinor`.",
      ],
    },
    {
      id: "schedule-and-minimum",
      heading: "Schedule and minimum",
      paragraphs: [
        "Set both per program under **Payouts** → payout settings. Until you save settings, partners are paid only when you click **Pay**. Balances below the minimum ($50 by default) roll over to the next run.",
      ],
      table: {
        headers: ["Schedule", "When partners are paid"],
        rows: [
          ["**Only when I click Pay** (default)", "Never on its own: you choose **Pay selected…** on **Payouts** → **Ready to pay**."],
          ["**Every week**", "Mondays (UTC)."],
          ["**Monthly**", "On the day of the month you choose (1–28, the 1st by default; UTC). Over the API: `scheduleDayOfMonth` on `PUT /v1/programs/{id}/payout-config`."],
          ["**When a partner asks to cash out**", "When the partner requests it in the portal and you approve it under **Requests**."],
        ],
      },
    },
    {
      id: "how-you-pay",
      heading: "How partners are paid",
      paragraphs: [
        "Choose one way per program: **We pay everyone for you** (OpenFiliate Cloud paid plans: one funding invoice, then we pay each partner), **My Stripe/Wise/PayPal account** or a **USDC stablecoin wallet** (payments go from your own account, no OpenFiliate fee), or **I'll pay partners myself** (export a file, pay it in your bank, then **Mark as paid…**). Partners add their payout method in the portal: Stripe, Wise, PayPal, USDC, bank transfer or store credit.",
        "Preview a run with `POST /v1/payout-batches` and `\"dryRun\": true` (nothing is set aside or sent). Then pay everyone eligible, only some partners (`affiliateIds`, the console's **Pay selected…**) or everyone except a few (`excludeAffiliateIds`). Partners left out keep their balance for the next run. See the [ledger and payout options](guide:ledger-payouts) for fees.",
      ],
    },
    {
      id: "own-stripe-key",
      heading: "Paying from your own Stripe account: restricted key",
      paragraphs: [
        "To pay partners from your own Stripe balance (**My Stripe account**), save a Stripe **restricted key** (`rk_live_…`, or `rk_test_…` for test mode) in the payout settings. Full secret keys (`sk_…`) can do anything in your Stripe account, so they aren't accepted for new saves. A full key saved earlier keeps working, but the settings show a warning until you replace it.",
        "In Stripe, open **Developers** → **API keys** → **Create restricted key**, give it the permissions below and leave everything else at **None**. Connect must be turned on in your Stripe account. To replace a key, save the new one: it overwrites the old one. To disconnect, choose **Remove** next to it (`DELETE /v1/programs/{id}/payout-config/credentials/stripe`); this also deletes that provider's webhook signing secret.",
        "Test-mode partners are only connected with a test-mode key (`rk_test_…`). With only a live key saved, test partners connect to a built-in sandbox and nothing is created in Stripe.",
      ],
      table: {
        headers: ["Permission", "Access", "Used for"],
        rows: [
          ["Connect → **Accounts**", "Write", "Creating each partner's Express account and checking whether it can be paid."],
          ["Connect → **Account Links**", "Write", "The **Connect with Stripe** link partners open to finish setup."],
          ["Connect → **Transfers**", "Write", "Sending payouts and checking their status."],
          ["**Balance**", "Read", "**Test connection** shows your available balance."],
          ["**Customers**", "Write", "Only if you pay partners as credit on their Stripe customer balance."],
        ],
      },
    },
    {
      id: "stripe-app-payouts",
      heading: "Pay with the Stripe App (no keys)",
      paragraphs: [
        "On OpenFiliate Cloud, if you installed the **OpenFiliate Stripe App** on the same Stripe account, **My Stripe account** pays partners from your Stripe balance through the app: no key to create or paste. The payout settings show **Paying through the OpenFiliate Stripe App** when it's ready. The app uses short-lived access that renews on its own, and every transfer keeps the same idempotency key, so a retry never pays twice.",
        "The app pays only in the mode it was installed in: a live install pays live partners, and a Stripe sandbox or test-mode install pays test partners. Installs from before version 1.6.0 must approve the new permissions first: open the app in your Stripe Dashboard and accept them. Until then the settings ask you to re-authorize, and a saved restricted key is used instead.",
        "Stripe apps can't create Stripe accounts. Create each partner's account in Stripe (**Connected accounts** → **Create**) or use one already connected to you, then open the partner in OpenFiliate and choose **Check and link** (`POST /v1/programs/{id}/payout-config/stripe-app/link-account` with `affiliateId` and `accountId`). OpenFiliate checks at Stripe that the account is connected to yours, then emails the partner, who confirms or rejects it in their portal (they see the masked account ID and your program's name). Until then the partner shows **Waiting for the partner to confirm**. Only a confirmed account becomes their payout destination, and payouts to it start after the usual 24-hour safety wait. The portal never opens Stripe setup pages for an account you linked: its details are updated in Stripe. To let partners connect Stripe on their own, also save a restricted key: it's used only for what the app can't do.",
        "Order used for every Stripe payout: the app (when it has the permissions and matches the mode), then the restricted key, then nothing: the payment fails with the next step and the money goes back to the partner's balance. Which one was used is recorded in the audit log (`payout_credentials.used`), never the credential itself.",
      ],
      table: {
        headers: ["App permission", "Used for"],
        rows: [
          ["`transfer_write`", "Sending each approved payout from your Stripe balance to the partner's connected account."],
          ["`transfer_read`", "Checking the status of payouts you sent."],
          ["`balance_read`", "Checking your available balance before a payout."],
          ["`connected_account_read`", "Checking that a partner's account is connected to yours and can be paid."],
          ["`account_link_write`", "The Stripe page where a partner finishes or updates their payout details."],
        ],
      },
    },
    {
      id: "held-payments",
      heading: "What holds a payment back",
      bullets: [
        "**Missing tax form.** By default (\"Hold payments until the partner's tax form is checked\") a partner without a checked, unexpired W-9, W-8BEN or DAC7 form isn't paid; the amount stays in their balance and they appear under **Tax** as \"Tax form missing\". US partners still below the 1099-NEC threshold are paid anyway. See [Tax](guide:tax-compliance).",
        "**New payout details.** A partner who changed their payout details in the last 24 hours is skipped until the cooling period ends.",
        "**Partner status.** Paused partners aren't paid; a banned or declined partner's balance is held for your review.",
        "**Below the minimum.** The balance rolls over.",
        "**Workspace freeze (OpenFiliate Cloud).** If a funding payment for **We pay everyone for you** is refunded or disputed, payouts for the workspace are paused (`409 payouts_frozen`) until support lifts it.",
      ],
      paragraphs: [],
    },
    {
      id: "failed-payments",
      heading: "Failed or returned payments",
      paragraphs: [
        "When a payment fails or the bank returns it, the amount goes back to the partner's payable balance and the partner is told why, so it's included in the next run. Connected Stripe, Wise and PayPal accounts report failures automatically. For files you paid yourself, open the run under **History** and choose **It failed…** or **Bank returned it**, then **Pay the N failed one(s) again…** when the partner has fixed their details.",
        "Over the API: `POST /v1/payout-items/{id}/fail-unlock` (add `\"confirmNotPaid\": true` for a payment already marked as sent). Webhooks: `payout.item_settled`, `payout.item_failed`, `payout.completed` and `payout.withdrawal_requested`.",
      ],
    },
  ],
};
