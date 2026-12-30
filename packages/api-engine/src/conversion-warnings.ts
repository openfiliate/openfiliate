/**
 * `warnings` on `POST /v1/conversions`: the sale was accepted, but probably not the way the caller meant.
 * Each of these used to look like plain success, so a wrong field name or a mistyped partner handle cost a
 * partner a commission with nobody noticing. They don't change what is recorded or the status code.
 */
export interface ConversionWarning {
  code: "amount_missing" | "duplicate_with_different_amount" | "unknown_referral_handle" | "conversion_rejected";
  message: string;
}

interface SentSale {
  amountMinor?: number | null;
  grossAmountMinor?: number | null;
  currency?: string;
  eventKind?: string;
  lineItems?: unknown[] | null;
  referralHandle?: string | null;
}

interface RecordedSale {
  duplicate?: boolean;
  conversion?: { gross_amount_minor?: number; original_currency?: string; base_currency?: string; status?: string; risk_reasons_json?: string } | null;
}

export async function conversionWarnings(db: D1Database, scope: { orgId: string; programId: string; envMode: string }, sent: SentSale, res: RecordedSale): Promise<ConversionWarning[]> {
  const warnings: ConversionWarning[] = [];
  const amount = sent.amountMinor ?? sent.grossAmountMinor ?? null;
  const conv = res.conversion;

  if (!res.duplicate && amount === null && sent.eventKind !== "lead" && !sent.lineItems?.length) {
    warnings.push({
      code: "amount_missing",
      message: "No amountMinor was sent, so this order was recorded with an amount of 0. Send amountMinor in minor units (4900 = $49.00). This order id is now used: a corrected request for it is treated as a repeat.",
    });
  }
  // Amounts are comparable only when no conversion took place: a stored sale keeps the program's currency.
  const sameCurrency = conv?.original_currency === conv?.base_currency && (sent.currency ?? "USD").toUpperCase() === conv?.original_currency;
  if (res.duplicate && conv && sameCurrency && amount !== null && typeof conv.gross_amount_minor === "number" && conv.gross_amount_minor !== amount) {
    warnings.push({
      code: "duplicate_with_different_amount",
      message: `This order was already recorded with ${conv.gross_amount_minor}; the new amount (${amount}) was ignored. Use a new order id for a different sale, or refund the first one.`,
    });
  }
  const handle = (sent.referralHandle ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!res.duplicate && handle) {
    const known = await db
      .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND LOWER(referral_handle) = ? AND status = 'active' LIMIT 1")
      .bind(scope.orgId, scope.programId, scope.envMode, handle)
      .first<{ id: string }>();
    if (!known) {
      warnings.push({
        code: "unknown_referral_handle",
        message: `No active partner in ${scope.envMode} mode has the handle '${handle}', so referralHandle was not used. List partners with GET /v1/affiliates.`,
      });
    }
  }
  if (!res.duplicate && conv?.status === "rejected") {
    let rules: string[] = [];
    try {
      const parsed = JSON.parse(conv.risk_reasons_json ?? "[]") as Array<{ ruleCode?: unknown } | string>;
      rules = (Array.isArray(parsed) ? parsed : []).map((r) => (typeof r === "string" ? r : String(r?.ruleCode ?? ""))).filter(Boolean);
    } catch {
      // Unreadable reasons: the warning still says the sale was rejected.
    }
    warnings.push({
      code: "conversion_rejected",
      message: `The sale was recorded but rejected by the fraud checks${rules.length ? ` (${rules.join(", ")})` : ""}, so no commission was created. Review it under Orders, or see https://docs.openfiliate.com/fraud-review.`,
    });
  }
  return warnings;
}
