import React, { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/auth-client";
import { useI18n } from "../../lib/i18n";

export type TierPolicyGroup = {
  id: string;
  name: string;
  one_time_purchase_policy?: string | null;
  first_purchase_window_days?: number | null;
  refund_clawback_policy?: string | null;
  refund_clawback_days?: number | null;
};

/**
 * A tier's own commission rules (one-time purchases, first-payment window, refunds). "Same as
 * program" stores nothing, so the tier follows later program changes. Each change saves at once.
 */
export function TierPolicyControls({
  programId,
  group,
  disabled,
  notify,
}: {
  programId: string;
  group: TierPolicyGroup;
  disabled: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const savedWindow = group.first_purchase_window_days ?? null;
  const [windowValue, setWindowValue] = useState(savedWindow === null ? "" : String(savedWindow));
  const savedDays = group.refund_clawback_days ?? null;
  const [daysValue, setDaysValue] = useState(savedDays === null ? "" : String(savedDays));
  useEffect(() => setWindowValue(savedWindow === null ? "" : String(savedWindow)), [savedWindow]);
  useEffect(() => setDaysValue(savedDays === null ? "" : String(savedDays)), [savedDays]);

  const custom =
    Boolean(group.one_time_purchase_policy) || savedWindow !== null || Boolean(group.refund_clawback_policy);
  const idp = `tier-pol-${group.id}`;

  const patch = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await apiFetch(`/v1/programs/${programId}/groups/${group.id}`, { method: "PATCH", body: JSON.stringify(body) });
      await qc.invalidateQueries({ queryKey: ["aff-groups"] });
      notify(t("console.tierRulesSaved", { name: group.name }, "Saved the rules for {{name}}."));
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : t("console.tierRulesFailed", undefined, "Couldn't save the tier's rules."), "error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveWindow = async () => {
    const raw = windowValue.trim();
    const next = raw === "" ? null : Number(raw);
    if (next === savedWindow) return;
    if (next !== null && (!Number.isInteger(next) || next < 0 || next > 3650)) {
      notify(t("console.tierWindowInvalid", undefined, "Use a whole number of days from 0 to 3650, or leave it blank."), "error");
      setWindowValue(savedWindow === null ? "" : String(savedWindow));
      return;
    }
    if (!(await patch({ firstPurchaseWindowDays: next }))) setWindowValue(savedWindow === null ? "" : String(savedWindow));
  };

  const saveRefund = async (policy: string, daysRaw: string) => {
    if (policy === "within_days") {
      const n = Number(daysRaw.trim());
      if (!daysRaw.trim() || !Number.isInteger(n) || n < 1 || n > 3650) {
        // Wait for a valid number of days before saving.
        return;
      }
      await patch({ refundClawbackPolicy: "within_days", refundClawbackDays: n });
      return;
    }
    await patch({ refundClawbackPolicy: policy || null });
  };

  const [refundChoice, setRefundChoice] = useState(group.refund_clawback_policy ?? "");
  useEffect(() => setRefundChoice(group.refund_clawback_policy ?? ""), [group.refund_clawback_policy]);
  const off = disabled || busy;

  return (
    <details className="of-hp-tier-rules" data-testid={`tier-rules-${group.id}`} style={{ flexBasis: "100%" }}>
      <summary style={{ cursor: "pointer", fontSize: 12.5 }}>
        {custom
          ? t("console.tierRulesCustom", undefined, "Commission rules: custom for this tier")
          : t("console.tierRulesDefault", undefined, "Commission rules: same as the program")}
      </summary>
      <div className="of-grid-3" style={{ gap: 8, marginTop: 6, alignItems: "start" }}>
        <div className="of-field">
          <label className="of-label" htmlFor={`${idp}-onetime`}>
            {t("programsPage.oneTimeLabel", undefined, "One-time purchases (credit packs, add-ons)")}
          </label>
          <select
            id={`${idp}-onetime`}
            className="of-select"
            disabled={off}
            value={group.one_time_purchase_policy ?? ""}
            onChange={(e) => void patch({ oneTimePurchasePolicy: e.target.value || null })}
          >
            <option value="">{t("console.tierSameAsProgram", undefined, "Same as the program")}</option>
            <option value="as_payment">{t("programsPage.oneTimeAsPayment", undefined, "Earn commission like any payment")}</option>
            <option value="first_purchase_only">{t("programsPage.oneTimeFirstOnly", undefined, "Earn only as the customer's first purchase")}</option>
            <option value="exclude">{t("programsPage.oneTimeExclude", undefined, "Never earn (subscriptions only)")}</option>
          </select>
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={`${idp}-window`}>
            {t("programsPage.firstPurchaseLabel", undefined, "First payment must come within (days)")}
          </label>
          <input
            id={`${idp}-window`}
            className="of-input"
            type="number"
            inputMode="numeric"
            min={0}
            max={3650}
            placeholder={t("console.tierSameAsProgram", undefined, "Same as the program")}
            value={windowValue}
            disabled={off}
            onChange={(e) => setWindowValue(e.target.value)}
            onBlur={() => void saveWindow()}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            aria-describedby={`${idp}-window-help`}
          />
          <span id={`${idp}-window-help`} className="of-hp-field-help">
            {t("console.tierWindowHelp", undefined, "Blank = same as the program. 0 = no limit for this tier.")}
          </span>
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={`${idp}-refund`}>
            {t("programsPage.refundLabel", undefined, "When a sale is refunded")}
          </label>
          <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <select
                        style={{ flex: "1 1 100%" }}
              id={`${idp}-refund`}
              className="of-select"
              disabled={off}
              value={refundChoice}
              onChange={(e) => {
                setRefundChoice(e.target.value);
                void saveRefund(e.target.value, daysValue);
              }}
            >
              <option value="">{t("console.tierSameAsProgram", undefined, "Same as the program")}</option>
              <option value="always">{t("programsPage.refundAlways", undefined, "Take back the commission, even after it's paid")}</option>
              <option value="until_paid">{t("programsPage.refundUntilPaid", undefined, "Take it back only before it's paid")}</option>
              <option value="within_days">{t("programsPage.refundWithinDays", undefined, "Take it back only within a set number of days")}</option>
            </select>
            {refundChoice === "within_days" && (
              <>
              <input
                className="of-input"
                style={{ width: 72 }}
                type="number"
                inputMode="numeric"
                min={1}
                max={3650}
                value={daysValue}
                disabled={off}
                aria-label={t("programsPage.refundDaysLabel", undefined, "Days after the sale")}
                onChange={(e) => setDaysValue(e.target.value)}
                onBlur={() => void saveRefund("within_days", daysValue)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
              />
              <span className="of-muted" style={{ fontSize: 12.5, alignSelf: "center" }} aria-hidden="true">
                {t("programsPage.refundDaysLabel", undefined, "Days after the sale")}
              </span>
              </>
            )}
          </div>
        </div>
      </div>
    </details>
  );
}
