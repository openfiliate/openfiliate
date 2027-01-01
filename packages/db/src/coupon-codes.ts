/** Which program a promo code is for. */
export interface CouponCodeScope {
  orgId: string;
  programId: string;
  envMode: "live" | "test";
}

/**
 * Whether another program of the workspace has this code. A checkout can't tell two programs' identical codes apart,
 * so one brand's sale would be credited to the other brand's partner. Ask before creating any code a person typed.
 */
export async function couponCodeInOtherProgram(db: D1Database, scope: CouponCodeScope, code: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT id FROM coupons WHERE org_id = ? AND program_id != ? AND env_mode = ? AND code = ? LIMIT 1")
    .bind(scope.orgId, scope.programId, scope.envMode, code)
    .first<{ id: string }>();
  return Boolean(row);
}

/**
 * A generated code ("MAYA20") that no other program of the workspace uses: the partner's own letters are added when
 * one does. The same partner always gets the same letters, so an automation that runs twice still finds its own code
 * taken instead of issuing a second one.
 */
export async function generatedCouponCode(
  db: D1Database,
  scope: CouponCodeScope & { affiliateId: string },
  code: string,
  maxLength = 24,
): Promise<string> {
  const letters = scope.affiliateId.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  for (const extra of ["", letters.slice(-2), letters.slice(-4), letters.slice(-6)]) {
    const candidate = `${code.slice(0, maxLength - extra.length)}${extra}`;
    if (!(await couponCodeInOtherProgram(db, scope, candidate))) return candidate;
  }
  return code;
}

/** What a person is told when the code they typed belongs to another program. */
export const otherProgramCodeMessage = (code: string) =>
  `${code} is already used by another program in this workspace; pick a different code`;
