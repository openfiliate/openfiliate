import type { CommissionRuleRow } from "@openfiliate/db";

/** The default commission rule shown to everyone. A rate for some countries only is never shown as everyone's. */
export async function publicDefaultRule(db: D1Database, programId: string): Promise<CommissionRuleRow | null> {
  return db
    .prepare(
      "SELECT * FROM commission_rules WHERE program_id = ? AND scope_type = 'program_default' AND active = 1 AND country_codes_json IS NULL ORDER BY priority DESC LIMIT 1",
    )
    .bind(programId)
    .first<CommissionRuleRow>()
    .catch(() => null);
}
