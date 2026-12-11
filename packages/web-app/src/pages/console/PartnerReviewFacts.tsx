import React from "react";
import { useI18n } from "../../lib/i18n";
import "./console-partner-review.css";

/** Fields the partner list/drawer API returns that help a merchant decide and follow up. */
export interface PartnerReviewFactsInput {
  status: string;
  rejection_reason?: string | null;
  application_answers_json?: string | null;
  risk_flags_json?: string | null;
  last_seen_at?: number | null;
  terms_accepted_at?: number | null;
}

/** Status reason written when a partner leaves a program themselves (partner portal). */
export const PARTNER_LEFT_PREFIX = "Partner left the program";

export function isPartnerWhoLeft(p: { status: string; rejection_reason?: string | null }): boolean {
  return p.status === "paused" && (p.rejection_reason ?? "").startsWith(PARTNER_LEFT_PREFIX);
}

export function parseApplicationAnswers(raw: string | null | undefined): Array<[string, string]> {
  if (!raw) return [];
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return [];
    return Object.entries(obj)
      .map(([k, v]) => [k, typeof v === "string" ? v : v == null ? "" : JSON.stringify(v)] as [string, string])
      .filter(([, v]) => v.trim() !== "");
  } catch {
    return [];
  }
}

export function parseRiskFlags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Review context for one partner: why they were paused/declined/left, why auto-approval held them,
 * what they wrote in their application (including the marketplace `note`), last seen and terms.
 */
export function PartnerReviewFacts({ partner }: { partner: PartnerReviewFactsInput }) {
  const { t, locale } = useI18n();
  const answers = parseApplicationAnswers(partner.application_answers_json);
  const flags = parseRiskFlags(partner.risk_flags_json);
  const left = isPartnerWhoLeft(partner);
  const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(locale || undefined, { year: "numeric", month: "short", day: "numeric" });
  const flagLabel = (f: string): string =>
    ({
      disposable_email: t("partnerReview.flagDisposable", undefined, "Throwaway email address"),
      brand_email_domain: t("partnerReview.flagBrandDomain", undefined, "Uses your company's email domain"),
      banned_elsewhere: t("partnerReview.flagBanned", undefined, "Banned in another of your programs"),
      duplicate_email_alias: t("partnerReview.flagAlias", undefined, "Variant of an existing partner's email"),
      shared_network: t("partnerReview.flagNetwork", undefined, "Same network as an existing partner"),
    })[f] ?? f.replace(/_/g, " ");
  const answerLabel = (k: string): string =>
    k === "note" ? t("partnerReview.answerNote", undefined, "Note from the applicant") : k.replace(/_/g, " ");

  const statusNote =
    partner.status === "paused" && partner.rejection_reason
      ? left
        ? t("partnerReview.left", { reason: partner.rejection_reason }, "{{reason}}. They are still paid what they earned.")
        : t("partnerReview.pausedBecause", { reason: partner.rejection_reason }, "Paused: {{reason}}")
      : null;
  const hasMeta = partner.last_seen_at != null || partner.terms_accepted_at != null;
  if (!statusNote && flags.length === 0 && answers.length === 0 && !hasMeta) return null;

  return (
    <div className="ofrv" data-testid="partner-review-facts">
      {statusNote && (
        <p className={`ofrv-note ${left ? "ofrv-note-left" : ""}`} role="note">
          {statusNote}
        </p>
      )}
      {flags.length > 0 && (
        <div className="ofrv-flags" role="note">
          <strong>{t("partnerReview.flagsTitle", undefined, "Held for manual review")}</strong>
          <ul>
            {flags.map((f) => (
              <li key={f}>{flagLabel(f)}</li>
            ))}
          </ul>
        </div>
      )}
      {answers.length > 0 && (
        <dl className="ofrv-answers">
          <dt className="ofrv-heading">{t("console.applicationAnswers", undefined, "Answers from their application")}</dt>
          {answers.map(([k, v]) => (
            <div key={k} className="ofrv-answer">
              <dt>{answerLabel(k)}</dt>
              <dd dir="auto">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {hasMeta && (
        <p className="ofrv-meta">
          {partner.last_seen_at != null
            ? t("partnerReview.lastSeen", { date: fmtDate(partner.last_seen_at) }, "Last seen {{date}}")
            : t("partnerReview.neverSeen", undefined, "Hasn't opened their portal yet")}
          {" · "}
          {partner.terms_accepted_at != null
            ? t("partnerReview.termsSigned", { date: fmtDate(partner.terms_accepted_at) }, "Signed terms {{date}}")
            : t("partnerReview.termsNotSigned", undefined, "Hasn't signed your partner agreement")}
        </p>
      )}
    </div>
  );
}
