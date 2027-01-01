import type { D1Database } from "@cloudflare/workers-types";
import { nullIfMissingSchema } from "./d1-errors.js";
import { convertCurrencyMinor, resolveFxRateMicros } from "./money.js";
import { taxYearBoundsMs, taxYearOf } from "./tax-calendar.js";

/**
 * Where one payee stands for tax with the business that pays them.
 *
 * The payer is the workspace, not the program: a partner of three brands of one company is one payee, with one
 * yearly total towards the 1099 threshold, and a form the company turned down or backup withholding it must
 * apply holds for every brand. Partner accounts are the same payee when they share their normalized email or
 * their linked Creator Passport, in the same workspace and mode.
 */
export interface PayeeTaxStanding {
  /** Paid this tax year (settled or sent) in USD minor units, without Stripe Connect and PayPal (they report it themselves) and without credits. */
  paidUsdMinor: number;
  /** The same for payouts locked in a run that hasn't sent them yet. */
  lockedUsdMinor: number;
  /** Store credit issued or being issued this tax year. */
  storeCreditUsdMinor: number;
  /** The newest form given to this business was turned down, in whichever program that was. */
  formRejected: boolean;
  /** The highest backup withholding rate set for this payee in any program (0 to 10000). */
  backupWithholdingBps: number;
}

type FormRow = { affiliate_id: string; status: string; signed_at: number | null; backup_withholding_bps: number | null };

/**
 * Reads {@link PayeeTaxStanding} for each partner. Any failed read throws, so the caller holds the payout:
 * "couldn't read" must never count as "paid nothing yet" or "nothing to withhold".
 */
export async function loadPayeeTaxStanding(
  db: D1Database,
  input: { /** Left out: each partner's own workspace. */ orgId?: string | null; affiliateIds: string[]; now?: number },
): Promise<Map<string, PayeeTaxStanding>> {
  const ids = [...new Set(input.affiliateIds.filter(Boolean))];
  const out = new Map<string, PayeeTaxStanding>();
  for (const id of ids) out.set(id, { paidUsdMinor: 0, lockedUsdMinor: 0, storeCreditUsdMinor: 0, formRejected: false, backupWithholdingBps: 0 });
  if (ids.length === 0) return out;
  const orgId = input.orgId ?? null;

  // Every account of the same payee. `trusted`: the account's email counts as this partner's own (a stranger who
  // signs up with someone's address, unproven, must not be able to stop or reduce that person's payouts).
  const accounts = (
    await db
      .prepare(
        `SELECT me.id AS payee, s.id AS account, (s.email_verified_at IS NOT NULL OR me.email_verified_at IS NULL) AS trusted
         FROM affiliates me JOIN affiliates s ON s.normalized_email = me.normalized_email AND +s.org_id = me.org_id AND s.env_mode = me.env_mode
         WHERE me.id IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR +me.org_id = ?2)
         UNION ALL
         SELECT me.id, s.id, 1
         FROM affiliates me JOIN affiliates s ON s.creator_passport_id = me.creator_passport_id AND +s.org_id = me.org_id AND s.env_mode = me.env_mode
         WHERE me.id IN (SELECT value FROM json_each(?1)) AND me.creator_passport_id IS NOT NULL AND (?2 IS NULL OR +me.org_id = ?2)`,
      )
      .bind(JSON.stringify(ids), orgId)
      .all<{ payee: string; account: string; trusted: number }>()
  ).results;
  const accountsOf = new Map<string, Map<string, boolean>>(ids.map((id) => [id, new Map([[id, true]])]));
  for (const a of accounts) {
    const own = accountsOf.get(a.payee);
    if (own) own.set(a.account, Boolean(a.trusted) || own.get(a.account) === true);
  }
  const allAccounts = JSON.stringify([...new Set([...accountsOf.values()].flatMap((m) => [...m.keys()]))]);

  const forms = (
    (await db
      .prepare(
        `SELECT affiliate_id, status, signed_at, backup_withholding_bps FROM affiliate_tax_profiles
         WHERE affiliate_id IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR +org_id = ?2)`,
      )
      .bind(allAccounts, orgId)
      .all<FormRow>()
      .catch(nullIfMissingSchema)) ?? { results: [] as FormRow[] }
  ).results;
  const formOf = new Map(forms.map((f) => [f.affiliate_id, f]));

  const { startMs, endMs } = taxYearBoundsMs(taxYearOf(input.now ?? Date.now()));
  const payments = (
    await db
      .prepare(
        `SELECT pi.affiliate_id, pi.currency, (pi.payout_rail = 'store_credit') AS credit, (pi.status = 'locked') AS locked, SUM(pi.amount_minor) AS amount_minor
         FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id
         WHERE pi.affiliate_id IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR +pi.org_id = ?2)
           AND pi.status IN ('settled', 'sent', 'locked') AND COALESCE(pb.env_mode, 'live') = 'live'
           AND pi.payout_rail NOT IN ('stripe_connect', 'paypal', 'stripe_customer_credit')
           AND COALESCE(pi.settled_at, pi.created_at) >= ?3 AND COALESCE(pi.settled_at, pi.created_at) < ?4
         GROUP BY pi.affiliate_id, pi.currency, credit, locked`,
      )
      .bind(allAccounts, orgId, startMs, endMs)
      .all<{ affiliate_id: string; currency: string; credit: number; locked: number; amount_minor: number }>()
  ).results;
  const paymentsOf = new Map<string, typeof payments>();
  for (const p of payments) paymentsOf.set(p.affiliate_id, [...(paymentsOf.get(p.affiliate_id) ?? []), p]);

  for (const id of ids) {
    const standing = out.get(id)!;
    let rejectedAt: number | null = null;
    let acceptedAt = 0;
    for (const [account, trusted] of accountsOf.get(id)!) {
      for (const p of paymentsOf.get(account) ?? []) {
        const ccy = (p.currency || "USD").trim().toUpperCase();
        const usd = ccy === "USD" ? p.amount_minor : convertCurrencyMinor(p.amount_minor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
        if (p.credit) standing.storeCreditUsdMinor += usd;
        else if (p.locked) standing.lockedUsdMinor += usd;
        else standing.paidUsdMinor += usd;
      }
      const form = formOf.get(account);
      if (!form || !trusted) continue;
      standing.backupWithholdingBps = Math.max(standing.backupWithholdingBps, Math.min(10_000, Math.round(form.backup_withholding_bps ?? 0)));
      if (form.status === "rejected") rejectedAt = Math.max(rejectedAt ?? 0, form.signed_at ?? 0);
      else if (form.status === "verified") acceptedAt = Math.max(acceptedAt, form.signed_at ?? 0);
    }
    // A form signed after the rejected one and accepted since (in any of the programs) replaces it.
    standing.formRejected = rejectedAt !== null && acceptedAt <= rejectedAt;
  }
  return out;
}
