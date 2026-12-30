/**
 * What to do about an API error, for programs and coding agents that act on it without a person reading
 * the docs. The advice is the "Fix" column of the public error-codes page (docs-guides-reference.ts), so
 * an API answer and the documentation always say the same thing.
 */
import { DOC_GUIDES_CATALOG, docTableRowAnchors, interpolateDocTokens } from "./docs-catalog.js";

export interface ApiErrorHint {
  /** True when sending the same request again, unchanged and with the same `Idempotency-Key`, may work. */
  retryable: boolean;
  /** One or two plain sentences: what to change, or how to retry. */
  next_step: string;
}

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Codes whose status looks permanent (4xx) but clear up on their own, and the reverse. */
const RETRYABLE_CODES = new Set(["idempotency_in_progress"]);
const NOT_RETRYABLE_CODES = new Set(["server_misconfigured_signing_secret"]);

let fixes: Map<string, string> | null = null;

/** Markdown to plain text: links keep their address, since the reader may want to fetch it. */
function plain(text: string): string {
  return interpolateDocTokens(text)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .trim();
}

function fixFor(code: string): string | undefined {
  if (!fixes) {
    fixes = new Map();
    for (const section of DOC_GUIDES_CATALOG.find((g) => g.id === "errors")?.sections ?? []) {
      const table = section.table;
      if (!table) continue;
      const fixColumn = table.headers.indexOf("Fix");
      if (fixColumn < 0) continue;
      for (const row of table.rows) {
        for (const anchor of docTableRowAnchors(table, row)) {
          if (!fixes.has(anchor) && row[fixColumn]) fixes.set(anchor, plain(row[fixColumn]!));
        }
      }
    }
  }
  return fixes.get(code);
}

export function apiErrorHint(code: string, status: number, retryAfterSeconds?: number | null): ApiErrorHint {
  const retryable = !NOT_RETRYABLE_CODES.has(code) && (RETRYABLE_CODES.has(code) || RETRYABLE_STATUSES.has(status));
  const documented = fixFor(code);
  if (documented) return { retryable, next_step: documented };
  if (retryable) {
    const wait = retryAfterSeconds && retryAfterSeconds > 0 ? `Wait ${retryAfterSeconds} seconds` : "Wait a few seconds";
    return { retryable, next_step: `${wait}, then send the same request again with the same Idempotency-Key.` };
  }
  if (status === 401) return { retryable, next_step: "Send a valid key or token as Authorization: Bearer <key>. GET /v1/whoami shows what a credential can do." };
  if (status === 403) return { retryable, next_step: "This credential may not do that. Use one with the needed scope, or ask a workspace owner." };
  if (status === 404) return { retryable, next_step: "Check the ID, and that you use a live key for live data and a test key for test data." };
  return { retryable, next_step: "Change the request as the message says; sending it again unchanged will fail again." };
}
