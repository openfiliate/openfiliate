/**
 * Articles about running the program day to day: the partner portal, partner tools, groups, contests,
 * fraud review, automations, deals and creator briefs. One task per article. Console labels are the
 * English strings from the console locale files; keep them in step when the UI wording changes.
 */
import type { DocGuideEntry } from "./docs-catalog.js";

const PARTNERS = { category: "partners", categoryLabel: "Managing Partners", surfaces: ["cloud", "oss"] } as const;

export const PARTNER_GUIDES: ReadonlyArray<DocGuideEntry> = [
  {
    ...PARTNERS,
    id: "partner-portal",
    aliases: ["portal", "partners", "partner-experience"],
    title: "The Partner Portal",
    shortTitle: "Partner portal",
    summary: "What partners see after they join, where they find their links, earnings and settings, and which articles cover each tool.",
    readingMinutes: 3,
    sections: [
      {
        id: "what-partners-see",
        heading: "What partners see",
        paragraphs: [
          "Approved partners sign in to your portal (on your own domain if you set one up, see [Custom domains](guide:domains)) with a password, an emailed sign-in link or Google. The portal has these tabs:",
        ],
        table: {
          headers: ["Tab", "What's there"],
          rows: [
            ["**Overview**", "Earnings at a glance, a setup checklist (share your link, add a payout method, submit your tax form, sign required agreements), messages from you, and running contests."],
            ["**Links & Promo Codes**", "Their referral links, sub-ID links and promo codes."],
            ["**Sponsorship Briefs**", "Creator briefs they can join, and the posts they submitted ([Creator briefs](guide:creator-campaigns))."],
            ["**Media Kit**", "Logos, images and copy you upload for partners."],
            ["**Payouts & Invoices**", "Balance, payment history, receipts, retainers and cash-out requests ([Payouts](guide:payouts))."],
            ["**Tax Compliance**", "Their tax form."],
            ["**Account**", "Emails they get, team, two-factor sign-in, their own postback and AI assistant."],
          ],
        },
      },
      {
        id: "partner-pages",
        heading: "Tools for working with partners",
        paragraphs: [
          "Each tool has its own article:",
        ],
        bullets: [
          "[Messages](guide:partner-messages): one private thread per partner, with email notifications.",
          "[Partner team members](guide:partner-team) and [two-factor sign-in](guide:two-factor) for partner accounts.",
          "[Postbacks to a partner's tracker](guide:partner-postbacks) for media buyers.",
          "[Groups and tiers](guide:groups-tiers), [contests](guide:contests), [retainers](guide:retainers), [deals](guide:deals) and [creator briefs](guide:creator-campaigns).",
          "[Getting-started emails](guide:onboarding-emails), the [AI fit check](guide:ai-screening) for applications and the [recruiting page](guide:recruiting-page).",
          "[Fraud review](guide:fraud-review), the [brand-bidding monitor](guide:brand-bidding) and [automations](guide:automations).",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "partner-messages",
    aliases: ["messages", "partner-chat"],
    title: "Messages Between Brand and Partner",
    shortTitle: "Messages",
    summary: "Message partners from the console, get notified of replies by email, and read or send messages over the API.",
    readingMinutes: 2,
    sections: [
      {
        id: "messages",
        heading: "Messages between brand and partner",
        paragraphs: [
          "Each partner has one private thread with the brand. Brands open it from **Partners** → a partner → **Messages** in the console; partners see it on their portal home. Teammates whose role can only view partners can read the thread but not reply.",
          "The other side gets an email about each new message. Partners can switch these off in the portal under **Your account** → **Emails you get** (\"New messages from the brand\"); on OpenFiliate Cloud, brand teammates can do the same under **Settings** → **Your email notifications**. A burst of replies from a partner sends the brand at most one email per thread every 10 minutes.",
          "Messages belong to the partner's data: they are in the partner's data export and are deleted when the partner erases their data. Over the API: `GET /v1/affiliates/{id}/messages`, `POST /v1/affiliates/{id}/messages` with `{ \"body\": \"…\" }`, `POST /v1/affiliates/{id}/messages/read`, and `GET /v1/messages/unread` for partners waiting for a reply.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "partner-team",
    aliases: ["team-members", "partner-team-members"],
    title: "Partner Team Members",
    shortTitle: "Partner team members",
    summary: "Let a partner invite people to help run their account, and what team members can and can't do.",
    readingMinutes: 2,
    sections: [
      {
        id: "team",
        heading: "Team members",
        paragraphs: [
          "Team members can manage links, promo codes, campaigns, content, deals and messages, and they see the account's dashboards. Payouts and withdrawals, tax forms, agreements, two-factor sign-in, the postback, account settings, the team and the data export stay with the owner: the server refuses those requests from a team member with `403 team_member_forbidden`, including for features added later.",
          "Team members sign in with their own email, so they don't need the owner's authenticator code; that is why money and security settings are out of their reach. Messages they send appear in the same thread as the partner's.",
        ],
        steps: [
          "Portal → **Account** → **Team**: enter the person's email and choose **Invite**. The emailed link works once and expires in 7 days; **Resend** sends a new one.",
          "After accepting, they sign in with the portal's emailed sign-in link, using their own address. A partner account can have up to 10 team members.",
          "**Remove** ends their access at once, including sessions that are already open.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "two-factor",
    aliases: ["2fa", "totp", "authenticator"],
    title: "Two-Factor Sign-In for Partners",
    shortTitle: "Two-factor sign-in",
    summary: "Partners can protect their portal account with an authenticator app and recovery codes.",
    readingMinutes: 2,
    sections: [
      {
        id: "two-factor",
        heading: "Two-factor sign-in",
        paragraphs: [
          "Once it is on, every sign-in (password, emailed link, Google or Creator Passport) asks for a code before the portal opens. A code is accepted for 30 seconds either side of its time slot and only once. It covers every membership under the same verified email in that workspace. Turning it off needs a current code or a recovery code.",
          "A brand teammate's \"view as partner\" preview doesn't need the code, and it can't change payout, tax or agreement details.",
        ],
        steps: [
          "Portal → **Account** → **Two-factor sign-in** → **Set up two-factor sign-in**: scan the QR code with an authenticator app (Google Authenticator, 1Password, Authy…) or type in the key, then enter the 6-digit code it shows.",
          "Save the 10 recovery codes, which are shown only once. Each one signs you in a single time if you lose your phone; **New recovery codes** replaces them all.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "partner-postbacks",
    aliases: ["partner-postback", "tracker-postback"],
    title: "Postbacks to a Partner's Own Tracker",
    shortTitle: "Partner postbacks",
    summary: "Partners who buy media can have each of their sales and refunds sent to their own tracker, signed so they can check it came from you.",
    readingMinutes: 3,
    sections: [
      {
        id: "postbacks",
        heading: "Postbacks to the partner's own tracker",
        paragraphs: [
          "Partners who buy media or run their own network can have their conversions sent to their tracker (Voluum, RedTrack, Binom, Everflow…). In the portal: **Your account** → **Postback to your tracker**, save an `https://` URL with macros, then **Send a test call**.",
          "The URL is called with `GET` for the partner's own live sales and leads, and again when one of them is refunded or charged back. Sales recorded in test mode never call it. Put your click ID on the partner link as `sub1`–`sub5` (for example `?sub1=YOUR_CLICK_ID`) and read it back with `{sub1}`.",
          "Only public `https` addresses are accepted: macros in the domain name, private, loopback and cloud-metadata addresses are refused, and redirects are not followed. A failed call is retried up to 3 times. Retries run once an hour, so the first comes within about an hour. The portal lists the last 20 calls with their results; the brand sees only the host and whether calls succeed, never the full URL or the secret.",
          "Each call carries `X-OpenFiliate-Timestamp` and `X-OpenFiliate-Signature: v1=<hex>`, an HMAC-SHA256 of `timestamp.url` with the partner's signing secret (shown in the portal; **New secret** replaces it). Checking it is optional but stops forged calls. For one postback per program to an ad network, see [Webhooks](guide:webhooks).",
        ],
        table: { headers: ["Macro", "Value"], rows: [["`{event}`", "`sale`, `lead`, `reversal` (refund or chargeback) or `test`"], ["`{click_id}`", "The OpenFiliate click ID of the referral"], ["`{sub1}` … `{sub5}`", "The sub-IDs on the partner link that brought the buyer"], ["`{conversion_id}`, `{order_id}`", "OpenFiliate's sale ID and the shop's order ID"], ["`{amount}`, `{amount_minor}`", "The amount the commission is calculated on, after tax and fees (for a reversal: the amount refunded), as a decimal and in minor units"], ["`{commission}`, `{commission_minor}`", "The partner's commission (for a reversal: the commission taken back)"], ["`{currency}`", "Three-letter currency code"], ["`{status}`", "Status of the sale"], ["`{test}`", "`1` for a test call, otherwise `0`"], ["`{timestamp}`", "Unix time of the call, in seconds"]] },
        codeTabs: [
          {
            lang: "javascript",
            label: "Node.js",
            filename: "verify-postback.js",
            code: `import crypto from "node:crypto";

// fullUrl: the exact URL we called (scheme, host, path and query string)
function isFromOpenFiliate(fullUrl, headers, secret) {
  const ts = headers["x-openfiliate-timestamp"];
  const sig = headers["x-openfiliate-signature"] ?? "";
  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = "v1=" + crypto.createHmac("sha256", secret).update(\`\${ts}.\${fullUrl}\`).digest("hex");
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}`,
          },
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "groups-tiers",
    aliases: ["groups", "tiers", "vip-tiers", "partner-groups"],
    title: "Partner Groups and Tiers",
    shortTitle: "Groups & tiers",
    summary: "Put partners in groups with their own commission rate and hold, and promote them automatically when they reach a sales target.",
    readingMinutes: 3,
    sections: [
      {
        id: "groups",
        heading: "Create a tier",
        paragraphs: [
          "Every program starts with a default group. Add tiers on the **Programs** page in the **Partner tiers** card: choose **Add tier**, then set **Tier name**, **Tier commission (%)** and, if you like, **Hold (days)** (leave it empty to use the program's hold). A tier's rate replaces the program's rate for its partners, for as long as they stay in the tier.",
          "Under **Commission rules** on each tier you can also give it its own one-time purchase rule (credit packs, add-ons), first-payment window and refund rule; **Same as the program** uses the program's setting and follows later changes to it. Over the API: `oneTimePurchasePolicy`, `firstPurchaseWindowDays` (0 = no limit for this tier), `refundClawbackPolicy` and `refundClawbackDays` on `PATCH /v1/programs/{id}/groups/{groupId}`; `null` means the program's setting.",
          "Move partners by hand from **Partners**: select them and choose **Move to group**. Deleting a tier moves its partners back to the default group. On OpenFiliate Cloud, tiers need the Growth plan or higher.",
        ],
      },
      {
        id: "auto-promotion",
        heading: "Promote partners automatically",
        paragraphs: [
          "Give a tier a target: **Promote after this many orders** and/or **…or after this much in sales** (self-hosted: **Orders needed to move up** and **…or revenue needed to move up**). Active partners who reach it move up automatically; approved, pending and partly refunded orders count. The check runs with the hourly hold release, or at once with **Check for promotions now** (self-hosted: **Move qualifying partners up now**). Each move sends the `affiliate.tier_upgraded` webhook and can start an [automation](guide:automations).",
          "Over the API: `GET`/`POST /v1/programs/{id}/groups` (`{ name, rateBps, holdWindowDays, autoUpgradeMinConversions, autoUpgradeMinRevenueMinor }`), `PATCH`/`DELETE /v1/programs/{id}/groups/{groupId}` and `POST /v1/programs/{id}/auto-upgrade-tiers`. These need `affiliates:write`; setting a rate also needs `programs:write`. `PATCH` can change the name, hold and refund settings, but not the rate or the targets.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "contests",
    aliases: ["leaderboards", "partner-contests"],
    title: "Contests and Leaderboards",
    shortTitle: "Contests",
    summary: "Run a time-boxed sales race with prizes, and show partners where they stand.",
    readingMinutes: 2,
    sections: [
      {
        id: "contests",
        heading: "Contests and leaderboards",
        paragraphs: [
          "Run a time-boxed race with prizes from **Partners** → **Contests**: pick a name, dates, what ranks partners (most sales, most revenue or most commission) and the prizes per place. Only live sales count, and voided, refunded or held sales don't.",
          "Partners see running contests (and ones that ended in the last two weeks) on their portal home, with their own place and the top 10. Other partners appear as \"Partner #2\" and so on unless you choose to show names. When a contest ends, open each winner from the standings and pay the prize as a bonus, so it goes through the ledger like any commission.",
          "Over the API: `GET`/`POST /v1/programs/{id}/contests`, `PATCH`/`DELETE /v1/programs/{id}/contests/{contestId}` and `GET /v1/programs/{id}/contests/{contestId}/standings`.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "retainers",
    aliases: ["retainer", "fixed-payments"],
    title: "Retainers (Fixed Recurring Payments)",
    shortTitle: "Retainers",
    summary: "Pay a partner a fixed amount on a schedule, for example a creator's monthly video, through the same ledger and payouts as commissions.",
    readingMinutes: 2,
    sections: [
      {
        id: "retainers",
        heading: "Retainers (fixed recurring payments)",
        paragraphs: [
          "For partners you pay a fixed amount, such as a creator's monthly video, add a retainer on the partner's **Payouts & tax** tab: the amount, how many payments, every how many months, and what it's for (the partner sees this). It needs payout rights.",
          "Each payment is added to the partner's earnings as a manual commission and paid out like any other, with exactly one payment per period even if scheduled runs overlap. The first one is made on the start date. While the partner is paused the retainer waits (missed months aren't paid later); it ends when they leave, are blocked or erase their data, and you can cancel it at any time. Partners see their retainers on the **Payouts & Invoices** tab of their portal.",
          "Over the API: `GET`/`POST /v1/affiliates/{id}/retainers` with `{ \"amountMinor\": 50000, \"payments\": 3, \"intervalMonths\": 1, \"memo\": \"…\" }` and `POST /v1/affiliates/{id}/retainers/{retainerId}/cancel`.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "onboarding-emails",
    aliases: ["getting-started-emails", "welcome-emails"],
    title: "Getting-Started Emails for New Partners",
    shortTitle: "Getting-started emails",
    summary: "Two short emails nudge newly approved partners to share their link and make a first sale.",
    readingMinutes: 1,
    sections: [
      {
        id: "onboarding-emails",
        heading: "Getting-started emails",
        paragraphs: [
          "Newly approved partners get two short emails: a reminder with their link and ideas for sharing it if it has had no visits after 3 days, and a check-in pointing to messages and the media kit if they haven't made a sale after 2 weeks. Each is sent once, partners can turn them off (\"Tips for getting started\"), and you can turn the series off per program under the application settings. Their first commission email is worded as a first-sale celebration.",
          "Self-hosted: set `OF_PUBLIC_ORIGIN` so the emails can link to your portal; without it they are not sent.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "ai-screening",
    aliases: ["application-screening", "fit-check"],
    title: "AI Fit Check for Applications",
    shortTitle: "AI fit check",
    summary: "Describe your ideal partner and get an advisory fit score for each new application.",
    readingMinutes: 2,
    sections: [
      {
        id: "ai-screening",
        heading: "AI fit check for applications",
        paragraphs: [
          "In a program's application settings, describe your ideal partner in plain language. Each new application then gets a fit score (0–100), a label and a one-line reason from Cloudflare Workers AI, shown on the applicant's page with a button to check again. It is advisory only: it never approves or rejects anyone, and what applicants write is treated as data, not instructions.",
          "Only the applicant's name, email domain, application answers and automated risk flags are sent, never their full email address. It needs a Workers AI binding named `AI` (included on OpenFiliate Cloud and in the self-hosted `cloudflare.config.ts` and `wrangler.jsonc`) and uses Workers AI credits; set `OF_AI_SCREENING_MODEL` to use another model (default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`). Over the API: `GET`/`POST /v1/affiliates/{id}/screening`.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "recruiting-page",
    aliases: ["landing-page", "program-landing-page"],
    title: "Recruiting Page",
    shortTitle: "Recruiting page",
    summary: "Publish a page above your partner sign-up form with your rewards, an earnings calculator and FAQs.",
    readingMinutes: 2,
    sections: [
      {
        id: "recruiting-page",
        heading: "Recruiting page",
        paragraphs: [
          "Each program can publish a recruiting page above its partner sign-up form: a title and introduction, the rewards (always taken from your commission settings), About and Features, an earnings calculator and FAQs. Build it under **Programs** → **Recruiting page**; **Draft with AI from my website** fills it in from your program's website for you to review (it needs the same Workers AI binding as the [AI fit check](guide:ai-screening)). Nothing is shown until you choose **Save and publish**, and everything is plain text.",
          "The earnings calculator multiplies the sales a visitor enters by your average sale and your commission rate, and says it is an estimate. Over the API: `GET`/`PUT /v1/programs/{id}/landing-page` and `POST /v1/programs/{id}/landing-page/draft`; the published page comes back as `landingPage` on `GET /portal/api/public-program`.",
          "While a program is a draft or paused, its sign-up page says that the program isn't open, and nobody can apply. People you invited still see its terms. To look at the page before you open the program, choose **Preview** next to the sign-up link under **Programs**; the preview link works for one hour.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "brand-bidding",
    aliases: ["trademark-monitoring", "brand-bidding-monitor", "ppc-monitoring"],
    title: "Brand-Bidding Monitor",
    shortTitle: "Brand-bidding monitor",
    summary: "Find partners who bid on your brand name in search ads, with a daily check and an email for each ad found.",
    readingMinutes: 2,
    sections: [
      {
        id: "brand-bidding",
        heading: "Brand-bidding monitor",
        paragraphs: [
          "Many programs forbid partners from bidding on the brand's name in search ads. Under **Programs** → **Brand-bidding monitor**, add up to 5 brand keywords and start monitoring: once a day each keyword is searched, and any paid ad whose link (or the destination inside an ad tracker's link) carries one of your partners' referral handles is recorded and emailed to you, with a link to that partner. On OpenFiliate Cloud it comes with the Scale plan.",
          "Self-hosted, it uses Google search results from DataForSEO (set `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD`, and optionally `DATAFORSEO_LOCATION_CODE`, default `2840` for the United States; searches are queued and their results are collected on a later hourly run) or, as a fallback, SerpAPI (`SERPAPI_API_KEY`). Each keyword is one search a day. Without either, the settings are saved but nothing runs. Over the API: `GET`/`PUT /v1/programs/{id}/trademark-monitoring` and `GET /v1/programs/{id}/trademark-findings`.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "fraud-review",
    aliases: ["fraud", "review-queue", "held-orders"],
    title: "Fraud Review: Held Orders",
    shortTitle: "Fraud review",
    summary: "How orders are scored, which ones wait for your review, and how to approve or reject them.",
    readingMinutes: 3,
    sections: [
      {
        id: "how-scoring-works",
        heading: "How orders are scored",
        paragraphs: [
          "Every order credited to a partner gets a risk score from 0 to 100. Below 40 it is recorded normally; from 40 to 84 it is held for your review and its commission waits; 85 or more is rejected automatically. Signals add up:",
        ],
        table: {
          headers: ["Signal", "Points"],
          rows: [
            ["The buyer's email or customer ID matches the partner's own", "100"],
            ["Sale less than 2 seconds after the click", "85"],
            ["Payout account shared with another partner", "85"],
            ["Referred from a coupon site, or the code is used far more often than links are clicked", "75"],
            ["Buyer and partner share a company email domain", "70"],
            ["The partner bids on your brand name in search ads", "70"],
            ["Buyer and partner on the same home or office network", "65"],
            ["The program forbids paid social ads (**Programs** → **Partner rules**) and the click came from one: a TikTok, X, LinkedIn, Reddit, Snapchat or Pinterest ad click id, or a paid `utm_medium` with a social `utm_source` such as Facebook or Instagram. These orders are only held for review, never rejected automatically", "60"],
          ],
        },
      },
      {
        id: "review-held-orders",
        heading: "Review held orders",
        paragraphs: [
          "Orders are also held when they come from an unsigned webhook source, or when the same customer already has an order waiting for review. On OpenFiliate Cloud, a partner banned in another workspace or a burst of traffic from one network across several workspaces raises the score too.",
          "Over the API: `GET /v1/review-queue` lists everything waiting (applications, held orders, posts, cash-out requests, deals), `GET /v1/fraud-flags` lists the flags, and `POST /v1/conversions/{id}/review` takes `{ \"decision\": \"approve\" | \"reject\", \"reason\": \"…\", \"banAffiliate\": true }` (needs `conversions:write`; banning also needs `affiliates:write`). Webhooks: `conversion.flagged`, `conversion.approved`, `conversion.rejected`.",
        ],
        steps: [
          "Go to **Orders** and filter by **Needs review**, or choose **Review N order(s)**.",
          "Open an order: **Why it was flagged** lists the signals that fired.",
          "Choose **Approve (A)** to record the commission, or **Reject (R)** to void it. Tick **When rejecting, also ban the partner** for clear fraud.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "automations",
    aliases: ["triggers", "workflows", "automation-rules"],
    title: "Automations",
    shortTitle: "Automations",
    summary: "\"When this happens, do this\" rules: give approved partners a code, post orders to Slack, notify your server and more.",
    readingMinutes: 3,
    sections: [
      {
        id: "automations",
        heading: "Create an automation",
        paragraphs: [
          "Go to **Automations** and choose **Add automation** (or **Start from a template**), pick what starts it and what it does, then **Save automation**. Templates: \"Give approved partners a promo code\", \"Notify me when an order needs review\", \"Tell partners when a commission is ready to pay\" and \"Post new orders to Slack\".",
          "On OpenFiliate Cloud the number of active automations depends on the plan (Free 0, Growth 5, Scale 25, Enterprise unlimited); self-hosted has no limit. Over the API: `GET`/`POST /v1/triggers` and `DELETE /v1/triggers/{id}` (`programs:write`; Slack and webhook actions also need `developers:write`), run history at `GET /v1/workflows/runs`.",
        ],
        bullets: [
          "**When this happens:** a partner is approved (`affiliate.approved`), an order is recorded (`conversion.created`), an order needs review (`fraud.flagged`), a commission is ready to pay (`commission.matured`), or a partner moves up a group (`affiliate.tier_upgraded`).",
          "**Do this:** give them a promo code (`provision_coupon`; the pattern must contain `{HANDLE}`), send an email (`send_email`; only to the partner, a workspace admin or an address on your landing-page domain), move them to a group (`move_group`), post to Slack (`slack_notify`), or notify your server (`fire_webhook`, a signed `POST`).",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "deals",
    aliases: ["deal-registration", "b2b-deals"],
    title: "Deal Registration (B2B)",
    shortTitle: "Deals",
    summary: "Partners register the companies they're talking to; once you approve a deal, a matching sale is credited to that partner.",
    readingMinutes: 2,
    sections: [
      {
        id: "deals",
        heading: "Register and approve deals",
        paragraphs: [
          "Active partners register a lead in their portal with the prospect's email and company name. A partner can't register their own email, an existing paying customer or a prospect that already has an open deal, and an unanswered deal expires after 90 days.",
          "Review deals under **Partners** → **Bonuses & deals** in the card listing the business deals partners registered (self-hosted: the **Business deals partners registered** card under **Partners**). **Approve** keeps the deal with the partner for the number of days you set (**Days an approved deal stays with the partner**, 7–365, default 90). While it lasts, a sale whose buyer email matches, or whose company email domain matches (free email providers excluded), is credited to that partner and the deal is marked converted.",
          "Over the API: `GET /v1/programs/{id}/deals` and `POST /v1/deals/{id}/review` with `{ \"decision\": \"approved\" | \"rejected\", \"lockDays\": 90, \"reviewerNote\": \"…\" }` (`affiliates:write`). Webhooks: `deal.registered`, `deal.approved`, `deal.rejected`.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    id: "creator-campaigns",
    aliases: ["campaigns", "briefs", "deliverables", "ugc"],
    title: "Creator Briefs and Paid Posts",
    shortTitle: "Creator briefs",
    summary: "Publish a brief, let creators join, review the posts they submit, and pay a flat fee for each approved post.",
    readingMinutes: 3,
    sections: [
      {
        id: "briefs",
        heading: "Publish a brief",
        paragraphs: [
          "Go to **Partners** → **Briefs** and fill in **New brief**: a title, the platform (TikTok, YouTube, Instagram…), what you want in the post, the flat fee per approved post, an optional extra commission rate, how many creators can join, whether they need your approval to join, and a deadline. **Publish brief** shows it on the **Sponsorship Briefs** tab of your partners' portal. On OpenFiliate Cloud, briefs need the Growth plan or higher.",
          "Over the API: `POST /v1/programs/{id}/campaigns` (`{ title, platform, briefMarkdown, flatBountyMinor, bonusRateBps, maxCreators, requiresApproval, deadlineAt }`), `PATCH /v1/campaigns/{id}` to pause or complete it, and `GET /v1/programs/{id}/campaign-applications` + `POST /v1/campaign-applications/{id}/review` for join requests.",
        ],
      },
      {
        id: "review-posts",
        heading: "Review submitted posts",
        paragraphs: [
          "Creators submit the link to their post. Under **Submitted posts**, approve it, choose **Ask for changes** (the status becomes \"Changes requested\") or reject it. Approving adds the flat fee to the creator's earnings as one commission, which waits out the normal hold before it can be paid; an approved post can't be un-approved.",
          "Over the API: `GET /v1/programs/{id}/deliverables` and `POST /v1/deliverables/{id}/review` with `{ \"decision\": \"approved\" | \"revision_requested\" | \"rejected\" }` (`affiliates:write`). Webhooks: `creator.deliverable_approved`, `creator.deliverable_revision_requested`, `creator.deliverable_rejected`.",
        ],
      },
    ],
  },
  {
    ...PARTNERS,
    // OpenFiliate Cloud only: the directory spans every workspace's Creator Passports.
    surfaces: ["cloud"],
    id: "creator-discovery",
    aliases: ["find-creators", "creator-search", "discoverable"],
    title: "Find Creators and Let Brands Find You",
    shortTitle: "Creator discovery",
    summary: "On OpenFiliate Cloud, creators can choose to list a profile from their Creator Passport, and brands can search those profiles and invite creators to a program.",
    readingMinutes: 3,
    sections: [
      {
        id: "for-creators",
        heading: "For creators: let brands find you",
        paragraphs: [
          "In your **Creator Passport**, open **Let brands find me** → **Set up my profile**. Nobody is listed until they turn this on and agree; it is off for every existing Passport. Your Passport email must be verified.",
          "Brands see only what you enter there: a name, a short bio, niches, audience regions, languages, platforms with public `https://` profile links, your audience size (marked as self-reported) and the commission types you prefer. They never see your email, legal name, payout or tax details or earnings. The brands you already work with are shown only if you turn on **Show the brands I already work with**.",
          "**Stop being listed** deletes the profile and it leaves search at once. Deleting your Passport deletes it too, with your invitations and blocks.",
        ],
        bullets: [
          "Invitations appear under **Invitations from brands**, and by email while **Email me when a brand invites me** is on (at most 3 invitation emails a day).",
          "**Accept and apply** sends your application with your Passport, so the brand's approval settings apply. The brand gets your email only then.",
          "**Decline**, **Block brand** (it can no longer find or invite you) or **Report**. **Pause all invitations** keeps you listed without new invitations.",
        ],
      },
      {
        id: "find-and-invite",
        heading: "For brands: find creators and invite them",
        paragraphs: [
          "Go to **Partners** → **Find creators**. Search by name or topic and filter by niche, audience region, platform, language, minimum audience and preferred commission type. Creators who blocked your workspace don't appear.",
          "**Invite to program** asks for one of your active programs and an optional message without links (up to 500 characters). OpenFiliate delivers it to the creator. Under **Invitations you sent** you see their name and the status; you see their email only once they apply.",
        ],
        table: {
          headers: ["Plan", "Invitations per 24 hours"],
          rows: [
            ["Free", "0 (search only)"],
            ["Growth", "25"],
            ["Scale", "100"],
            ["Enterprise", "300"],
          ],
        },
      },
      {
        id: "limits-and-api",
        heading: "Limits and the API",
        paragraphs: [
          "Over the API: `GET /v1/creators/search` (filters `q`, `niche`, `region`, `platform`, `language`, `minAudience`, `commissionType`; up to 120 searches an hour) and `POST /v1/creators/{creatorId}/invite` with a `programId` and an optional `message`. A creator who isn't listed always gets the same answer, `creator_not_found`.",
        ],
        bullets: [
          "One open invitation per creator per workspace; an invitation expires after 30 days.",
          "Searching needs `affiliates:read`; inviting needs `affiliates:write` and a live key.",
          "If creators report your invitations from three different Passports within 30 days, your workspace's invitations pause until support reviews them.",
        ],
      },
    ],
  },
];
