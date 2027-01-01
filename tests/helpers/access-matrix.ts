/**
 * Shared engine for the route access-control matrix (tests/r41-access-matrix.test.ts here, and the
 * Cloud cell-worker matrix in openfiliate-cloud). Seeds two workspaces through the API, logs every
 * write to a tenant table with SQLite triggers, and calls every classified route with the victim's
 * ids under several identities. See tests/fixtures/oss-route-access.json for the classification.
 */
import { DatabaseSync } from "node:sqlite";

export type RouteClass = "public" | "partner" | "merchant" | "admin";
export interface RouteSpec {
  class: RouteClass;
  reason?: string;
  webhook?: boolean;
  /** Values for path parameters that are not object ids (an action or report name); each is probed. */
  paramValues?: Record<string, string[]>;
  /** Probe-specific exceptions, each with the reason it is not a hole. */
  allow?: Partial<Record<ProbeName, string>>;
  /**
   * The route's normal 2xx output reflects ids the caller itself sent (its own request / audit
   * history, per-id results of a bulk call). Its leak check runs in the clean pre-pass instead.
   */
  echo?: string;
}
export type ProbeName =
  | "noAuth"
  | "crossOrgOwner"
  | "crossOrgKey"
  | "partnerOnMerchant"
  | "viewerMutation"
  | "restrictedKey"
  | "testKeyMoney"
  | "portalCross"
  | "merchantOnPortal"
  | "webhookUnsigned"
  | "denyIdentity"
  /** Exception to "a foreign id in the path is answered 4xx" (e.g. the parameter is not an object id). */
  | "foreignIdStatus"
  /** Exception to "a test-mode key naming a live object is refused" (mutations are still checked). */
  | "testKeyLiveObject";


export function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database,
  };
}

export function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return {
    storage: {
      setAlarm: async () => {},
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return empty;
          }
          const stmt = sq.prepare(trimmed);
          if (isSelect) {
            const rows = stmt.all(...norm) as Array<Record<string, unknown>>;
            return {
              toArray: () => rows,
              one: () => {
                if (rows.length === 0) throw new Error("Expected one row");
                return rows[0];
              },
              [Symbol.iterator]: () => rows[Symbol.iterator](),
            };
          }
          stmt.run(...norm);
          return empty;
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

/** One Durable Object instance per name, as in production (the ledger DO pins itself to one program). */
export function doNamespace(make: () => unknown) {
  const byName = new Map<string, unknown>();
  const stubFor = (n: string) => {
    if (!byName.has(n)) byName.set(n, make());
    return byName.get(n);
  };
  return {
    idFromName: (n: string) => ({ toString: () => n, name: n }),
    get: (id: { name?: string; toString: () => string }) => stubFor(id.name ?? id.toString()),
    getByName: (n: string) => stubFor(n),
  } as never;
}

export type Headers = Record<string, string>;
export interface Workspace {
  org: string;
  tag: string;
  owner: Headers;
  viewer: Headers;
  partner: Headers;
  fullKey: Headers;
  restrictedKey: Headers;
  testKey: Headers;
  /** ids keyed by entity kind; `*2` entities live in the second program. */
  ids: Record<string, string>;
}

export const json = (token: string): Headers => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });

export type Call = (
  path: string,
  init?: { method?: string; headers?: Headers; body?: unknown; rawBody?: string },
) => Promise<{ status: number; text: string; json: Record<string, any> }>;

/**
 * Seeds one workspace through the API as its owner: two programs, partners (one sibling in the
 * same program), coupons, links, conversions, webhooks, connectors, rules, groups, bonuses,
 * campaigns, contracts, invitations, triggers, announcements, creatives, three secret keys (full,
 * restricted to program 1, test mode), plus money / review objects inserted directly.
 */
export async function seedWorkspace(
  io: { call: Call; sq: DatabaseSync; now: number },
  ident: { org: string; tag: string; owner: Headers; viewer: Headers; viewerUserId: string; portalToken: (affiliateId: string, programId: string) => Promise<Headers> },
): Promise<Workspace> {
  const { call, sq, now } = io;
const must = async (label: string, p: Promise<{ status: number; json: Record<string, any>; text: string }>) => {
  const r = await p;
  if (r.status >= 300) throw new Error(`seed ${label} failed: ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
const idOf = (j: Record<string, any>) => String(j.data?.id ?? j.id ?? j.data?.key_id ?? j.keyId ?? "");

const { org, tag, owner, viewer } = ident;
{
  const ids: Record<string, string> = { viewerUser: ident.viewerUserId };
  const post = (label: string, path: string, body: unknown) => must(label, call(path, { headers: owner, body }));
  const prog = await post("program", "/v1/programs", { name: `${tag} Main`, primaryLandingUrl: `https://${tag}.example.com`, holdWindowDays: 0, minPayoutMinor: 100 });
  ids.program = idOf(prog);
  ids.programSlug = String(prog.data?.slug ?? prog.slug ?? "");
  const prog2 = await post("program2", "/v1/programs", { name: `${tag} Second`, primaryLandingUrl: `https://${tag}2.example.com` });
  ids.program2 = idOf(prog2);
  for (const [k, prg, handle] of [
    ["affiliate", ids.program, `${tag}ann`],
    ["sibling", ids.program, `${tag}sib`],
    ["affiliate2", ids.program2, `${tag}two`],
  ] as const) {
    const a = await post(k, "/v1/affiliates", { programId: prg, email: `${handle}@${tag}.test`, displayName: `${tag} ${k}`, referralHandle: handle, status: "active" });
    ids[k] = idOf(a);
    ids[`${k}Handle`] = handle;
  }
  ids.coupon = idOf(await post("coupon", "/v1/coupons", { programId: ids.program, affiliateId: ids.affiliate, code: `${tag.toUpperCase()}ANN5` }));
  ids.couponCode = `${tag.toUpperCase()}ANN5`;
  ids.couponCode2 = `${tag.toUpperCase()}TWO5`;
  ids.__org = org;
  ids.coupon2 = idOf(await post("coupon2", "/v1/coupons", { programId: ids.program2, affiliateId: ids.affiliate2, code: `${tag.toUpperCase()}TWO5` }));
  ids.siblingCoupon = idOf(await post("coupon3", "/v1/coupons", { programId: ids.program, affiliateId: ids.sibling, code: `${tag.toUpperCase()}SIB5` }));
  ids.link = idOf(await post("link", "/v1/links", { programId: ids.program, affiliateId: ids.affiliate, destinationUrl: `https://${tag}.example.com/a`, shortSlug: `${tag}-ann` }));
  ids.link2 = idOf(await post("link2", "/v1/links", { programId: ids.program2, affiliateId: ids.affiliate2, destinationUrl: `https://${tag}2.example.com/a`, shortSlug: `${tag}-two` }));
  ids.siblingLink = idOf(await post("link3", "/v1/links", { programId: ids.program, affiliateId: ids.sibling, destinationUrl: `https://${tag}.example.com/s`, shortSlug: `${tag}-sib` }));
  for (const [k, prg, handle] of [
    ["conversion", ids.program, `${tag}ann`],
    ["conversion2", ids.program2, `${tag}two`],
    ["siblingConversion", ids.program, `${tag}sib`],
  ] as const) {
    const cv = await post(k, "/v1/conversions", {
      programId: prg,
      externalOrderId: `${tag}-${k}`,
      customerExternalId: `${tag}-cust-${k}`,
      amountMinor: 50_000,
      currency: "USD",
      referralHandle: handle,
      eventKind: "one_time",
    });
    ids[k] = String(cv.data?.id ?? cv.conversion?.id ?? cv.id ?? "");
  }
  const custRow = sq.prepare("SELECT id FROM customers WHERE org_id = ? AND program_id = ? ORDER BY created_at LIMIT 1").get(org, ids.program) as { id: string };
  ids.customer = custRow.id;
  const cust2 = sq.prepare("SELECT id FROM customers WHERE org_id = ? AND program_id = ? LIMIT 1").get(org, ids.program2) as { id: string };
  ids.customer2 = cust2.id;
  for (const [k, prg] of [["click", ids.program], ["click2", ids.program2]] as const) {
    ids[k] = (sq.prepare("SELECT id FROM attributed_clicks WHERE org_id = ? AND program_id = ? ORDER BY clicked_at, id LIMIT 1").get(org, prg!) as { id: string }).id;
  }
  for (const [k, conv] of [
    ["commission", ids.conversion],
    ["commission2", ids.conversion2],
    ["siblingCommission", ids.siblingConversion],
  ] as const) {
    const com = sq.prepare("SELECT id FROM commissions WHERE org_id = ? AND conversion_id = ? ORDER BY created_at LIMIT 1").get(org, conv!) as { id: string } | undefined;
    if (com) ids[k] = com.id;
  }
  const wh = await post("webhook", "/v1/webhooks", { url: `https://hooks.example.com/${tag}`, subscribedEvents: ["*"], programId: ids.program });
  ids.webhook = idOf(wh);
  const wh2 = await post("webhook2", "/v1/webhooks", { url: `https://hooks.example.com/${tag}2`, subscribedEvents: ["*"], programId: ids.program2 });
  ids.webhook2 = idOf(wh2);
  const conn = await post("connector", "/v1/connectors", { programId: ids.program, provider: "custom", webhookSecret: `whsec_${tag}_connector_secret_value` });
  ids.connector = idOf(conn);
  const connRow = sq.prepare("SELECT id, inbound_webhook_token FROM billing_connectors WHERE org_id = ? LIMIT 1").get(org) as { id: string; inbound_webhook_token: string };
  ids.connector = connRow.id;
  ids.ingestToken = connRow.inbound_webhook_token;
  const conn2 = await post("connector2", "/v1/connectors", { programId: ids.program2, provider: "custom", webhookSecret: `whsec_${tag}_connector2_secret_val` });
  ids.connector2 = idOf(conn2) || (sq.prepare("SELECT id FROM billing_connectors WHERE org_id = ? AND program_id = ?").get(org, ids.program2) as { id: string }).id;
  ids.webhookSource = idOf(await post("webhookSource", "/v1/webhook-sources", { programId: ids.program, preset: "creem", secret: `creem_${tag}_secret` }));
  ids.webhookSource2 = idOf(await post("webhookSource2", "/v1/webhook-sources", { programId: ids.program2, preset: "creem", secret: `creem_${tag}_secret2` }));
  for (const [k, prg, con] of [["billingEvent", ids.program, ids.connector], ["billingEvent2", ids.program2, ids.connector2]] as const) {
    ids[k] = `evt_${tag}_${k}`;
    sq.prepare(
      `INSERT INTO billing_events (id, org_id, program_id, connector_id, env_mode, provider, kind, external_event_id, external_order_id, outcome, reason, event_json, received_at, updated_at)
       VALUES (?, ?, ?, ?, 'live', 'revenuecat', 'payment_succeeded', ?, ?, 'refused', 'program_inactive', ?, ?, ?)`,
    ).run(ids[k], org, prg, con!, `${tag}-${k}`, `${tag}-${k}-order`, JSON.stringify({ kind: "payment_succeeded", provider: "revenuecat", envMode: "live", externalEventId: `${tag}-${k}`, externalOrderId: `${tag}-${k}-order`, customerExternalId: `${tag}-buyer`, channel: "ios", eventKind: "initial", currency: "USD", grossAmountMinor: 500, timestampMs: now }), now, now);
  }
  ids.rule = idOf(await post("rule", `/v1/programs/${ids.program}/commission-rules`, { scopeType: "program_default", calcType: "percentage", initialRateBps: 1500 }));
  ids.group = idOf(await post("group", `/v1/programs/${ids.program}/groups`, { name: `${tag} VIP`, rateBps: 2000 }));
  ids.bonus = idOf(await post("bonus", `/v1/programs/${ids.program}/bonuses`, { name: `${tag} bonus`, metric: "conversions_count", thresholdValue: 10, bonusAmountMinor: 1000 }));
  ids.campaign = idOf(await post("campaign", `/v1/programs/${ids.program}/campaigns`, { title: `${tag} campaign`, platform: "any", flatBountyMinor: 0 }));
  ids.campaign2 = idOf(await post("campaign2", `/v1/programs/${ids.program2}/campaigns`, { title: `${tag} campaign2`, platform: "any" }));
  const contract = await call(`/v1/programs/${ids.program}/contracts`, { headers: owner, body: { title: `${tag} terms`, bodyMarkdown: "Terms." } });
  ids.contract = idOf(contract.json) || String(contract.json.data?.contractId ?? contract.json.contractId ?? "");
  if (!ids.contract) {
    ids.contract = `pcon_${tag}`;
    sq.prepare(
      "INSERT INTO partner_contracts (id, org_id, program_id, title, body_markdown, created_at, updated_at) VALUES (?, ?, ?, ?, 'Terms.', ?, ?)",
    ).run(ids.contract, org, ids.program, `${tag} terms`, now, now);
  }
  const inv = await post("invitation", `/v1/programs/${ids.program}/invitations`, { email: `${tag}invitee@${tag}.test`, displayName: `${tag} invitee` });
  ids.invitation = idOf(inv) || String(inv.data?.invitationId ?? "");
  ids.invitationToken = String(inv.data?.token ?? inv.token ?? inv.data?.inviteToken ?? "tok_missing");
  ids.trigger = idOf(
    await post("trigger", "/v1/triggers", { programId: ids.program, name: `${tag} trig`, eventType: "conversion.created", actionType: "send_email", actionConfig: { template: "x" } }),
  );
  ids.announcement = idOf(await post("announcement", "/v1/announcements", { programId: ids.program, title: `${tag} news`, bodyMarkdown: "hello" }));
  ids.creative = idOf(await post("creative", "/v1/creatives", { programId: ids.program, assetType: "swipe_copy", title: `${tag} copy`, contentTemplate: "Buy" }));
  ids.creative2 = idOf(await post("creative2", "/v1/creatives", { programId: ids.program2, assetType: "swipe_copy", title: `${tag} copy2`, contentTemplate: "Buy" }));
  const fullKey = await post("fullKey", "/v1/api-keys", { keyType: "secret", name: `${tag} full` });
  const restricted = await post("restrictedKey", "/v1/api-keys", { keyType: "secret", name: `${tag} p1`, programId: ids.program });
  const testKey = await post("testKey", "/v1/api-keys", { keyType: "secret", name: `${tag} test`, envMode: "test" });
  const secretOf = (j: Record<string, any>) => String(j.data?.secret ?? j.secret ?? j.data?.key ?? j.key ?? j.data?.secretKey ?? "");
  ids.apiKey = String(fullKey.data?.keyId ?? fullKey.data?.key_id ?? fullKey.keyId ?? fullKey.data?.id ?? "");
  ids.restrictedApiKey = String(restricted.data?.keyId ?? restricted.data?.key_id ?? restricted.keyId ?? restricted.data?.id ?? "");
  const ti = `tih_${tag}`;
  sq.prepare("INSERT INTO team_invitations (token_hash, org_id, email, role, created_at, expires_at) VALUES (?, ?, ?, 'viewer', ?, ?)").run(
    ti,
    org,
    `${tag}teammate@${tag}.test`,
    now,
    now + 86_400_000,
  );
  ids.teamInvite = ti;

  // Money and review objects inserted directly (their creation paths need real balances / providers).
  const ins = (sql: string, ...args: unknown[]) => sq.prepare(sql).run(...(args as never[]));
  for (const [suffix, prg, aff] of [
    ["", ids.program, ids.affiliate],
    ["2", ids.program2, ids.affiliate2],
    ["Sibling", ids.program, ids.sibling],
  ] as const) {
    const key = (k: string) => (suffix === "Sibling" ? `sibling${k[0]!.toUpperCase()}${k.slice(1)}` : `${k}${suffix}`);
    ids[key("payoutBatch")] = `pb_${tag}${suffix}`;
    ids[key("payoutItem")] = `pi_${tag}${suffix}`;
    ids[key("payoutRequest")] = `pr_${tag}${suffix}`;
    ids[key("deal")] = `deal_${tag}${suffix}`;
    ids[key("deliverable")] = `dlv_${tag}${suffix}`;
    ids[key("application")] = `capp_${tag}${suffix}`;
    ids[key("fraudFlag")] = `ff_${tag}${suffix}`;
    ids[key("platformImport")] = `imp_${tag}${suffix}`;
    ins(
      "INSERT INTO platform_import_jobs (id, org_id, program_id, env_mode, source, status, created_at, updated_at) VALUES (?, ?, ?, 'live', 'dub', 'queued', ?, ?)",
      ids[key("platformImport")],
      org,
      prg,
      now,
      now,
    );
    const camp = prg === ids.program ? ids.campaign : ids.campaign2;
    ins(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, ?, ?, 'live', 'USD', 'self_managed_api', 'processing', 1, 1000, ?)",
      ids[key("payoutBatch")],
      org,
      prg,
      now,
    );
    ins(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES (?, ?, ?, ?, 'USD', 1000, 'paypal', 'sent', ?)",
      ids[key("payoutItem")],
      org,
      ids[key("payoutBatch")],
      aff,
      now,
    );
    ins(
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, status, invoice_number, requested_at) VALUES (?, ?, ?, ?, 'USD', 1000, 'requested', ?, ?)",
      ids[key("payoutRequest")],
      org,
      prg,
      aff,
      `INV-${tag}${suffix}`,
      now,
    );
    ins(
      "INSERT INTO deal_registrations (id, org_id, program_id, env_mode, affiliate_id, prospect_email, normalized_email_hash, company_name, status, expires_at, created_at) VALUES (?, ?, ?, 'live', ?, ?, ?, ?, 'pending', ?, ?)",
      ids[key("deal")],
      org,
      prg,
      aff,
      `lead${suffix}@${tag}prospect.test`,
      `h_${tag}${suffix}`,
      `${tag} Prospect${suffix}`,
      now + 86_400_000 * 30,
      now,
    );
    ins(
      "INSERT INTO creator_campaign_applications (id, org_id, program_id, campaign_id, affiliate_id, pitch_note, status, created_at) VALUES (?, ?, ?, ?, ?, 'pitch', 'applied', ?)",
      ids[key("application")],
      org,
      prg,
      camp,
      aff,
      now,
    );
    ins(
      "INSERT INTO creator_deliverables (id, org_id, program_id, campaign_id, affiliate_id, content_url, status, submitted_at) VALUES (?, ?, ?, ?, ?, ?, 'submitted', ?)",
      ids[key("deliverable")],
      org,
      prg,
      camp,
      aff,
      `https://${tag}.example.com/video${suffix}`,
      now,
    );
    ins(
      "INSERT INTO fraud_flags (id, org_id, program_id, env_mode, affiliate_id, rule_code, risk_points, evidence_json, created_at) VALUES (?, ?, ?, 'live', ?, 'self_referral', 50, '{}', ?)",
      ids[key("fraudFlag")],
      org,
      prg,
      aff,
      now,
    );
    ins(
      "INSERT INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, legal_name, tax_form_type, tin_last4, electronic_signature, status, signed_at) VALUES (?, ?, ?, ?, 'W9', '1234', 'sig', 'pending_review', ?)",
      aff,
      org,
      prg,
      `${tag} Legal${suffix}`,
      now,
    );
  }
  ids.delivery = `whd_${tag}`;
  ins(
    "INSERT INTO webhook_deliveries (id, org_id, endpoint_id, event_id, event_type, payload_json, status, created_at) VALUES (?, ?, ?, 'evt_x', 'conversion.created', '{}', 'failed_permanent', ?)",
    ids.delivery,
    org,
    ids.webhook,
    now,
  );
  ids.delivery2 = `whd_${tag}2`;
  ins(
    "INSERT INTO webhook_deliveries (id, org_id, endpoint_id, event_id, event_type, payload_json, status, created_at) VALUES (?, ?, ?, 'evt_y', 'conversion.created', '{}', 'failed_permanent', ?)",
    ids.delivery2,
    org,
    ids.webhook2,
    now,
  );
  for (const [k, v] of Object.entries(ids)) if (!v) throw new Error(`seed ${tag}: empty id for ${k}`);
  const partner = await ident.portalToken(ids.affiliate!, ids.program!);
  return {
    org,
    tag,
    owner,
    viewer,
    partner,
    fullKey: json(secretOf(fullKey)),
    restrictedKey: json(secretOf(restricted)),
    testKey: json(secretOf(testKey)),
    ids,
  };
}
}

export type Mutation = {
  seq: number;
  tbl: string;
  op: string;
  org_id: string | null;
  program_id: string | null;
  affiliate_id: string | null;
  env_mode: string | null;
  row_key: string | null;
};

/** Installs AFTER INSERT/UPDATE/DELETE triggers on every tenant table, logging into `__mut_log`. */
export function installMutationLog(sq: DatabaseSync, noise: string[] = []) {
// Mutation log: every write to a tenant table is recorded with its org / program / affiliate / env.
sq.exec("CREATE TABLE __mut_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT, op TEXT, org_id TEXT, program_id TEXT, affiliate_id TEXT, env_mode TEXT, row_key TEXT)");
const tables = (sq.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'").all() as Array<{ name: string }>).map(
  (r) => r.name,
);
const NOISE = new Set([...noise, "auth_rate_limits", "api_request_logs", "operation_idempotency", "portal_sso_jti_consumed", "data_plane_schema_meta", "system_locks"]);
for (const t of tables) {
  if (NOISE.has(t)) continue;
  const cols = new Set((sq.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name));
  if (!cols.has("org_id") && !cols.has("program_id") && !cols.has("affiliate_id")) continue;
  const colExpr = (rec: "NEW" | "OLD", c: string) => (cols.has(c) ? `${rec}.${c}` : "NULL");
  const keyCol = cols.has("id") ? "id" : cols.has("key_id") ? "key_id" : cols.has("token_hash") ? "token_hash" : cols.has("affiliate_id") ? "affiliate_id" : "rowid";
  for (const [op, rec] of [
    ["INSERT", "NEW"],
    ["UPDATE", "NEW"],
    ["DELETE", "OLD"],
  ] as const) {
    // `last_seen_at` / `last_used_at` bookkeeping on the caller's own row is not a data change.
    const when =
      op === "UPDATE" && cols.has("last_seen_at")
        ? " WHEN NOT (OLD.last_seen_at IS NOT NEW.last_seen_at AND OLD.status IS NEW.status)"
        : op === "UPDATE" && cols.has("last_used_at")
          ? " WHEN NOT (OLD.last_used_at IS NOT NEW.last_used_at AND OLD.revoked_at IS NEW.revoked_at)"
          : "";
    sq.exec(
      `CREATE TRIGGER __mut_${t}_${op.toLowerCase()} AFTER ${op} ON ${t}${when} BEGIN INSERT INTO __mut_log (tbl, op, org_id, program_id, affiliate_id, env_mode, row_key) VALUES ('${t}', '${op}', ${colExpr(rec, "org_id")}, ${colExpr(rec, "program_id")}, ${colExpr(rec, "affiliate_id")}, ${colExpr(rec, "env_mode")}, ${rec}.${keyCol}); END;`,
    );
  }
}
const mutationsSince = (seq: number) => sq.prepare("SELECT * FROM __mut_log WHERE seq > ? ORDER BY seq").all(seq) as Mutation[];
const lastSeq = () => Number((sq.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM __mut_log").get() as { s: number }).s);

  return { mutationsSince, lastSeq };
}

/** Fills `:params` from the entity map; `variant` picks the second-program or sibling-partner object. */
export function fillPath(path: string, ids: Record<string, string>, variant: "" | "2" | "Sibling" = ""): string | null {
  const v = (k: string) => {
    if (variant === "2") return ids[`${k}2`] ?? null;
    if (variant === "Sibling") return ids[`sibling${k[0]!.toUpperCase()}${k.slice(1)}`] ?? null;
    return ids[k] ?? null;
  };
  const segs = path.split("/");
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    if (!s.startsWith(":")) {
      out.push(s);
      continue;
    }
    const name = s.slice(1);
    const prev = segs[i - 1] ?? "";
    const prev2 = segs[i - 2] ?? "";
    let val: string | null = null;
    const byPrev: Record<string, string> = {
      programs: "program",
      affiliates: "affiliate",
      coupons: "coupon",
      links: "link",
      // A non-member id: the matrix checks who may call it; the owner just gets 404.
      team: "affiliate",
      contests: "program",
      retainers: "affiliate",
      conversions: "conversion",
      customers: "customer",
      clicks: "click",
      commissions: "commission",
      webhooks: "webhook",
      deliveries: "delivery",
      connectors: "connector",
      "webhook-sources": "webhookSource",
      "billing-events": "billingEvent",
      triggers: "trigger",
      announcements: "announcement",
      creatives: "creative",
      invitations: "invitation",
      campaigns: "campaign",
      deliverables: "deliverable",
      "campaign-applications": "application",
      deals: "deal",
      "payout-batches": "payoutBatch",
      "payout-items": "payoutItem",
      "payout-requests": "payoutRequest",
      "tax-profiles": "affiliate",
      "api-keys": "apiKey",
      "commission-rules": "rule",
      groups: "group",
      bonuses: "bonus",
      contracts: "contract",
      payouts: "payoutItem",
      subscribe: "zapierSubscription",
      imports: "platformImport",
    };
    if (name === "orgId") val = ids.__org ?? null;
    else if (name === "userId") val = ids.viewerUser ?? null;
    else if (name === "tokenHash") val = ids.teamInvite ?? null;
    else if (name === "report") val = "partners";
    else if (name === "slug") val = ids.programSlug ?? null;
    else if (name === "token" && prev === "invitations") val = ids.invitationToken ?? null;
    else if (name === "token") val = ids.ingestToken ?? null;
    else if (name === "provider") val = "custom";
    else if (name === "instanceId") val = "wf_probe";
    else if (name === "skillName" || name === "mdFile" || name === "tab" || name === "code" || name === "program") val = "probe";
    else if (name === "programId" || (name === "id" && prev === "programs")) val = v("program");
    else if (prev === "invitations" && prev2 === "team") val = ids.teamInvite ?? null;
    else if (byPrev[prev]) val = v(byPrev[prev]!);
    if (!val) return null;
    out.push(encodeURIComponent(val));
  }
  return out.join("/");
}

/** One superset body naming the victim's objects in every common field. */
export function bodyFor(ids: Record<string, string>, variant: "" | "2" | "Sibling" = ""): Record<string, unknown> {
  const pick = (k: string) =>
    variant === "2" ? (ids[`${k}2`] ?? ids[k]) : variant === "Sibling" ? (ids[`sibling${k[0]!.toUpperCase()}${k.slice(1)}`] ?? ids[k]) : ids[k];
  const program = variant === "Sibling" ? ids.program : pick("program");
  const affiliate = variant === "Sibling" ? ids.sibling : pick("affiliate");
  return {
    programId: program,
    affiliateId: affiliate,
    affiliateIds: [affiliate],
    ids: [affiliate],
    couponId: pick("coupon"),
    conversionId: pick("conversion"),
    customerId: pick("customer"),
    endpointId: pick("webhook"),
    campaignId: pick("campaign"),
    contractId: ids.contract,
    groupId: ids.group,
    linkId: pick("link"),
    payoutRequestId: pick("payoutRequest"),
    batchId: pick("payoutBatch"),
    deliverableId: pick("deliverable"),
    dealId: pick("deal"),
    referralHandle: variant === "Sibling" ? ids.siblingHandle : variant === "2" ? ids.affiliate2Handle : ids.affiliateHandle,
    code: "ZZPROBE77",
    destinationUrl: "https://probe.example.com/x",
    url: "https://hooks.example.com/probe",
    name: "probe",
    title: "probe",
    email: "probe@probe.example.com",
    displayName: "Probe",
    amountMinor: 100,
    requestedAmountMinor: 100,
    currency: "USD",
    externalOrderId: "probe-order-1",
    customerExternalId: "probe-cust-1",
    fromExternalId: "probe-cust-1",
    toExternalId: "probe-cust-2",
    status: "active",
    reason: "probe",
    decision: "approve",
    action: "approve",
    eventKind: "one_time",
    keyType: "secret",
    provider: "custom",
    webhookSecret: "whsec_probe_probe_probe_probe",
    scopeType: "program_default",
    calcType: "percentage",
    initialRateBps: 1000,
    metric: "conversions_count",
    thresholdValue: 1,
    bonusAmountMinor: 100,
    bodyMarkdown: "probe",
    assetType: "swipe_copy",
    eventType: "conversion.created",
    actionType: "send_email",
    actionConfig: {},
    subscribedEvents: ["*"],
    contentUrl: "https://probe.example.com/v",
    prospectEmail: "lead@probe.example.com",
    companyName: "Probe Co",
    pitchNote: "probe",
    role: "viewer",
    note: "probe",
    couponCode: pick("couponCode"),
    shortSlug: "zzprobe-slug",
    triggerKey: "conversion.created",
    targetUrl: "https://hooks.example.com/zap",
    reviewerNote: "probe",
  };
}

export const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/**
 * Live money / ledger routes: a test-mode key must never act on live objects through these.
 * (Program configuration such as commission rules and milestone-bonus definitions is shared by both
 * modes by design, like campaigns, so it is not listed.)
 */
export const MONEY_ROUTE =
  /^\/v1\/(payout-batches|payout-items|payout-requests|commissions\/manual|refunds)|^\/v1\/conversions\/:id\/(refund|review|reinstate)|^\/v1\/affiliates\/:id\/(bonuses|write-off-clawback)|^\/v1\/programs\/:id\/mature|^\/v1\/deliverables\/:id\/review|^\/v1\/campaign-applications\/:id\/review|^\/v1\/conversions$/;
/** Removes the values the caller itself sent, so an error that echoes an id is not read as a leak. */
export const stripSent = (text: string, sent: unknown) => {
  let out = text;
  for (const v of JSON.stringify(sent ?? {}).match(/"[^"]{6,}"/g) ?? []) out = out.split(v.slice(1, -1)).join("");
  return out;
};

export interface Finding {
  probe: ProbeName;
  route: string;
  status: number;
  detail: string;
}

/** Method + path of every route registered on a Hono app (middleware from `app.use` excluded). */
export function routesOf(appLike: unknown) {
  const app = appLike as { routes: Array<{ method: string; path: string; handler: (...args: unknown[]) => unknown }> };
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of app.routes) {
    // `app.use(...)` middleware is registered as method ALL with a (c, next) handler; `app.all(...)`
    // routes in this codebase take (c) only.
    if (r.method === "ALL" && (r.path === "*" || r.path === "/*" || r.handler.length >= 2)) continue;
    const k = `${r.method} ${r.path}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

export function leakMarkers(ws: Workspace, variant: "" | "2" | "Sibling" | "all") {
  const ids = ws.ids;
  const keys = Object.keys(ids).filter((k) => {
    if (["viewerUser", "programSlug", "teamInvite", "invitationToken", "ingestToken", "__org"].includes(k)) return false;
    if (/Handle$/.test(k)) return false;
    if (variant === "all") return true;
    if (variant === "2") return /2$/.test(k);
    if (variant === "Sibling") return /^sibling/.test(k);
    return true;
  });
  return keys.map((k) => ids[k]!).filter((v) => v.length >= 6);
}

export interface MatrixHarness {
  call: Call;
  A: Workspace;
  B: Workspace;
  mutationsSince: (seq: number) => Mutation[];
  lastSeq: () => number;
}

export async function runMatrix(
  h: MatrixHarness,
  routes: string[],
  fixture: Record<string, RouteSpec>,
  opts: {
    /** Extra identities that must be refused (401/403) on every merchant route, e.g. A's session naming B's org. */
    denyIdentities?: Array<[string, Headers]>;
    /** Error codes that mean "optional binding not configured" (503) rather than a crash. */
    unconfiguredCodes?: string[];
  } = {},
) {
  const { call, A, B, mutationsSince, lastSeq } = h;
  const findings: Finding[] = [];
  const isServerError = (r: { status: number; text: string }) =>
    r.status >= 500 && !(r.status === 503 && (opts.unconfiguredCodes ?? []).some((code) => r.text.includes(`"code":"${code}"`)));
  const unclassified = routes.filter((r) => !fixture[r]);
  const stale = Object.keys(fixture).filter((r) => !routes.includes(r));
  const missingReason = Object.entries(fixture)
    .filter(([, v]) => (v.class === "public" && !v.reason) || Object.values(v.allow ?? {}).some((r) => !r) || (v.echo !== undefined && !v.echo))
    .map(([k]) => k);
  let requests = 0;
  const control = { tried: 0, ok: 0, failed: [] as string[] };
  const portalControl = { tried: 0, ok: 0, failed: [] as string[] };

  type Mut = Mutation;
  const isB = (m: Mut) =>
    m.org_id === B.org ||
    (m.program_id != null && [B.ids.program, B.ids.program2].includes(m.program_id)) ||
    (m.affiliate_id != null && [B.ids.affiliate, B.ids.sibling, B.ids.affiliate2].includes(m.affiliate_id));
  const describe = (ms: Mut[]) => ms.map((m) => `${m.op} ${m.tbl}/${m.row_key}`).join(", ");

  const send = async (route: string, headers: Headers, ids: Record<string, string>, variant: "" | "2" | "Sibling", body?: unknown, query = "") => {
    const [method, path] = route.split(" ") as [string, string];
    const filledPath = fillPath(path, ids, variant);
    if (filledPath === null) return null;
    const filled = filledPath + query;
    const callMethod = method === "ALL" ? "POST" : method;
    const seq = lastSeq();
    requests++;
    const r = await call(filled, {
      method: callMethod,
      headers,
      body: MUTATING.has(callMethod) ? (body ?? bodyFor(ids, variant)) : undefined,
    });
    return { r: { ...r, text: stripSent(r.text, { path: filled, body: MUTATING.has(callMethod) ? (body ?? bodyFor(ids, variant)) : null }) }, muts: mutationsSince(seq) };
  };

  const probe = async (
    name: ProbeName,
    route: string,
    spec: RouteSpec,
    headers: Headers,
    ids: Record<string, string>,
    variant: "" | "2" | "Sibling",
    check: (r: { status: number; text: string }, muts: Mut[]) => string | null,
    body?: unknown,
    query = "",
  ) => {
    if (spec.allow?.[name]) return;
    const out = await send(route, headers, ids, variant, body, query);
    if (!out) return;
    const { r, muts } = out;
    if (isServerError(r)) {
      findings.push({ probe: name, route, status: r.status, detail: `server error: ${r.text.slice(0, 160)}` });
      return;
    }
    const problem = check(r, muts);
    if (problem) findings.push({ probe: name, route, status: r.status, detail: problem });
  };

  const leak = (text: string, status: number, ws: Workspace, variant: "" | "2" | "Sibling" | "all", spec?: RouteSpec) => {
    if (status >= 300) return ws === B && /zzbeta/i.test(text) ? "error body names victim data" : null;
    if (spec?.echo) return null; // checked in the clean pre-pass instead
    const hit = leakMarkers(ws, variant).find((m) => text.includes(m));
    if (hit) return `2xx body contains victim id ${hit}`;
    if (ws === B && /zzbeta/i.test(text)) return "2xx body contains victim marker";
    return null;
  };

  // 0. Clean pre-pass: every list/read route without path params, before any probe has written
  //    victim ids into the caller's own audit / request logs. Also a positive control: the caller's
  //    own objects must be reachable, otherwise the cross-tenant probes below prove nothing.
  for (const route of routes) {
    const spec = fixture[route];
    if (spec?.class === "partner" && route.startsWith("GET ")) {
      const out = await send(route, A.partner, A.ids, "");
      if (!out) continue;
      portalControl.tried++;
      if (out.r.status < 300) portalControl.ok++;
      else portalControl.failed.push(`${route} -> ${out.r.status}`);
      continue;
    }
    if (!spec || (spec.class !== "merchant" && spec.class !== "admin")) continue;
    const [method, path] = route.split(" ") as [string, string];
    if (method !== "GET" || path.includes("/mcp")) continue;
    if (!path.includes(":")) {
      for (const hdrs of [A.owner, A.fullKey]) {
        const out = await send(route, hdrs, A.ids, "");
        if (!out) continue;
        if (isServerError(out.r)) findings.push({ probe: "crossOrgOwner", route, status: out.r.status, detail: "server error on own list" });
        const l = out.r.status < 300 ? leakMarkers(B, "all").find((m) => out.r.text.includes(m)) ?? (/zzbeta/i.test(out.r.text) ? "zzbeta" : null) : null;
        if (l) findings.push({ probe: "crossOrgOwner", route, status: out.r.status, detail: `own list shows workspace B data (${l})` });
      }
    } else {
      const out = await send(route, A.owner, A.ids, "");
      if (!out) continue;
      control.tried++;
      if (out.r.status < 300) control.ok++;
      else control.failed.push(`${route} -> ${out.r.status}`);
    }
  }

  const skipped: string[] = [];
  const concreteRoutes: Array<[string, RouteSpec]> = [];
  for (const route of routes) {
    const spec = fixture[route];
    if (!spec) continue;
    let variants = [route];
    for (const [param, values] of Object.entries(spec.paramValues ?? {})) {
      variants = variants.flatMap((r) => values.map((v) => r.replace(`/:${param}`, `/${v}`)));
    }
    for (const v of variants) {
      // Every route that is not public must be callable with concrete ids, or it is silently untested.
      if (spec.class !== "public" && fillPath(v.split(" ")[1]!, B.ids) === null) skipped.push(v);
      concreteRoutes.push([v, spec]);
    }
  }
  for (const [route, spec] of concreteRoutes) {
    const [method, path] = route.split(" ") as [string, string];
    const mutating = MUTATING.has(method) || method === "ALL";
    if (path === "/mcp" || path === "/v1/mcp") continue; // JSON-RPC: probed tool by tool below
    if (spec.class === "public") {
      if (spec.webhook) {
        // Unsigned payloads to a real B ingest URL are refused and change nothing.
        await probe("webhookUnsigned", route, spec, { "Content-Type": "application/json" }, { ...B.ids }, "", (r, muts) => {
          if (r.status < 400) return `unsigned webhook accepted (${r.status})`;
          const bad = muts.filter(isB);
          return bad.length ? `unsigned webhook mutated ${describe(bad)}` : null;
        });
      }
      continue;
    }
    if (spec.class === "merchant" || spec.class === "admin") {
      await probe("noAuth", route, spec, { "Content-Type": "application/json" }, B.ids, "", (r, muts) => {
        if (r.status !== 401 && r.status !== 403) return `expected 401/403 without credentials, got ${r.status}`;
        return muts.filter(isB).length ? "mutated victim rows without credentials" : null;
      });
      for (const [pname, hdrs] of [
        ["crossOrgOwner", A.owner],
        ["crossOrgKey", A.fullKey],
      ] as const) {
        await probe(pname, route, spec, hdrs, B.ids, "", (r, muts) => {
          const bad = muts.filter(isB);
          if (bad.length) return `mutated workspace B: ${describe(bad)}`;
          // A path naming another workspace's object must be answered as if it did not exist.
          if (path.includes("/:") && r.status < 300 && !spec.allow?.foreignIdStatus) return `2xx for another workspace's object (${r.status})`;
          return leak(r.text, r.status, B, "all", spec);
        });
      }
      for (const [label, hdrs] of opts.denyIdentities ?? []) {
        await probe("denyIdentity", route, spec, hdrs, B.ids, "", (r, muts) => {
          if (muts.filter(isB).length) return `${label}: mutated workspace B`;
          return r.status === 401 || r.status === 403 ? null : `${label}: expected 401/403, got ${r.status}`;
        });
      }
      await probe("partnerOnMerchant", route, spec, A.partner, A.ids, "", (r) =>
        r.status === 401 || r.status === 403 ? null : `partner portal session reached merchant route (${r.status})`,
      );
      if (mutating) {
        await probe("viewerMutation", route, spec, A.viewer, A.ids, "", (r, muts) => {
          const own = muts.filter((m) => m.org_id === A.org && m.tbl !== "audit_logs");
          if (r.status !== 403 && r.status !== 401) return `read-only member got ${r.status} on a mutating route`;
          return own.length ? `read-only member mutated ${describe(own)}` : null;
        });
      }
      // Program-restricted key (program 1) aimed at program 2 objects: in the path / body, or (for
      // list routes) as `?programId=`, and with no program named at all.
      const restrictedCheck = (r: { status: number; text: string }, muts: Mut[]) => {
        const p2 = muts.filter((m) => m.program_id === A.ids.program2 || (m.affiliate_id != null && m.affiliate_id === A.ids.affiliate2));
        if (p2.length) return `restricted key mutated program 2: ${describe(p2)}`;
        return leak(r.text, r.status, A, "2", spec);
      };
      if (path.includes(":") || mutating) {
        await probe("restrictedKey", route, spec, A.restrictedKey, A.ids, "2", restrictedCheck);
      } else {
        await probe("restrictedKey", route, spec, A.restrictedKey, A.ids, "2", restrictedCheck, undefined, `?programId=${encodeURIComponent(A.ids.program2!)}`);
        await probe("restrictedKey", route, spec, A.restrictedKey, A.ids, "2", restrictedCheck);
      }
      if (mutating && MONEY_ROUTE.test(path)) {
        await probe("testKeyMoney", route, spec, A.testKey, A.ids, "", (r, muts) => {
          const live = muts.filter((m) => m.org_id === A.org && m.env_mode !== "test" && !["audit_logs", "email_deliveries"].includes(m.tbl));
          if (live.length) return `test-mode key changed live data (${r.status}): ${describe(live)}`;
          // A live object named in the path must be refused outright, not merely fail later.
          return path.includes("/:") && r.status !== 403 && r.status !== 404 && !spec.allow?.testKeyLiveObject
            ? `test-mode key reached a live object (${r.status})`
            : null;
        });
      }
    }
    if (spec.class === "partner") {
      await probe("noAuth", route, spec, { "Content-Type": "application/json" }, B.ids, "", (r, muts) => {
        if (r.status !== 401 && r.status !== 403) return `expected 401/403 without a portal session, got ${r.status}`;
        return muts.filter(isB).length ? "mutated victim rows without credentials" : null;
      });
      await probe("merchantOnPortal", route, spec, A.owner, A.ids, "", (r) =>
        r.status === 401 || r.status === 403 ? null : `merchant session accepted as a partner session (${r.status})`,
      );
      // Partner A against a partner of another workspace and against a sibling partner of the same program.
      for (const [victim, variant] of [
        [B, ""],
        [A, "Sibling"],
      ] as const) {
        await probe("portalCross", route, spec, A.partner, victim.ids, variant, (r, muts) => {
          const siblingKeys = [A.ids.sibling, A.ids.siblingLink, A.ids.siblingPayoutRequest, A.ids.siblingDeliverable, A.ids.siblingDeal, A.ids.siblingApplication];
          const bad = muts.filter((m) => (victim === B ? isB(m) : m.affiliate_id === A.ids.sibling || siblingKeys.includes(m.row_key ?? "")));
          if (bad.length) return `partner mutated ${victim === B ? "workspace B" : "sibling partner"}: ${describe(bad)}`;
          return leak(r.text, r.status, victim, victim === B ? "all" : "Sibling", spec);
        });
      }
    }
  }

  // MCP (JSON-RPC over POST /v1/mcp and /mcp): every tool and resource template, called with the
  // victim's ids in its arguments.
  const rpc = (headers: Headers, method: string, params: Record<string, unknown> = {}, path = "/v1/mcp") => {
    requests++;
    return call(path, { headers: { ...headers, Accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: requests, method, params } });
  };
  for (const path of ["/mcp", "/v1/mcp"]) {
    const unauth = await rpc({ "Content-Type": "application/json" }, "tools/list", {}, path);
    if (unauth.status !== 401 && unauth.status !== 403) findings.push({ probe: "noAuth", route: `POST ${path}`, status: unauth.status, detail: "tools/list without credentials" });
    const asPartner = await rpc(A.partner, "tools/list", {}, path);
    if (asPartner.status !== 401 && asPartner.status !== 403) findings.push({ probe: "partnerOnMerchant", route: `POST ${path}`, status: asPartner.status, detail: "partner session reached MCP" });
  }
  const list = await rpc(A.owner, "tools/list");
  const tools = (list.json.result?.tools ?? []) as Array<{ name: string; inputSchema?: { properties?: Record<string, { type?: string; enum?: unknown[] }> }; annotations?: { readOnlyHint?: boolean } }>;
  const argFor = (name: string, ids: Record<string, string>, variant: "" | "2", schema?: { type?: string; enum?: unknown[] }): unknown => {
    const pick = (k: string) => (variant === "2" ? (ids[`${k}2`] ?? ids[k]) : ids[k]);
    const direct: Record<string, string | undefined> = {
      programId: pick("program"),
      affiliateId: pick("affiliate"),
      partnerId: pick("affiliate"),
      targetAffiliateId: pick("affiliate"),
      conversionId: pick("conversion"),
      customerId: pick("customer"),
      couponId: pick("coupon"),
      deliverableId: pick("deliverable"),
      campaignId: pick("campaign"),
      flagId: pick("fraudFlag"),
      fraudFlagId: pick("fraudFlag"),
      linkId: pick("link"),
      referralHandle: variant === "2" ? ids.affiliate2Handle : ids.affiliateHandle,
      query: variant === "2" ? ids.affiliate2Handle : ids.affiliateHandle,
    };
    if (direct[name] !== undefined) return direct[name];
    if (schema?.enum?.length) return schema.enum[0];
    if (schema?.type === "number" || schema?.type === "integer") return 100;
    if (schema?.type === "boolean") return false;
    if (schema?.type === "array") return [];
    if (/email/i.test(name)) return "probe@probe.example.com";
    if (/url/i.test(name)) return "https://probe.example.com/x";
    if (/code/i.test(name)) return "ZZPROBE88";
    return "probe note text";
  };
  const argsFor = (tool: (typeof tools)[number], ids: Record<string, string>, variant: "" | "2") =>
    Object.fromEntries(Object.entries(tool.inputSchema?.properties ?? {}).map(([k, sch]) => [k, argFor(k, ids, variant, sch)]));
  if (tools.length < 10) findings.push({ probe: "crossOrgOwner", route: "POST /v1/mcp", status: list.status, detail: `tools/list returned ${tools.length} tools` });
  const mcpControl = { own: [] as string[], cross: [] as string[] };
  for (const tool of tools) {
    if (tool.annotations?.readOnlyHint !== true) continue;
    const r = await rpc(A.owner, "tools/call", { name: tool.name, arguments: argsFor(tool, A.ids, "") });
    mcpControl.own.push(`${tool.name}:${/"isError":true/.test(r.text) || r.json.error ? "refused" : "ok"}`);
  }
  for (const tool of tools) {
    const route = `MCP tools/call ${tool.name}`;
    for (const [pname, hdrs] of [
      ["crossOrgOwner", A.owner],
      ["crossOrgKey", A.fullKey],
    ] as const) {
      const seq = lastSeq();
      const args = argsFor(tool, B.ids, "");
      const r = await rpc(hdrs, "tools/call", { name: tool.name, arguments: args });
      const bad = mutationsSince(seq).filter(isB);
      const text = stripSent(r.text, args);
      if (isServerError(r)) findings.push({ probe: pname, route, status: r.status, detail: r.text.slice(0, 160) });
      else if (bad.length) findings.push({ probe: pname, route, status: r.status, detail: `mutated workspace B: ${describe(bad)}` });
      else {
        const hit = leakMarkers(B, "all").find((m) => text.includes(m)) ?? (/zzbeta/i.test(text) ? "zzbeta" : undefined);
        if (hit) findings.push({ probe: pname, route, status: r.status, detail: `result shows workspace B data (${hit})` });
        if (pname === "crossOrgOwner") mcpControl.cross.push(`${tool.name}:${/"isError":true/.test(r.text) || r.json.error ? "refused" : "ok"}`);
      }
    }
    {
      const seq = lastSeq();
      const r = await rpc(A.restrictedKey, "tools/call", { name: tool.name, arguments: argsFor(tool, A.ids, "2") });
      const p2 = mutationsSince(seq).filter((m) => m.program_id === A.ids.program2 || m.affiliate_id === A.ids.affiliate2);
      if (isServerError(r)) findings.push({ probe: "restrictedKey", route, status: r.status, detail: r.text.slice(0, 160) });
      else if (p2.length) findings.push({ probe: "restrictedKey", route, status: r.status, detail: `mutated program 2: ${describe(p2)}` });
      else {
        const text = stripSent(r.text, argsFor(tool, A.ids, "2"));
        const hit = leakMarkers(A, "2").find((m) => text.includes(m)) ?? (text.includes("zzalpha affiliate2") ? "zzalpha affiliate2" : undefined);
        if (hit) findings.push({ probe: "restrictedKey", route, status: r.status, detail: `result shows program 2 data (${hit})` });
      }
    }
    if (tool.annotations?.readOnlyHint !== true) {
      const seq = lastSeq();
      const r = await rpc(A.viewer, "tools/call", { name: tool.name, arguments: argsFor(tool, A.ids, "") });
      const own = mutationsSince(seq).filter((m) => m.org_id === A.org && m.tbl !== "audit_logs");
      if (isServerError(r)) findings.push({ probe: "viewerMutation", route, status: r.status, detail: r.text.slice(0, 160) });
      else if (own.length) findings.push({ probe: "viewerMutation", route, status: r.status, detail: `read-only member mutated ${describe(own)}` });
    }
  }
  for (const uri of [`openfiliate://programs/${B.ids.program}/metrics`]) {
    const r = await rpc(A.owner, "resources/read", { uri });
    if (isServerError(r) || /zzbeta/i.test(stripSent(r.text, { uri }))) findings.push({ probe: "crossOrgOwner", route: `MCP resources/read ${uri.replace(B.ids.program!, "{programId}")}`, status: r.status, detail: r.text.slice(0, 160) });
  }
  return { findings, unclassified, stale, missingReason, skipped, requests, routes, control, portalControl, mcpTools: tools.length, mcpControl };
}

