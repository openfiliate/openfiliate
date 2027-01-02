import React, { useState } from "react";
import { CurrencyAmountInput } from "./ConsolePrimitives";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;

export interface LandingPageData {
  hero: { label: string; title: string; intro: string };
  about: string;
  features: string[];
  faqs: Array<{ q: string; a: string }>;
  calculator: { enabled: boolean; averageSaleMinor: number };
}

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");

const money = (minor: number, currency: string, locale?: string) => {
  try {
    const nf = new Intl.NumberFormat(locale || undefined, { style: "currency", currency, maximumFractionDigits: 0 });
    const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return nf.format(minor / 10 ** digits);
  } catch {
    return `${Math.round(minor / 100)} ${currency}`;
  }
};

/**
 * Public recruiting page above the partner sign-up (published by the brand). Rewards come from the
 * program's real terms; the calculator estimates a month from the brand's average sale and the rate.
 */
export function ProgramLanding({
  t,
  page,
  commissionSummary,
  buyerDiscountLabel,
  ratePct,
  flatAmountMinor,
  currency,
  locale,
  onApply,
}: {
  t: T;
  page: LandingPageData;
  commissionSummary?: string | null;
  buyerDiscountLabel?: string | null;
  /** Percentage rate per sale (null for flat-amount programs). */
  ratePct?: number | null;
  flatAmountMinor?: number | null;
  currency: string;
  locale?: string;
  onApply: () => void;
}) {
  const [sales, setSales] = useState("10");
  const n = Math.max(0, Math.min(100_000, Math.round(Number(sales) || 0)));
  const perSale = ratePct != null && ratePct > 0 ? Math.round((page.calculator.averageSaleMinor * ratePct) / 100) : flatAmountMinor && flatAmountMinor > 0 ? flatAmountMinor : 0;
  const showCalc = page.calculator.enabled && perSale > 0 && (ratePct == null || page.calculator.averageSaleMinor > 0);
  return (
    <section className="of-stack" style={{ gap: 16, marginBottom: 18 }} aria-labelledby="of-landing-title" data-testid="program-landing">
      <div className="of-stack" style={{ gap: 8 }}>
        {page.hero.label && (
          <span className="of-muted" style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>
            {page.hero.label}
          </span>
        )}
        <h2 id="of-landing-title" style={{ margin: 0, fontSize: 26, lineHeight: 1.2 }}>
          {page.hero.title}
        </h2>
        {page.hero.intro && <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{page.hero.intro}</p>}
      </div>
      {(commissionSummary || buyerDiscountLabel) && (
        <div className="of-card of-stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 14 }}>{t("programLanding.rewards", undefined, "Rewards")}</strong>
          {commissionSummary && <span>{commissionSummary}</span>}
          {buyerDiscountLabel && <span>{t("programLanding.buyerDiscount", { discount: buyerDiscountLabel }, "Your audience gets {{discount}}")}</span>}
          <div>
            <button type="button" className="of-btn of-btn-primary of-btn-sm" onClick={onApply}>
              {t("programLanding.apply", undefined, "Apply today")}
            </button>
          </div>
        </div>
      )}
      {page.about && (
        <div className="of-stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 15 }}>{t("programLanding.about", undefined, "About")}</strong>
          <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{page.about}</p>
        </div>
      )}
      {page.features.length > 0 && (
        <ul style={{ margin: 0, paddingInlineStart: 20 }}>
          {page.features.map((f, i) => (
            <li key={i}>{f}</li>
          ))}
        </ul>
      )}
      {showCalc && (
        <div className="of-card of-stack" style={{ gap: 8 }}>
          <strong style={{ fontSize: 14 }}>{t("programLanding.calculator", undefined, "Earnings calculator")}</strong>
          <label className="of-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 14 }}>
            <input
              className="of-input"
              type="number"
              min={0}
              max={100000}
              style={{ width: 90 }}
              value={sales}
              aria-label={t("programLanding.salesPerMonth", undefined, "Sales per month")}
              onChange={(e) => setSales(valueOf(e))}
            />
            {t("programLanding.salesPerMonth", undefined, "Sales per month")}
          </label>
          <span style={{ fontSize: 18, fontWeight: 700 }}>
            {t("programLanding.youCouldEarn", { amount: money(perSale * n, currency, locale) }, "You could earn about {{amount}} a month")}
          </span>
          <span className="of-muted" style={{ fontSize: 12 }}>
            {t("programLanding.calculatorNote", undefined, "An estimate from the brand's average sale; actual earnings depend on real sales.")}
          </span>
        </div>
      )}
      {page.faqs.length > 0 && (
        <div className="of-stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 15 }}>{t("programLanding.faqs", undefined, "Questions")}</strong>
          {page.faqs.map((f, i) => (
            <details key={i} className="of-card" style={{ padding: "8px 12px" }}>
              <summary style={{ cursor: "pointer", fontWeight: 600 }}>{f.q}</summary>
              <p style={{ margin: "6px 0 0", whiteSpace: "pre-wrap" }}>{f.a}</p>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}

/** Console editor for the program's recruiting page, with an AI draft from the website. */
export function LandingPageEditor({
  t,
  apiFetch,
  programId,
  canWrite,
  notify,
  previewUrl,
  onPreview,
}: {
  t: T;
  apiFetch: <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
  programId: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  previewUrl?: string;
  /** Opens the page of a program that isn't open yet; its plain address shows nothing. */
  onPreview?: () => void;
}) {
  type Page = LandingPageData & { enabled: boolean };
  const [page, setPage] = useState<Page | null>(null);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [terms, setTerms] = useState<{ reward: string | null; currency: string }>({ reward: null, currency: "USD" });
  const [busy, setBusy] = useState(false);
  const base = `/v1/programs/${encodeURIComponent(programId)}/landing-page`;
  React.useEffect(() => {
    apiFetch<{ data: Page; aiAvailable: boolean; commissionSummary?: string | null; currency?: string }>(base)
      .then((r) => {
        setPage(r.data);
        setAiAvailable(r.aiAvailable);
        setTerms({ reward: r.commissionSummary ?? null, currency: r.currency ?? "USD" });
      })
      .catch(() => setPage(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  if (!page) return null;
  const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
  const faqText = page.faqs.map((f) => `${f.q}\n${f.a}`).join("\n\n");
  const parseFaqs = (s: string) =>
    s
      .split(/\n\s*\n/)
      .map((block) => {
        const [q, ...rest] = block.split("\n");
        return { q: (q ?? "").trim(), a: rest.join("\n").trim() };
      })
      .filter((f) => f.q && f.a);
  const save = (next: Page, msg: string) => {
    setBusy(true);
    apiFetch<{ data: Page }>(base, { method: "PUT", body: JSON.stringify(next) })
      .then((r) => {
        setPage(r.data);
        notify(msg);
      })
      .catch((err) => notify(err instanceof Error && err.message ? err.message : t("programLanding.saveFailed", undefined, "Couldn't save the page."), "error"))
      .finally(() => setBusy(false));
  };
  const field = (label: string, el: React.ReactNode) => (
    <label className="of-stack" style={{ gap: 4 }}>
      <span style={{ fontSize: 12.5 }}>{label}</span>
      {el}
    </label>
  );
  return (
    <section className="of-card of-stack" style={{ gap: 10 }} aria-labelledby="of-landing-editor-title" data-testid="landing-editor">
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <h3 id="of-landing-editor-title" className="of-card-title" style={{ margin: 0 }}>
          {t("programLanding.editorTitle", undefined, "Recruiting page")}
        </h3>
        {canWrite && aiAvailable && (
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              apiFetch<{ data: Page }>(`${base}/draft`, { method: "POST", body: "{}" })
                .then((r) => {
                  setPage({ ...r.data, enabled: page.enabled, calculator: page.calculator.averageSaleMinor ? page.calculator : r.data.calculator });
                  notify(t("programLanding.drafted", undefined, "Draft ready. Review it, then save."));
                })
                .catch((err) => notify(err instanceof Error && err.message ? err.message : t("programLanding.saveFailed", undefined, "Couldn't save the page."), "error"))
                .finally(() => setBusy(false));
            }}
          >
            {t("programLanding.draftWithAi", undefined, "Draft with AI from my website")}
          </button>
        )}
      </div>
      <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
        {t(
          "programLanding.editorIntro",
          undefined,
          "Shown above the partner sign-up form. Rewards are taken from your commission settings automatically. Plain text only.",
        )}
      </p>
      {terms.reward && (
        <p role="note" style={{ margin: 0, fontSize: 13 }} data-testid="landing-reward-note">
          {t(
            "programLanding.rewardNote",
            { reward: terms.reward },
            "Shown to partners as the reward, from your commission settings: {{reward}}. Make sure your title and introduction say the same.",
          )}
        </p>
      )}
      {field(
        t("programLanding.fieldLabel", undefined, "Small label"),
        <input className="of-input" maxLength={40} disabled={!canWrite} value={page.hero.label} onChange={(e) => setPage({ ...page, hero: { ...page.hero, label: valueOf(e) } })} />,
      )}
      {field(
        t("programLanding.fieldTitle", undefined, "Title"),
        <input className="of-input" maxLength={120} disabled={!canWrite} value={page.hero.title} onChange={(e) => setPage({ ...page, hero: { ...page.hero, title: valueOf(e) } })} />,
      )}
      {field(
        t("programLanding.fieldIntro", undefined, "Introduction"),
        <textarea className="of-input" rows={3} maxLength={600} disabled={!canWrite} value={page.hero.intro} onChange={(e) => setPage({ ...page, hero: { ...page.hero, intro: valueOf(e) } })} />,
      )}
      {field(
        t("programLanding.fieldAbout", undefined, "About your product"),
        <textarea className="of-input" rows={3} maxLength={2000} disabled={!canWrite} value={page.about} onChange={(e) => setPage({ ...page, about: valueOf(e) })} />,
      )}
      {field(
        t("programLanding.fieldFeatures", undefined, "Features (one per line)"),
        <textarea className="of-input" rows={4} disabled={!canWrite} value={page.features.join("\n")} onChange={(e) => setPage({ ...page, features: lines(valueOf(e)) })} />,
      )}
      {field(
        t("programLanding.fieldFaqs", undefined, "Questions (question on the first line, answer below, blank line between)"),
        <textarea className="of-input" rows={6} disabled={!canWrite} defaultValue={faqText} key={faqText} onBlur={(e) => setPage({ ...page, faqs: parseFaqs(valueOf(e)) })} />,
      )}
      <div className="of-row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <label className="of-row" style={{ gap: 6, fontSize: 13 }}>
          <input
            type="checkbox"
            disabled={!canWrite}
            checked={page.calculator.enabled}
            onChange={(e) => setPage({ ...page, calculator: { ...page.calculator, enabled: Boolean((e.target as { checked?: unknown }).checked) } })}
          />
          {t("programLanding.fieldCalculator", undefined, "Show an earnings calculator")}
        </label>
        <label className="of-row" style={{ gap: 6, fontSize: 13 }}>
          {t("programLanding.fieldAverageSale", undefined, "Average sale")} ({terms.currency})
          <CurrencyAmountInput
            style={{ width: 120 }}
            disabled={!canWrite}
            currency={terms.currency}
            valueMinor={page.calculator.averageSaleMinor}
            onChangeMinor={(averageSaleMinor) => setPage({ ...page, calculator: { ...page.calculator, averageSaleMinor } })}
          />
        </label>
      </div>
      {canWrite && (
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="of-btn of-btn-sm" disabled={busy} onClick={() =>
              save(
                { ...page },
                page.enabled
                  ? t("programLanding.saved", undefined, "Page saved.")
                  : t("programLanding.savedDraft", undefined, "Saved, but not public yet. Choose “Save and publish” to show it."),
              )
            }
          >
            {t("programLanding.save", undefined, "Save")}
          </button>
          <button
            type="button"
            className="of-btn of-btn-primary of-btn-sm"
            disabled={busy || !page.hero.title.trim()}
            onClick={() =>
              save({ ...page, enabled: !page.enabled }, page.enabled ? t("programLanding.unpublished", undefined, "Page hidden.") : t("programLanding.published", undefined, "Page published."))
            }
          >
            {page.enabled ? t("programLanding.unpublish", undefined, "Hide page") : t("programLanding.publish", undefined, "Save and publish")}
          </button>
          {onPreview ? (
            <button type="button" className="of-btn of-btn-sm of-btn-ghost" onClick={onPreview}>
              {t("programLanding.view", undefined, "View sign-up page")}
            </button>
          ) : previewUrl && (
            <a className="of-btn of-btn-sm of-btn-ghost" href={previewUrl} target="_blank" rel="noopener noreferrer">
              {t("programLanding.view", undefined, "View sign-up page")}
            </a>
          )}
        </div>
      )}
    </section>
  );
}
