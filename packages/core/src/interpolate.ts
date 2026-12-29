/**
 * Fills in a translated text.
 *
 * - `{{name}}` is replaced by the value.
 * - `{{count|partner|partners}}` is replaced by the first form when the value takes the language's
 *   singular, otherwise by the second ("{{count}} {{count|partner|partners}}" gives "1 partner",
 *   "3 partners"; French uses the singular for 0 too). For texts that need more than two forms
 *   (Arabic), use separate `_one` / `_few` / … keys instead.
 */
export function interpolateTemplate(
  template: string,
  vars?: Record<string, string | number | null | undefined>,
  locale?: string | null,
): string {
  if (!vars) return template;
  return template.replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*(?:\|([^{}|]*)\|([^{}|]*))?\}\}/g,
    (_match, key: string, one: string | undefined, other: string | undefined) => {
      const val = vars[key];
      if (one !== undefined && other !== undefined) return isSingular(val, locale) ? one : other;
      return val === undefined || val === null ? "" : String(val);
    },
  );
}

function isSingular(value: string | number | null | undefined, locale: string | null | undefined): boolean {
  // A count may already be formatted for display ("1.204"): only plain digits are read as a number.
  const n = typeof value === "number" ? value : /^\d+$/.test(String(value ?? "")) ? Number(value) : NaN;
  if (!Number.isFinite(n)) return false;
  try {
    return new Intl.PluralRules(locale || "en").select(n) === "one";
  } catch {
    return n === 1;
  }
}
