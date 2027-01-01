import type { D1Database } from "@cloudflare/workers-types";
import { escapeHtml, getLocaleDirection, isMissingSchemaError, normalizeLocale, nullIfMissingSchema, tForLocale, type PartnerEmailCategory } from "@openfiliate/core";

/**
 * Opt-outs a partner makes from the link in an email (the link proves they read that mailbox).
 *
 * - `email_program_optouts`: one program's choice. `opted_out = 1` stops a category for that program;
 *   `opted_out = 0` is an exception the partner made by switching it back on for that program.
 * - `email_optouts`: every program of the workspace ("all programs of this sender"). Links opened before
 *   opt-outs were kept per program wrote here too, so those keep covering everything.
 *
 * The program's own row wins over the workspace-wide one. Neither is removed when a partner is erased:
 * an address that said no stays unmailed, whatever happens to its account.
 */
export interface EmailOptOutKey {
  orgId: string;
  /** Lowercased address. */
  email: string;
  category: PartnerEmailCategory;
}

/** True when this address said no. A database that can't answer throws: the caller must not send. */
export async function isEmailOptedOut(db: D1Database, key: EmailOptOutKey, programId: string | null): Promise<boolean> {
  const own = (
    await db
      .prepare("SELECT program_id, opted_out FROM email_program_optouts WHERE org_id = ? AND email = ? AND category = ? AND (? IS NULL OR program_id = ?) LIMIT 50")
      .bind(key.orgId, key.email, key.category, programId, programId)
      .all<{ program_id: string; opted_out: number }>()
      .catch((err: unknown) => {
        if (isMissingSchemaError(err)) return { results: [] as Array<{ program_id: string; opted_out: number }> };
        throw err;
      })
  ).results;
  if (programId && own[0]) return own[0].opted_out === 1;
  // An email that names no program is held back by any program's opt-out.
  if (own.some((r) => r.opted_out === 1)) return true;
  const everywhere = await db
    .prepare("SELECT 1 AS ok FROM email_optouts WHERE org_id = ? AND email = ? AND category = ? LIMIT 1")
    .bind(key.orgId, key.email, key.category)
    .first()
    .catch(nullIfMissingSchema);
  return Boolean(everywhere);
}

/** Saves an opt-out for one program, or (`programId` null) for every program of the workspace. */
export async function recordEmailOptOut(db: D1Database, key: EmailOptOutKey, programId: string | null, now = Date.now()): Promise<void> {
  if (programId) {
    await db
      .prepare(
        `INSERT INTO email_program_optouts (org_id, email, category, program_id, opted_out, created_at) VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT (org_id, email, category, program_id) DO UPDATE SET opted_out = 1, created_at = excluded.created_at WHERE email_program_optouts.opted_out = 0`,
      )
      .bind(key.orgId, key.email, key.category, programId, now)
      .run();
    return;
  }
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO email_optouts (org_id, email, category, created_at) VALUES (?, ?, ?, ?)").bind(key.orgId, key.email, key.category, now),
    // "All programs" also ends the exceptions made earlier.
    db.prepare("DELETE FROM email_program_optouts WHERE org_id = ? AND email = ? AND category = ? AND opted_out = 0").bind(key.orgId, key.email, key.category),
  ]);
}

/** The partner switched a category back on for one program; their other programs keep their opt-out. */
export async function allowEmailAgain(db: D1Database, key: EmailOptOutKey, programId: string, now = Date.now()): Promise<void> {
  const everywhere = await db
    .prepare("SELECT 1 AS ok FROM email_optouts WHERE org_id = ? AND email = ? AND category = ? LIMIT 1")
    .bind(key.orgId, key.email, key.category)
    .first()
    .catch(nullIfMissingSchema);
  if (everywhere) {
    await db
      .prepare(
        `INSERT INTO email_program_optouts (org_id, email, category, program_id, opted_out, created_at) VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT (org_id, email, category, program_id) DO UPDATE SET opted_out = 0, created_at = excluded.created_at`,
      )
      .bind(key.orgId, key.email, key.category, programId, now)
      .run();
    return;
  }
  await db
    .prepare("DELETE FROM email_program_optouts WHERE org_id = ? AND email = ? AND category = ? AND program_id = ?")
    .bind(key.orgId, key.email, key.category, programId)
    .run();
}

const text = (locale: string | null | undefined, key: string, vars?: Record<string, string>): string => tForLocale(locale, `emails.${key}`, vars);

/** A category in the partner's language, as written in the email footer and on the unsubscribe page. */
export function emailCategoryText(category: PartnerEmailCategory, locale: string | null | undefined): string {
  return text(locale, `optOutCategory${category.charAt(0).toUpperCase()}${category.slice(1)}`);
}

/** The footer of an optional email: why the partner gets it, and how to stop it. */
export function emailOptOutFooter(input: { brandName: string; category: PartnerEmailCategory; locale?: string | null; unsubscribeUrl: string }): { html: string; text: string } {
  const why = text(input.locale, "optOutFooter", { category: emailCategoryText(input.category, input.locale), brand: input.brandName });
  const stop = text(input.locale, "optOutStop");
  const settings = text(input.locale, "optOutFooterSettings");
  return {
    html: `<p dir="${getLocaleDirection(normalizeLocale(input.locale))}" style="color:#686862;font-size:12px">${escapeHtml(why)} <a href="${escapeHtml(input.unsubscribeUrl)}">${escapeHtml(stop)}</a>. ${escapeHtml(settings)}</p>`,
    text: `${why} ${stop}: ${input.unsubscribeUrl}`,
  };
}

export type EmailOptOutPage =
  | { kind: "ask" | "done_program" | "done_all"; brandName: string; category: PartnerEmailCategory; canChooseAll: boolean }
  | { kind: "expired" | "unavailable" };

/** The page behind the "Stop these emails" link. */
export function renderEmailOptOutPage(page: EmailOptOutPage, rawLocale: string | null | undefined): string {
  const locale = normalizeLocale(rawLocale);
  const p = (s: string) => `<p>${escapeHtml(s)}</p>`;
  let title: string;
  let body: string;
  if (!("brandName" in page)) {
    const key = page.kind === "expired" ? "optOutExpired" : "optOutUnavailable";
    title = text(locale, `${key}Title`);
    body = p(text(locale, `${key}Body`));
  } else {
    const vars = { category: emailCategoryText(page.category, locale), brand: page.brandName };
    if (page.kind === "ask") {
      title = text(locale, "optOutAskTitle");
      body = `${p(text(locale, "optOutAskBody", vars))}<form method="post"><button type="submit" name="scope" value="program">${escapeHtml(text(locale, "optOutButtonProgram", vars))}</button>${
        page.canChooseAll
          ? `<button type="submit" name="scope" value="all" class="second">${escapeHtml(text(locale, "optOutButtonAll"))}</button><p class="hint">${escapeHtml(text(locale, "optOutAllHint"))}</p>`
          : ""
      }</form>`;
    } else {
      title = text(locale, "optOutDoneTitle");
      body = p(text(locale, page.kind === "done_all" ? "optOutDoneAll" : "optOutDoneProgram", vars));
    }
  }
  const brand = "brandName" in page ? `<p class="brand">${escapeHtml(page.brandName)}</p>` : "";
  return `<!doctype html><html lang="${locale}" dir="${getLocaleDirection(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 16px;color:#1d1d1b}h1{font-size:22px}button{display:block;width:100%;font:inherit;padding:10px 16px;margin-top:10px;border-radius:8px;border:1px solid #1d1d1b;background:#1d1d1b;color:#fff;cursor:pointer}button.second{background:#fff;color:#1d1d1b}p{line-height:1.5}.brand{font-weight:600;margin:0}.hint{color:#686862;font-size:13px}</style></head><body>${brand}<h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}
