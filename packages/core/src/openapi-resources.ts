/**
 * Response schemas for the REST resources agents and SDK generators use most, derived from the rows
 * the API actually returns (snake_case columns inside a `data` envelope; list endpoints add
 * `hasMore` / `nextCursor` where they paginate). `tests/openapi-response-schemas.test.ts` validates
 * real responses against these, so they can't drift from the server.
 *
 * Objects list the fields an integration relies on; rows may carry more columns (additional
 * properties are allowed). Money is integer minor units; timestamps are Unix milliseconds.
 */
import { OPENAPI_INFERRED_RESPONSE_SCHEMAS } from "./openapi-inferred-responses.js";

type Schema = Record<string, unknown>;

const str = (description?: string, extra: Schema = {}): Schema => ({ type: "string", ...(description ? { description } : {}), ...extra });
const int = (description?: string, extra: Schema = {}): Schema => ({ type: "integer", ...(description ? { description } : {}), ...extra });
const bool = (description?: string): Schema => ({ type: "boolean", ...(description ? { description } : {}) });
const nullable = (s: Schema): Schema => ({ ...s, type: [s.type as string, "null"] });
const ms = (description: string): Schema => int(`${description} (Unix ms).`);
const minor = (description: string): Schema => int(`${description} (integer minor units: 4900 = $49.00).`);
const flag = (description: string): Schema => int(`${description} (1 = yes, 0 = no).`, { enum: [0, 1] });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

export const OPENAPI_RESOURCE_SCHEMAS: Record<string, Schema> = {
  Program: {
    type: "object",
    description: "A partner program. Identify it by `id` (`prg_…`) everywhere; `slug` is a display handle.",
    properties: {
      id: str("Program ID (`prg_…`).", { examples: ["prg_01JF3ZA0C4"] }),
      org_id: str("Workspace ID."),
      name: str(),
      slug: str("Display handle only."),
      status: str("`active` while partners can join and earn."),
      currency: str("ISO 4217 code commissions are booked in.", { examples: ["USD"] }),
      primary_landing_url: nullable(str("Where partner links send buyers by default.")),
      cookie_window_days: int("Attribution window for clicks."),
      hold_window_days: int("Days a commission is held before it becomes payable."),
      min_payout_minor: minor("Smallest payable balance paid out"),
      auto_approve_affiliates: flag("New partner applications are approved automatically"),
      attribution_model: str(undefined, { examples: ["last_touch"] }),
      coupon_vs_click_priority: str("Which wins when a sale has both a code and a click.", { examples: ["coupon_wins"] }),
      commission_basis: str(undefined, { examples: ["net_proceeds"] }),
      mlm_enabled: flag("Second-tier commissions are on"),
      site_links_only: flag("Partners share only links to your own site; short links are off"),
      created_at: ms("Created"),
      updated_at: ms("Last changed"),
    },
    required: ["id", "org_id", "name", "slug", "status", "currency", "created_at"],
  },
  Affiliate: {
    type: "object",
    description: "A partner (affiliate or creator) in one program.",
    properties: {
      id: str("Partner ID (`aff_…`)."),
      org_id: str(),
      program_id: str(),
      env_mode: str(undefined, { enum: ["live", "test"] }),
      group_id: nullable(str("Partner group (commission tier).")),
      referral_handle: str("Used in links (`?ref=`) and default codes."),
      email: str(),
      display_name: str(),
      status: str("For example `pending`, `active`, `paused`, `rejected`."),
      payout_method_type: nullable(str()),
      preferred_locale: nullable(str()),
      created_at: ms("Joined"),
      approved_at: nullable(ms("Approved")),
      has_payout_details: bool("The partner saved where to be paid (details themselves are never returned)."),
      has_2fa: bool("The partner turned on two-factor sign-in."),
      activity: str("How far the partner got: `none` (nobody has opened their link yet), `clicks` (visits but no sale) or `sales`. In list and single-partner reads.", { enum: ["none", "clicks", "sales"] }),
      default_link_slug: nullable(str("Slug of the short link this partner shares by default (null without one). It can differ from the handle when that slug was taken. In list and single-partner reads.")),
      pending_minor: minor("Balance still in its hold window (list responses)"),
      payable_minor: minor("Balance ready to pay (list responses)"),
      locked_minor: minor("Balance in a payout that is running (list responses)"),
      lifetime_paid_minor: minor("Paid out so far (list responses)"),
    },
    required: ["id", "program_id", "referral_handle", "email", "display_name", "status", "created_at"],
  },
  Coupon: {
    type: "object",
    description: "A partner promo code.",
    properties: {
      id: str("Code ID (`cpn_…`)."),
      program_id: str(),
      env_mode: str(undefined, { enum: ["live", "test"] }),
      affiliate_id: nullable(str("The partner credited when the code is used.")),
      code: str(),
      status: str("For example `active`, `rotated_leaked`, `disabled`."),
      buyer_discount_label: nullable(str("What the buyer gets, as shown to partners.")),
      commission_override_bps: nullable(int("Commission for sales with this code, in basis points (2000 = 20%).")),
      max_redemptions: nullable(int()),
      redeemed_count: int(),
      new_customers_only: flag("Only first purchases count"),
      expires_at: nullable(ms("Stops working")),
      created_at: ms("Created"),
    },
    required: ["id", "program_id", "code", "status", "created_at"],
  },
  ShortLink: {
    type: "object",
    description: "A partner short link (`go.…/<short_slug>`).",
    properties: {
      id: str("Link ID (`lnk_…`)."),
      program_id: str(),
      affiliate_id: str(),
      short_slug: str(),
      destination_url: str(),
      link_mode: str(undefined, { examples: ["direct", "safelink"] }),
      clicks_count: int("Clicks so far (list responses)."),
      created_at: ms("Created"),
    },
    required: ["id", "program_id", "affiliate_id", "short_slug", "destination_url", "created_at"],
  },
  Conversion: {
    type: "object",
    description: "A sale, renewal or lead recorded for a program.",
    properties: {
      id: str("Conversion ID (`cnv_…`)."),
      program_id: str(),
      env_mode: str(undefined, { enum: ["live", "test"] }),
      external_event_id: str("Your idempotency key for this event."),
      external_order_id: str("Your order or invoice id."),
      customer_id: nullable(str("OpenFiliate customer ID.")),
      affiliate_id: nullable(str("Partner credited, or null when unattributed.")),
      coupon_id: nullable(str()),
      channel: str(undefined, { examples: ["web", "ios", "android", "api"] }),
      event_kind: str(undefined, { examples: ["initial", "renewal", "one_time", "lead"] }),
      original_currency: str(),
      original_gross_minor: minor("Gross amount in the original currency"),
      base_currency: str("The program's currency."),
      gross_amount_minor: minor("Gross amount in the program's currency"),
      net_basis_amount_minor: minor("Amount commissions are calculated on"),
      refunded_amount_minor: minor("Refunded so far"),
      status: str("For example `pending`, `approved`, `held`, `rejected`, `refunded`."),
      risk_score: int("Fraud score 0-100."),
      matures_at: nullable(ms("Commission becomes payable")),
      partner_name: nullable(str("The partner's name.")),
      partner_handle: nullable(str("The partner's referral handle.")),
      attribution_method: nullable(
        str("How the customer was credited to the partner. `partner_name`: the order was sent with the partner's handle, without a click.", {
          enum: ["link_click", "partner_name", "web_coupon", "mobile_coupon", "apple_offer_code", "manual_api", "deal_registration", null],
        }),
      ),
      created_at: ms("Recorded"),
    },
    required: ["id", "program_id", "external_order_id", "gross_amount_minor", "base_currency", "status", "created_at"],
  },
  Commission: {
    type: "object",
    description: "What one partner earns from one conversion or bonus.",
    properties: {
      id: str("Commission ID."),
      program_id: str(),
      env_mode: str(undefined, { enum: ["live", "test"] }),
      conversion_id: nullable(str()),
      bonus_id: nullable(str()),
      affiliate_id: str(),
      commission_tier: int("1 = direct partner, 2 = second tier."),
      currency: str(),
      amount_minor: minor("Current amount (after refunds)"),
      original_amount_minor: minor("Amount when first booked"),
      status: str("For example `pending`, `payable`, `paid`, `reversed`."),
      partner_name: nullable(str("The partner's name.")),
      partner_handle: nullable(str("The partner's referral handle.")),
      external_order_id: nullable(str("Order number of the sale it was earned on.")),
      reversal_code: nullable(
        str("Why it was reduced or cancelled.", { enum: ["refund", "chargeback", "rejected", "partner_removed", "bonus_lost", "reassigned", null] }),
      ),
      reversal_note: nullable(str("The reason a person wrote when rejecting it. The partner sees it.")),
      payout_item_id: nullable(str("Payout that paid it.")),
      matures_at: nullable(ms("Becomes payable")),
      created_at: ms("Booked"),
    },
    required: ["id", "program_id", "affiliate_id", "currency", "amount_minor", "status", "created_at"],
  },
  Customer: {
    type: "object",
    description: "A buyer attributed (or not) to a partner. Personal data is stored hashed.",
    properties: {
      id: str("Customer ID."),
      program_id: str(),
      env_mode: str(undefined, { enum: ["live", "test"] }),
      external_id: str("Your id for the buyer."),
      affiliate_id: nullable(str("Partner credited for this customer.")),
      attribution_method: nullable(str(undefined, { examples: ["click", "coupon", "manual"] })),
      subscription_status: nullable(str()),
      paid_invoice_count: int(),
      total_net_revenue_minor: minor("Net revenue so far"),
      total_commission_minor: minor("Commission so far"),
      created_at: ms("First seen"),
    },
    required: ["id", "program_id", "external_id", "created_at"],
  },
  WebhookEndpoint: {
    type: "object",
    description: "An endpoint OpenFiliate sends signed events to. The signing secret is shown only when it is created or rotated.",
    properties: {
      id: str("Endpoint ID (`whk_…`)."),
      program_id: nullable(str("Limits the endpoint to one program; null = all.")),
      env_mode: str(undefined, { enum: ["live", "test"] }),
      url: str(),
      signature_format: str(undefined, { examples: ["openfiliate_v1"] }),
      subscribed_events_json: str("JSON array of event types; `[\"*\"]` = all."),
      status: str("`active`, or `paused` after repeated failures."),
      consecutive_failures: int(),
      created_at: ms("Created"),
    },
    required: ["id", "url", "status", "created_at"],
  },
  CommissionRule: {
    type: "object",
    description: "How much partners earn: the program default, or an override for a group, partner, SKU or country.",
    properties: {
      id: str(),
      program_id: str(),
      scope_type: str(undefined, { examples: ["program_default", "group", "affiliate", "sku"] }),
      scope_target_id: nullable(str()),
      priority: int("Higher wins when several rules match."),
      calc_type: str(undefined, { examples: ["percentage", "flat"] }),
      initial_rate_bps: nullable(int("Rate on the first payment, basis points (2000 = 20%).")),
      renewal_rate_bps: nullable(int("Rate on renewals, basis points.")),
      flat_amount_minor: nullable(minor("Flat amount per sale")),
      recurrence_mode: nullable(str()),
      max_recurring_payments: nullable(int()),
      max_recurring_days: nullable(int()),
      later_rate_bps: nullable(int("Rate that applies `later_rate_after_days` after the customer's first payment.")),
      later_rate_after_days: nullable(int()),
      min_customer_revenue_minor: nullable(minor("Total the customer must have paid before commission starts")),
      max_commission_per_partner_minor: nullable(minor("Most one partner can earn in total from sales")),
      active: flag("Rule is in use"),
      created_at: ms("Created"),
    },
    required: ["id", "program_id", "scope_type", "calc_type", "created_at"],
  },
  PartnerGroup: {
    type: "object",
    description: "A group (tier) of partners with its own commission rules and hold window.",
    properties: {
      id: str("Group ID (`grp_…`)."),
      program_id: str(),
      name: str(),
      is_default: flag("New partners join this group"),
      auto_upgrade_min_conversions: nullable(int()),
      auto_upgrade_min_revenue_minor: nullable(minor("Revenue that promotes a partner to this group")),
      hold_window_days: nullable(int("Overrides the program's hold window.")),
      created_at: ms("Created"),
    },
    required: ["id", "program_id", "name", "is_default", "created_at"],
  },
};

const one = (schemaName: string): Schema => ({ type: "object", properties: { data: ref(schemaName) }, required: ["data"] });
const list = (schemaName: string, paginated: boolean): Schema => ({
  type: "object",
  properties: {
    data: { type: "array", items: ref(schemaName) },
    ...(paginated
      ? {
          hasMore: bool("More results after this page."),
          nextCursor: nullable(str("Pass as `cursor` to get the next page.")),
        }
      : {}),
  },
  required: paginated ? ["data", "hasMore", "nextCursor"] : ["data"],
});

/** 2xx response body per operation (`METHOD path` as in the OpenAPI document). */
export const OPENAPI_RESPONSE_SCHEMAS: Record<string, { status: "200" | "201"; schema: Schema }> = {
  "GET /v1/programs": { status: "200", schema: list("Program", false) },
  "POST /v1/programs": {
    status: "201",
    schema: {
      type: "object",
      properties: {
        data: ref("Program"),
        defaultGroupId: str("The program's default partner group."),
        defaultRuleId: str("The program's default commission rule."),
        keys: { type: "object", description: "The program's publishable keys (`of_pk_…`), safe for browsers and apps." },
        features: {
          type: "object",
          description: "What the program has switched on. Each is off unless the request or its template asked for it.",
          properties: {
            buyerDiscount: { type: "object", properties: { enabled: { type: "boolean" }, label: { type: "string" }, percent: { type: "integer" } } },
            automaticCoupons: { type: "object", properties: { enabled: { type: "boolean" }, codeTemplate: { type: "string" } } },
            partnerLevels: { type: "integer", description: "1, or 2 when partners also earn from partners they recruit." },
          },
        },
      },
      required: ["data"],
    },
  },
  "GET /v1/programs/{id}": { status: "200", schema: one("Program") },
  "PATCH /v1/programs/{id}": { status: "200", schema: one("Program") },
  "GET /v1/affiliates": { status: "200", schema: list("Affiliate", true) },
  "POST /v1/affiliates": {
    status: "201",
    schema: {
      type: "object",
      properties: {
        data: ref("Affiliate"),
        autoCoupon: { type: ["object", "null"], description: "The code created for the partner from the program's template, if any." },
        defaultLinkSlug: nullable(str("The partner's default short link slug.")),
      },
      required: ["data"],
    },
  },
  "PATCH /v1/affiliates/{id}": { status: "200", schema: one("Affiliate") },
  "GET /v1/coupons": { status: "200", schema: list("Coupon", true) },
  "GET /v1/links": { status: "200", schema: list("ShortLink", true) },
  "POST /v1/links": { status: "201", schema: one("ShortLink") },
  "GET /v1/conversions": { status: "200", schema: list("Conversion", true) },
  "POST /v1/conversions": {
    status: "201",
    schema: {
      type: "object",
      properties: {
        attributed: bool("A partner was credited."),
        conversion: ref("Conversion"),
        commissions: { type: "array", items: ref("Commission"), description: "Commissions booked for this sale (empty when unattributed)." },
        riskScore: int("Fraud score 0-100; high scores are held for review."),
      },
      required: ["attributed", "conversion", "commissions"],
    },
  },
  "GET /v1/commissions": { status: "200", schema: list("Commission", true) },
  "GET /v1/customers": { status: "200", schema: list("Customer", true) },
  "POST /v1/customers": {
    status: "201",
    schema: {
      type: "object",
      properties: {
        attributed: bool("The customer is linked to a partner."),
        customer: ref("Customer"),
        previousAffiliateId: nullable(str("Partner the customer was linked to before, if this changed it.")),
        transferredPendingCount: int("Pending commissions moved to the new partner."),
      },
      required: ["attributed", "customer"],
    },
  },
  "GET /v1/webhooks": { status: "200", schema: list("WebhookEndpoint", false) },
  "POST /v1/webhooks": {
    status: "201",
    schema: {
      type: "object",
      properties: {
        id: str("Endpoint ID (`whk_…`)."),
        url: str(),
        signingSecret: str("Shown once: store it to verify `OpenFiliate-Signature`. Rotate with POST /v1/webhooks/{id}/rotate-secret."),
        signatureFormat: str(),
        subscribedEvents: { type: "array", items: str() },
      },
      required: ["id", "url", "signingSecret"],
    },
  },
  "GET /v1/programs/{id}/commission-rules": { status: "200", schema: list("CommissionRule", false) },
  "GET /v1/programs/{id}/groups": { status: "200", schema: list("PartnerGroup", false) },
  "GET /v1/setup-status": {
    status: "200",
    schema: {
      type: "object",
      properties: {
        data: {
          type: "object",
          properties: {
            programId: nullable(str()),
            steps: {
              type: "array",
              items: { type: "object", properties: { id: str(), done: bool(), next: nullable(str("What to do to finish this step.")) }, required: ["id", "done"] },
            },
            doneCount: int(),
            totalSteps: int(),
          },
          required: ["steps", "doneCount", "totalSteps"],
        },
      },
      required: ["data"],
    },
  },
};

const row = (description: string): Schema => ({ type: "object", description, properties: { data: { type: "object", description: "The updated record." } }, required: ["data"] });

/** Operations no test reaches with a 2xx, described from their handlers. */
const HANDWRITTEN_EXTRA: Record<string, { status: "200" | "201"; schema: Schema }> = {
  "POST /v1/campaign-applications/{id}/review": { status: "200", schema: { type: "object", properties: { id: str(), status: str("The decision now on the application.") }, required: ["id", "status"] } },
  "POST /v1/deliverables/{id}/review": { status: "200", schema: row("The deliverable after the review.") },
  "POST /v1/deals/{id}/review": { status: "200", schema: row("The deal registration after the review.") },
  "POST /v1/webhooks/deliveries/{id}/replay": { status: "200", schema: row("The delivery attempt made by the replay.") },
  "DELETE /v1/team/invitations/{tokenHash}": { status: "200", schema: { type: "object", properties: { revoked: bool(), tokenHash: str() }, required: ["revoked", "tokenHash"] } },
  "DELETE /v1/mcp": { status: "200", schema: { type: "object", properties: { terminated: bool(), sessionId: nullable(str()) }, required: ["terminated"] } },
  "GET /v1/mcp/server-card": {
    status: "200",
    schema: {
      type: "object",
      description: "SEP-2127 server card (`application/mcp-server-card+json`).",
      properties: { $schema: str(), name: str("Reverse-DNS server name."), version: str(), title: str(), description: str(), remotes: { type: "array", items: { type: "object", properties: { type: str(), url: str(), supportedProtocolVersions: { type: "array", items: str() } } } } },
      required: ["$schema", "name", "version", "description"],
    },
  },
  "POST /portal/api/contracts/{contractId}/accept": {
    status: "200",
    schema: { type: "object", properties: { accepted: bool(), contractId: str(), version: int(), contentSha256Hex: str("Hash of the text the partner accepted."), acceptedAt: ms("Accepted") }, required: ["accepted", "contractId"] },
  },
  "POST /portal/api/payouts/stripe-connect/linked-account/reject": { status: "200", schema: { type: "object", properties: { data: { type: "object", properties: { rejected: bool() } } }, required: ["data"] } },
};

/** Downloads: described by content type rather than a JSON schema. */
const FILE_RESPONSES: Record<string, { contentType: string; description: string }> = {
  "GET /v1/payout-batches/{id}/export.csv": { contentType: "text/csv", description: "Payout file (one row per partner payment)." },
  "GET /v1/programs/{id}/tax-1099/export.csv": { contentType: "text/csv", description: "1099-NEC data, one row per recipient." },
  "GET /v1/programs/{id}/tax-dac7/export.csv": { contentType: "text/csv", description: "EU DAC7 seller data, one row per seller." },
  "GET /v1/analytics/reports/{report}/export.csv": { contentType: "text/csv", description: "The report's rows." },
  "GET /v1/audit-logs/export": { contentType: "text/csv", description: "Audit log as CSV, or NDJSON with `format=ndjson`; the `X-OpenFiliate-Audit-SHA256` header carries the digest." },
  "GET /v1/creatives/{id}/file": { contentType: "application/octet-stream", description: "The creative file, with its own media type." },
};

/**
 * Adds the resource schemas to `components.schemas` and a response body schema to each listed
 * operation that doesn't describe one yet. Operations with their own schema are left alone.
 */
export function withResourceResponseSchemas(spec: Record<string, unknown>, opts: { inferred?: boolean } = {}): void {
  const components = ((spec.components ??= {}) as Record<string, Record<string, unknown>>);
  components.schemas = { ...(components.schemas ?? {}), ...OPENAPI_RESOURCE_SCHEMAS };
  const paths = (spec.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
  // Hand-written first; then schemas inferred from recorded responses fill operations still without one.
  for (const [key, { contentType, description }] of Object.entries(FILE_RESPONSES)) {
    const [method, path] = key.split(" ") as [string, string];
    const op = paths[path]?.[method.toLowerCase()];
    if (!op) continue;
    const responses = ((op.responses ??= {}) as Record<string, Record<string, unknown>>);
    const target = (responses["200"] ??= { description });
    const content = (target.content ?? {}) as Record<string, unknown>;
    if (Object.keys(content).length === 0) target.content = { [contentType]: { schema: { type: "string", ...(contentType === "application/octet-stream" ? { format: "binary" } : {}) } } };
  }
  const entries = [
    ...Object.entries(OPENAPI_RESPONSE_SCHEMAS),
    ...Object.entries(HANDWRITTEN_EXTRA),
    ...(opts.inferred === false ? [] : Object.entries(OPENAPI_INFERRED_RESPONSE_SCHEMAS)),
  ] as Array<[string, { status: string; schema: Schema }]>;
  for (const [key, { status, schema }] of entries) {
    const [method, path] = key.split(" ") as [string, string];
    const op = paths[path]?.[method.toLowerCase()];
    if (!op) continue;
    const responses = ((op.responses ??= {}) as Record<string, Record<string, unknown>>);
    const existing = responses[status] ?? (status === "200" || status === "201" ? responses[status === "201" ? "200" : "201"] : undefined);
    const target = existing ?? { description: "Success" };
    const content = (target.content ?? {}) as Record<string, Record<string, unknown>>;
    if (content["application/json"]?.schema) continue;
    target.content = { ...content, "application/json": { ...(content["application/json"] ?? {}), schema } };
    if (!existing) responses[status] = target;
  }
}
