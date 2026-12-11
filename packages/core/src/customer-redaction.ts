const REDACTED_CUSTOMER = "customer [redacted]";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replaces `customer <id>` mentions in a ledger memo (e.g. "Re-attributed customer shp_cus_a@b.co to
 * @handle") for the given customer ids, or for every id starting with `idPrefix`. An id only matches
 * as a whole word, so erasing `shp_cus_12` never touches `shp_cus_123`. Returns the memo unchanged when
 * nothing matched.
 */
export function redactCustomerMentions(
  memo: string,
  opts: { customerIds?: readonly string[]; idPrefix?: string },
): string {
  if (!memo || !memo.includes("customer ")) return memo;
  let out = memo;
  for (const raw of opts.customerIds ?? []) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id) continue;
    out = out.replace(new RegExp(`customer ${escapeRegExp(id)}(?=\\s|$)`, "g"), REDACTED_CUSTOMER);
  }
  const prefix = (opts.idPrefix ?? "").trim();
  if (prefix) {
    out = out.replace(new RegExp(`customer ${escapeRegExp(prefix)}\\S*`, "g"), REDACTED_CUSTOMER);
  }
  return out;
}
