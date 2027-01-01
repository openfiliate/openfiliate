import React, { useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useActionLock } from "@openfiliate/ui";
import { apiFetch } from "../../lib/auth-client";
import { useI18n } from "../../lib/i18n";
import "./console-partner-review.css";

type ReapplyChoice = "30" | "0" | "-1" | "custom";

/**
 * How applications are handled after a decision: when a declined applicant may apply again, and
 * whether unanswered applications close on their own. Applicants with risk signals are never
 * auto-approved (shown here so the merchant knows why someone waits).
 */
export function ApplicationReviewSettings({
  programId,
  canWrite,
  notify,
}: {
  programId: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const fid = useId();
  const { isLocked, runLocked } = useActionLock();
  const q = useQuery({
    queryKey: ["guardrails", "review", programId],
    queryFn: () =>
      apiFetch<{ data: { reapply_cooldown_days?: number | null; pending_auto_expire_days?: number | null; require_business_email?: number | null; onboarding_emails?: number | null; ai_screening_criteria?: string | null } | null }>(
        `/v1/programs/${programId}/guardrails`,
      ),
  });
  const [choice, setChoice] = useState<ReapplyChoice>("30");
  const [customDays, setCustomDays] = useState(14);
  const [expireOn, setExpireOn] = useState(false);
  const [expireDays, setExpireDays] = useState(30);
  const [businessEmailOnly, setBusinessEmailOnly] = useState(false);
  const [onboardingEmails, setOnboardingEmails] = useState(true);
  const [aiCriteria, setAiCriteria] = useState("");

  useEffect(() => {
    const g = q.data?.data;
    const rc = g?.reapply_cooldown_days ?? null;
    if (rc === null || rc === 30) setChoice("30");
    else if (rc === 0) setChoice("0");
    else if (rc === -1) setChoice("-1");
    else {
      setChoice("custom");
      setCustomDays(rc);
    }
    setExpireOn(g?.pending_auto_expire_days != null);
    setExpireDays(g?.pending_auto_expire_days ?? 30);
    setBusinessEmailOnly(g?.require_business_email === 1);
    setOnboardingEmails(g?.onboarding_emails !== 0);
    setAiCriteria(g?.ai_screening_criteria ?? "");
  }, [q.data]);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    void runLocked(`review-settings-${programId}`, async () => {
      try {
        await apiFetch(`/v1/programs/${programId}/guardrails`, {
          method: "PUT",
          body: JSON.stringify({
            reapplyCooldownDays: choice === "custom" ? customDays : Number(choice),
            pendingAutoExpireDays: expireOn ? expireDays : null,
            requireBusinessEmail: businessEmailOnly,
            onboardingEmails,
            aiScreeningCriteria: aiCriteria.trim() || null,
          }),
        });
        qc.invalidateQueries({ queryKey: ["guardrails"] });
        notify(t("reviewSettings.saved", undefined, "Application settings saved."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("reviewSettings.failed", undefined, "Couldn't save application settings."), "error");
      }
    });
  };

  return (
    <section className="of-card of-stack ofrv-settings" data-testid="application-review-settings" aria-labelledby={`${fid}-title`}>
      <h3 className="of-card-title" id={`${fid}-title`}>
        {t("reviewSettings.title", undefined, "Applications")}
      </h3>
      <p className="of-muted ofrv-meta">
        {t(
          "reviewSettings.riskNote",
          undefined,
          "Even with auto-approve on, applicants with a throwaway email, your company's domain, a ban in another program or a duplicate account wait for you, with the reason shown.",
        )}
      </p>
      <form className="of-stack" onSubmit={save}>
        <fieldset className="ofrv-fieldset" disabled={!canWrite}>
          <legend className="of-label">{t("reviewSettings.reapplyLegend", undefined, "Declined applicants can apply again")}</legend>
          {(
            [
              ["30", t("reviewSettings.reapply30", undefined, "After 30 days (recommended)")],
              ["0", t("reviewSettings.reapplyNow", undefined, "Right away")],
              ["custom", t("reviewSettings.reapplyCustom", undefined, "After a number of days")],
              ["-1", t("reviewSettings.reapplyNever", undefined, "Never")],
            ] as Array<[ReapplyChoice, string]>
          ).map(([val, label]) => (
            <label key={val} className="ofrv-radio">
              <input type="radio" name={`${fid}-reapply`} value={val} checked={choice === val} onChange={() => setChoice(val)} /> {label}
              {val === "custom" && choice === "custom" && (
                <input
                  type="number"
                  className="of-input ofrv-days"
                  min={1}
                  max={365}
                  value={customDays}
                  aria-label={t("reviewSettings.days", undefined, "Days")}
                  onChange={(e) => setCustomDays(Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))))}
                />
              )}
            </label>
          ))}
        </fieldset>
        <label className="ofrv-radio">
          <input type="checkbox" disabled={!canWrite} checked={expireOn} onChange={(e) => setExpireOn(e.target.checked)} />
          <span>
            {t("reviewSettings.expire", undefined, "Close applications nobody answered after")}{" "}
            <input
              type="number"
              className="of-input ofrv-days"
              min={3}
              max={365}
              disabled={!canWrite || !expireOn}
              value={expireDays}
              aria-label={t("reviewSettings.days", undefined, "Days")}
              onChange={(e) => setExpireDays(Math.max(3, Math.min(365, Math.round(Number(e.target.value) || 3))))}
            />{" "}
            {t("reviewSettings.daysSuffix", undefined, "days")}
          </span>
        </label>
        <label className="ofrv-radio">
          <input type="checkbox" disabled={!canWrite} checked={businessEmailOnly} onChange={(e) => setBusinessEmailOnly(e.target.checked)} />
          <span>
            {t(
              "reviewSettings.businessEmailOnly",
              undefined,
              "Only accept work emails (no Gmail, Outlook, Yahoo and similar). Partners you invite are not affected.",
            )}
          </span>
        </label>
        <label className="ofrv-radio">
          <input type="checkbox" disabled={!canWrite} checked={onboardingEmails} onChange={(e) => setOnboardingEmails(e.target.checked)} />
          <span>
            {t(
              "reviewSettings.onboardingEmails",
              undefined,
              "Send new partners getting-started tips: a reminder to share their link if it isn't used after 3 days, and a check-in after 2 weeks without a sale.",
            )}
          </span>
        </label>
        <label className="of-stack" style={{ gap: 4 }}>
          <span>{t("reviewSettings.aiCriteria", undefined, "AI fit check (optional): describe your ideal partner")}</span>
          <textarea
            className="of-input"
            rows={3}
            maxLength={1500}
            disabled={!canWrite}
            value={aiCriteria}
            placeholder={t("reviewSettings.aiCriteriaPlaceholder", undefined, "e.g. Tech reviewers on YouTube or TikTok with 10k+ followers, posting at least weekly. No coupon or cashback sites.")}
            onChange={(e) => setAiCriteria(e.target.value)}
          />
          <span className="of-muted ofrv-meta">
            {t(
              "reviewSettings.aiCriteriaNote",
              undefined,
              "Each new application gets an advisory fit score and a one-line reason from Cloudflare Workers AI, shown on the applicant's page. It never approves or rejects anyone. Leave empty to turn it off.",
            )}
          </span>
        </label>
        <p className="of-muted ofrv-meta">
          {t(
            "reviewSettings.digestNote",
            undefined,
            "We email you once a day while applications wait more than 2 days. Closed applicants are told they can apply again.",
          )}
        </p>
        <div>
          <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={!canWrite || isLocked(`review-settings-${programId}`)}>
            {t("reviewSettings.save", undefined, "Save application settings")}
          </button>
        </div>
      </form>
    </section>
  );
}
