/**
 * Resource commands (list/get/create/delete) over the public REST API. Each definition names only
 * routes the API documents (packages/core/src/openapi-operations.ts and openapi-spec.ts).
 */
import crypto from "node:crypto";
import { resolveContext, updateProfile } from "../config.mjs";
import { readJsonArg, requirePositional, requireProgram, sleep } from "../common.mjs";
import { request, rowsOf } from "../http.mjs";
import { listFlag, parseFields, intFlag } from "../args.mjs";
import { CliError, EXIT, usageError } from "../output.mjs";

const enc = encodeURIComponent;

/**
 * flag → body field maps. `int` fields are parsed as whole numbers; `bool` fields are switches.
 */
export const RESOURCES = {
  programs: {
    summary: "Partner programs",
    aliases: ["program"],
    list: { path: "/v1/programs", columns: ["id", "name", "slug", "status", "currency", "default_rate_bps", "created_at"], scoped: false, paged: false },
    get: { path: (id) => `/v1/programs/${enc(id)}` },
    create: {
      path: "/v1/programs",
      // The site's address. `--url` works too here, and is then never the API address (see resourceCommand).
      fields: { name: "name", "site-url": "primaryLandingUrl", slug: "slug", currency: "currency" },
      intFields: { "rate-bps": "defaultRateBps", "cookie-days": "cookieWindowDays", "hold-days": "holdWindowDays" },
      required: ["name", "primaryLandingUrl"],
      idempotent: true,
      example: 'openfiliate programs create --name "Acme Partners" --site-url https://acme.com --currency USD --rate-bps 2000',
    },
  },
  partners: {
    summary: "Partners (affiliates)",
    aliases: ["partner", "affiliates", "affiliate"],
    list: { path: "/v1/affiliates", query: { status: "status" }, columns: ["id", "display_name", "email", "referral_handle", "status", "created_at"], scoped: true, paged: true },
    get: { path: (id) => `/v1/affiliates/${enc(id)}` },
    create: {
      path: "/v1/affiliates",
      fields: { email: "email", name: "displayName", handle: "referralHandle" },
      boolFields: { "auto-approve": "autoApprove" },
      required: ["programId", "email", "displayName"],
      needsProgram: true,
      example: 'openfiliate partners create --email ana@example.com --name "Ana Creator" --auto-approve',
    },
  },
  links: {
    summary: "Partner short links",
    aliases: ["link"],
    list: { path: "/v1/links", columns: ["id", "short_slug", "destination_url", "affiliate_id", "link_mode", "created_at"], scoped: true, paged: true },
    get: { path: (id) => `/v1/links/${enc(id)}` },
    create: {
      path: "/v1/links",
      fields: { partner: "affiliateId", destination: "destinationUrl", slug: "shortSlug", mode: "linkMode" },
      required: ["programId", "affiliateId", "destinationUrl"],
      needsProgram: true,
      example: "openfiliate links create --partner aff_123 --destination https://acme.com/pricing --slug ana",
    },
    delete: { path: (id) => `/v1/links/${enc(id)}` },
  },
  conversions: {
    summary: "Attributed conversions (sales, renewals, leads)",
    aliases: ["conversion", "sales"],
    list: {
      path: "/v1/conversions",
      query: { status: "status", partner: "affiliateId" },
      columns: ["id", "affiliate_id", "gross_amount_minor", "currency", "status", "external_order_id", "created_at"],
      scoped: true,
      paged: true,
    },
    get: { path: (id) => `/v1/conversions/${enc(id)}` },
    create: {
      path: "/v1/conversions",
      fields: { order: "externalOrderId", customer: "customerExternalId", currency: "currency", click: "clickId", coupon: "couponCode", "event-id": "externalEventId", type: "eventKind" },
      intFields: { amount: "grossAmountMinor" },
      required: ["programId", "externalEventId", "externalOrderId", "customerExternalId", "grossAmountMinor", "currency"],
      needsProgram: true,
      idempotencyField: "externalEventId",
      example: "openfiliate conversions create --order ord_1001 --customer cus_42 --amount 4900 --currency USD --click clk_123",
    },
  },
  commissions: {
    summary: "Commissions",
    aliases: ["commission"],
    list: {
      path: "/v1/commissions",
      query: { status: "status", partner: "affiliateId" },
      columns: ["id", "affiliate_id", "conversion_id", "amount_minor", "currency", "status", "matures_at", "created_at"],
      scoped: true,
      paged: true,
    },
    get: { path: (id) => `/v1/commissions/${enc(id)}` },
  },
  payouts: {
    summary: "Payout runs",
    aliases: ["payout", "payout-batches"],
    list: { path: "/v1/payout-batches", columns: ["id", "status", "currency", "affiliate_count", "total_amount_minor", "execution_mode", "created_at"], scoped: true, paged: true },
    get: { path: (id) => `/v1/payout-batches/${enc(id)}/items`, list: true, columns: ["id", "affiliate_id", "amount_minor", "currency", "status", "provider", "created_at"] },
  },
  coupons: {
    summary: "Partner promo codes",
    aliases: ["coupon", "promo-codes"],
    list: { path: "/v1/coupons", columns: ["id", "code", "affiliate_id", "status", "redemption_count", "expires_at", "created_at"], scoped: true, paged: true },
    get: { path: (id) => `/v1/coupons/${enc(id)}` },
    create: {
      path: "/v1/coupons",
      fields: { partner: "affiliateId", code: "code", label: "buyerDiscountLabel", offering: "mobileOfferingKey", "apple-offer": "appleOfferIdentifier", "google-offer": "googlePlayOfferId" },
      intFields: { "max-redemptions": "maxRedemptions", "commission-bps": "commissionOverrideBps" },
      boolFields: { "new-customers-only": "newCustomersOnly" },
      required: ["programId", "affiliateId", "code"],
      needsProgram: true,
      example: "openfiliate coupons create --partner aff_123 --code ANA20 --label \"20% off\"",
    },
  },
  customers: {
    summary: "Customers and their attributed partner",
    aliases: ["customer"],
    list: { path: "/v1/customers", columns: ["id", "external_id", "email", "affiliate_id", "subscription_status", "created_at"], scoped: true, paged: true },
    get: { path: (id) => `/v1/customers/${enc(id)}` },
  },
  keys: {
    summary: "API keys (secrets are shown once, at creation)",
    aliases: ["key", "api-keys"],
    list: { path: "/v1/api-keys", columns: ["key_id", "key_type", "env_mode", "label", "program_id", "revoked_at", "last_used_at", "created_at"], scoped: true, paged: false },
    create: {
      path: "/v1/api-keys",
      fields: { "key-type": "keyType", label: "label" },
      required: ["keyType"],
      withMode: true,
      example: 'openfiliate keys create --key-type secret --label "CI" --test',
    },
    delete: { path: (id) => `/v1/api-keys/${enc(id)}`, verb: "revoke" },
  },
};

export function findResource(name) {
  for (const [key, def] of Object.entries(RESOURCES)) {
    if (key === name || (def.aliases || []).includes(name)) return { key, def };
  }
  return null;
}

const isTimestampKey = (k) => /(_at|At)$/.test(k);

/** Picks the columns present in the rows (falls back to the first keys) and formats timestamps. */
export function tableRows(rows, preferred) {
  const present = (preferred || []).filter((c) => rows.some((r) => r && r[c] !== undefined));
  const cols = present.length >= 2 ? present : Object.keys(rows[0] || {}).slice(0, 7);
  const out = rows.map((r) => {
    const o = {};
    for (const c of cols) {
      const v = r ? r[c] : undefined;
      o[c] = isTimestampKey(c) && typeof v === "number" && v > 1e11 ? new Date(v).toISOString().replace(/\.\d{3}Z$/, "Z") : v;
    }
    return o;
  });
  return { cols, rows: out };
}

function liveWarning(c, ctx, verb) {
  if (ctx.mode === "live") c.out.warn(`LIVE mode: this ${verb} real data (profile "${ctx.profile}").`);
}

async function listResource(c, ctx, key, def) {
  const L = def.list;
  const query = {};
  if (L.scoped && !c.flags["all-programs"]) {
    const programId = c.flags.program || ctx.programId;
    if (programId) query.programId = programId;
  }
  for (const [flag, param] of Object.entries(L.query || {})) if (c.flags[flag] !== undefined) query[param] = c.flags[flag];
  for (const pair of listFlag(c.flags, "query")) {
    const i = pair.indexOf("=");
    if (i <= 0) throw usageError(`--query "${pair}" must look like key=value`);
    query[pair.slice(0, i)] = pair.slice(i + 1);
  }
  if (L.paged) {
    const limit = intFlag(c.flags, "limit", { min: 1, max: 1000 });
    if (limit) query.limit = limit;
    if (c.flags.cursor) query.cursor = c.flags.cursor;
  }
  const maxPages = intFlag(c.flags, "max-pages", { min: 1, max: 1000 }) || 20;
  let rows = [];
  let body;
  let pages = 0;
  for (;;) {
    body = (await request(c.io, ctx, "GET", L.path, { query })).body;
    rows = rows.concat(rowsOf(body));
    pages++;
    if (!(c.flags.all && L.paged && body && body.hasMore && body.nextCursor && pages < maxPages)) break;
    query.cursor = body.nextCursor;
  }
  const hasMore = Boolean(body && body.hasMore);
  const nextCursor = body && body.nextCursor ? body.nextCursor : null;
  if (c.out.json) {
    c.out.printJson(L.paged ? { data: rows, hasMore, nextCursor } : { data: rows });
  } else {
    const t = tableRows(rows, L.columns);
    c.out.table(t.rows, t.cols);
    if (hasMore && nextCursor) c.out.info(c.out.paintErr.dim(`More results: add --cursor ${nextCursor} (or --all).`));
  }
  return EXIT.OK;
}

async function getResource(c, ctx, key, def) {
  if (!def.get) throw usageError(`"${key} get" is not available`, `Use \`openfiliate ${key} list --json\` and filter.`);
  const id = requirePositional(c.args, 2, "id", `openfiliate ${key} get <id>`);
  const body = (await request(c.io, ctx, "GET", def.get.path(id))).body;
  if (c.out.json) c.out.printJson(body);
  else if (def.get.list) {
    const t = tableRows(rowsOf(body), def.get.columns);
    c.out.table(t.rows, t.cols);
  } else {
    const obj = body && body.data && !Array.isArray(body.data) ? body.data : body;
    const p = c.out.paint;
    for (const [k, v] of Object.entries(obj || {})) {
      const shown = v !== null && typeof v === "object" ? JSON.stringify(v) : isTimestampKey(k) && typeof v === "number" && v > 1e11 ? new Date(v).toISOString() : String(v);
      c.out.data(`${p.dim(k.padEnd(24))} ${shown}`);
    }
  }
  return EXIT.OK;
}

/** Builds a create body from flags, `-F key=value` fields and `-d` JSON (later wins). */
export async function buildCreateBody(c, ctx, C) {
  let body = {};
  if (C.needsProgram) body.programId = requireProgram(ctx, c.flags, "Creating this");
  for (const [flag, field] of Object.entries(C.fields || {})) if (c.flags[flag] !== undefined) body[field] = String(c.flags[flag]);
  for (const flag of Object.keys(C.intFields || {})) {
    const n = intFlag(c.flags, flag);
    if (n !== undefined) body[C.intFields[flag]] = n;
  }
  for (const [flag, field] of Object.entries(C.boolFields || {})) if (c.flags[flag] !== undefined) body[field] = Boolean(c.flags[flag]);
  if (C.withMode) body.envMode = ctx.mode;
  body = { ...body, ...parseFields(listFlag(c.flags, "field")) };
  const data = await readJsonArg(c, c.flags.data);
  if (data && typeof data === "object") body = { ...body, ...data };
  if (C.idempotencyField && !body[C.idempotencyField]) body[C.idempotencyField] = `cli_${crypto.randomUUID()}`;
  const missing = (C.required || []).filter((f) => body[f] === undefined || body[f] === "");
  if (missing.length) {
    const flagFor = (field) => {
      const all = { ...(C.fields || {}), ...(C.intFields || {}) };
      const flag = Object.keys(all).find((k) => all[k] === field);
      return flag ? `--${flag}` : field === "programId" ? "--program" : `-F ${field}=…`;
    };
    throw usageError(`Missing ${missing.map(flagFor).join(", ")}`, C.example ? `Example: ${C.example}` : undefined);
  }
  return body;
}

async function createResource(c, ctx, key, def) {
  if (!def.create) throw usageError(`"${key} create" is not available`, `Use the console, or \`openfiliate api POST …\` if the API has a route for it.`);
  const C = def.create;
  const body = await buildCreateBody(c, ctx, C);
  liveWarning(c, ctx, "creates");
  if (c.flags["dry-run"]) {
    c.out.printJson({ method: "POST", path: C.path, body });
    return EXIT.OK;
  }
  const idem = C.idempotencyField ? body[C.idempotencyField] : C.idempotent ? `cli_${crypto.randomUUID()}` : undefined;
  const res = await request(c.io, ctx, "POST", C.path, { body, idempotencyKey: idem });
  if (c.out.json) c.out.printJson(res.body);
  else {
    const obj = res.body && res.body.data && !Array.isArray(res.body.data) ? res.body.data : res.body;
    const id = obj && (obj.id || obj.keyId || (obj.conversion && obj.conversion.id) || (obj.affiliate && obj.affiliate.id));
    c.out.success(`Created ${key.replace(/s$/, "")}${id ? ` ${id}` : ""}${body.programId ? ` in program ${body.programId}` : ""}.`);
    if (key === "keys" && obj && (obj.key || obj.fullKey)) {
      c.out.warn("Copy the key now; it is not shown again. Store it as a secret (e.g. OPENFILIATE_SECRET_KEY), never in client code.");
      c.out.data(obj.key || obj.fullKey);
    } else {
      c.out.data(JSON.stringify(res.body, null, 2));
    }
  }
  return EXIT.OK;
}

async function deleteResource(c, ctx, key, def) {
  if (!def.delete) throw usageError(`"${key} delete" is not available`);
  const id = requirePositional(c.args, 2, "id", `openfiliate ${key} ${def.delete.verb || "delete"} <id>`);
  liveWarning(c, ctx, "changes");
  const { confirm } = await import("../common.mjs");
  if (!(await confirm(c, `${def.delete.verb === "revoke" ? "Revoke" : "Delete"} ${key.replace(/s$/, "")} ${id}?`))) return EXIT.CANCELLED;
  const res = await request(c.io, ctx, "DELETE", def.delete.path(id));
  if (c.out.json) c.out.printJson(res.body ?? { deleted: true, id });
  else c.out.success(`${def.delete.verb === "revoke" ? "Revoked" : "Deleted"} ${id}.`);
  return EXIT.OK;
}

async function useProgram(c, ctx) {
  const id = requirePositional(c.args, 2, "program-id", "openfiliate programs use prg_123");
  const body = (await request(c.io, ctx, "GET", `/v1/programs/${enc(id)}`)).body;
  const prog = body && body.data && !Array.isArray(body.data) ? body.data : body;
  if (!ctx.stored) throw usageError("Program defaults are saved per profile", "Run `openfiliate login` first (with OPENFILIATE_API_KEY, pass --program or set OPENFILIATE_PROGRAM_ID instead).");
  updateProfile(c.io, ctx.profile, { programId: (prog && prog.id) || id });
  if (c.out.json) c.out.printJson({ programId: (prog && prog.id) || id, profile: ctx.profile });
  else c.out.success(`Default program for profile "${ctx.profile}": ${(prog && prog.name) || id} (${(prog && prog.id) || id}).`);
  return EXIT.OK;
}

async function refundConversion(c, ctx) {
  const id = requirePositional(c.args, 2, "conversion-id", 'openfiliate conversions refund cnv_123 --full --reason "Customer refund"');
  const body = { reason: c.flags.reason ? String(c.flags.reason) : undefined };
  const amount = intFlag(c.flags, "amount", { min: 1 });
  if (c.flags.full) body.fullRefund = true;
  else if (amount) body.refundAmountMinor = amount;
  const data = await readJsonArg(c, c.flags.data);
  Object.assign(body, data || {});
  if (!body.reason || String(body.reason).length < 3) throw usageError("Missing --reason (at least 3 characters; the partner sees it)");
  if (!body.fullRefund && !body.refundAmountMinor && !body.refundGrossAmountMinor) throw usageError("Pass --full or --amount <minor units>");
  body.externalRefundId = body.externalRefundId || `cli_${crypto.randomUUID()}`;
  liveWarning(c, ctx, "changes");
  const res = await request(c.io, ctx, "POST", `/v1/conversions/${enc(id)}/refund`, { body, idempotencyKey: body.externalRefundId });
  if (c.out.json) c.out.printJson(res.body);
  else c.out.success(`Refund recorded for ${id}.`);
  return EXIT.OK;
}

/** Entry for every resource command: `<resource> [list|get|create|delete|…]`. */
export async function resourceCommand(c, key) {
  const def = RESOURCES[key];
  const sub = c.args._[1] || "list";
  const creating = sub === "create" || sub === "new" || sub === "add";
  // `programs create --url https://your-site` means the program's site. Read as the global --url (the API
  // address), it would send the API key to that site, so here it never is; to create a program on another
  // server, use OPENFILIATE_API_URL or that server's profile.
  if (key === "programs" && creating && c.flags.url !== undefined) {
    const { url, ...flags } = c.flags;
    c = { ...c, flags: { ...flags, "site-url": flags["site-url"] ?? url } };
  }
  const ctx = resolveContext(c.io, c.flags);
  if (sub === "list" || sub === "ls") return listResource(c, ctx, key, def);
  if (sub === "get" || sub === "show") return getResource(c, ctx, key, def);
  if (creating) return createResource(c, ctx, key, def);
  if (sub === "delete" || sub === "rm" || sub === "revoke") return deleteResource(c, ctx, key, def);
  if (key === "programs" && (sub === "use" || sub === "switch")) return useProgram(c, ctx);
  if (key === "conversions" && sub === "refund") return refundConversion(c, ctx);
  const subs = ["list", def.get && "get", def.create && "create", def.delete && (def.delete.verb || "delete"), key === "programs" && "use", key === "conversions" && "refund"].filter(Boolean);
  throw usageError(`Unknown subcommand "${key} ${sub}"`, `Use one of: ${subs.join(", ")}`);
}

/** `logs tail`: polls the request log (what keys and tokens did), newest last. */
export async function logs(c) {
  const sub = c.args._[1] || "tail";
  const ctx = resolveContext(c.io, c.flags);
  if (sub !== "tail" && sub !== "list") throw usageError(`Unknown subcommand "logs ${sub}"`, "Use: openfiliate logs tail [--status 4xx]");
  const query = {};
  if (c.flags.status) query.status = c.flags.status;
  const intervalMs = Math.max(1, Number(c.flags.interval) || 2) * 1000;
  const seen = new Set();
  const show = (r) => {
    if (c.out.json) c.out.data(JSON.stringify(r));
    else {
      const p = c.out.paint;
      const status = Number(r.status);
      const s = status >= 500 ? p.red(status) : status >= 400 ? p.yellow(status) : p.green(status);
      const when = typeof r.created_at === "number" ? new Date(r.created_at).toISOString().slice(11, 19) : "";
      c.out.data(`${p.dim(when)} ${s} ${String(r.method || "").padEnd(6)} ${r.path || ""} ${p.dim(`${r.duration_ms ?? "?"}ms ${r.credential_kind || ""}`)}`);
    }
  };
  const first = rowsOf((await request(c.io, ctx, "GET", "/v1/request-logs", { query: { ...query, limit: intFlag(c.flags, "limit", { min: 1, max: 100 }) || 20 } })).body);
  for (const r of first.slice().reverse()) {
    seen.add(r.id);
    show(r);
  }
  if (sub === "list" || c.flags.once) return EXIT.OK;
  c.out.info(c.out.paintErr.dim(`Watching ${ctx.mode} request logs every ${intervalMs / 1000}s. Ctrl+C to stop.`));
  while (!c.io.aborted?.()) {
    await sleep(c.io, intervalMs);
    if (c.io.aborted?.()) break;
    const rows = rowsOf((await request(c.io, ctx, "GET", "/v1/request-logs", { query: { ...query, limit: 50 } })).body);
    for (const r of rows.slice().reverse()) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      show(r);
    }
  }
  return EXIT.OK;
}

export function assertKnownResource(name) {
  const hit = findResource(name);
  if (!hit) throw new CliError(`Unknown resource "${name}"`, { exitCode: EXIT.USAGE, code: "usage" });
  return hit;
}
