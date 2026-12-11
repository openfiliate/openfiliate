import React, { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/auth-client";
import { useI18n } from "../../lib/i18n";

/**
 * A tier's own hold window (days before its partners' new commissions can be paid). Blank uses the
 * program's hold window. Saves when the field loses focus.
 */
export function TierHoldInput({
  programId,
  group,
  programHoldDays,
  disabled,
  notify,
}: {
  programId: string;
  group: { id: string; name: string; hold_window_days?: number | null };
  programHoldDays: number;
  disabled: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const saved = group.hold_window_days ?? null;
  const [value, setValue] = useState(saved === null ? "" : String(saved));
  const [busy, setBusy] = useState(false);
  useEffect(() => setValue(saved === null ? "" : String(saved)), [saved]);
  const inputId = `tier-hold-${group.id}`;

  const save = async () => {
    const raw = value.trim();
    const next = raw === "" ? null : Number(raw);
    if (next === saved) return;
    if (next !== null && (!Number.isInteger(next) || next < 0 || next > 365)) {
      notify(t("console.tierHoldInvalid", undefined, "Use a whole number of days from 0 to 365, or leave it blank."), "error");
      setValue(saved === null ? "" : String(saved));
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/v1/programs/${programId}/groups/${group.id}`, {
        method: "PATCH",
        body: JSON.stringify({ holdWindowDays: next }),
      });
      await qc.invalidateQueries({ queryKey: ["aff-groups"] });
      notify(
        next === null
          ? t("console.tierHoldCleared", { name: group.name, days: programHoldDays }, "{{name}} now uses the program's {{days}}-day hold.")
          : t("console.tierHoldSaved", { name: group.name, days: next }, "New {{name}} commissions can be paid after {{days}} days."),
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : t("console.tierHoldFailed", undefined, "Couldn't save the hold period."), "error");
      setValue(saved === null ? "" : String(saved));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="of-row" style={{ gap: 4, alignItems: "center" }}>
      <label htmlFor={inputId} className="of-muted" style={{ fontSize: 12 }}>
        {t("console.tierHoldLabel", undefined, "Hold (days)")}
      </label>
      <input
        id={inputId}
        className="of-input"
        type="number"
        inputMode="numeric"
        min={0}
        max={365}
        style={{ width: 76, padding: "2px 6px" }}
        placeholder={String(programHoldDays)}
        title={t("console.tierHoldHint", { days: programHoldDays }, "Blank = program default ({{days}} days)")}
        value={value}
        disabled={disabled || busy}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </span>
  );
}
