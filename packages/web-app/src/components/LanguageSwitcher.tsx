import React from "react";
import { Languages } from "lucide-react";
import { useI18n, type SupportedLocaleCode } from "../lib/i18n";

export function LanguageSwitcher({
  onSelectLocale,
  compact = false,
}: {
  onSelectLocale?: (code: SupportedLocaleCode) => void;
  compact?: boolean;
}) {
  const { locale, locales, setLocale, t } = useI18n();

  return (
    <label
      className="of-lang-pill"
      title={t("common.language")}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: compact ? "4px 10px" : "5px 12px",
        borderRadius: 9999,
        border: "1px solid rgba(71, 67, 42, 0.22)",
        background: "var(--surface-elevated)",
        fontSize: 12.5,
        color: "var(--text)",
      }}
    >
      <Languages size={13} color="#5b6f00" style={{ flexShrink: 0 }} />
      <select
        data-testid="language-switcher"
        aria-label={t("common.language")}
        value={locale}
        onChange={(e) => {
          const applied = setLocale(e.target.value);
          onSelectLocale?.(applied);
        }}
        style={{
          border: "none",
          background: "transparent",
          color: "inherit",
          font: "inherit",
          fontWeight: 500,
          cursor: "pointer",
          outline: "none",
          paddingInlineEnd: 2,
        }}
      >
        {locales.map((item) => (
          <option key={item.code} value={item.code}>
            {item.nativeLabel}
          </option>
        ))}
      </select>
    </label>
  );
}
