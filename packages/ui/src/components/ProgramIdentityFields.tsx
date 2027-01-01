import { useId } from "react";
import { TenantProgramMark } from "./BrandLogo.js";

/** No DOM types here: the Workers type-check this package too. */
const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");

type T = (key: string, params?: Record<string, string | number>, fallback?: string) => string;

/** The program's own logo and support address: what tells its partners which brand they are dealing with. */
export function ProgramIdentityFields({
  t,
  programName,
  primaryColorHex,
  logoUrl,
  supportEmail,
  disabled,
  onLogoUrl,
  onSupportEmail,
}: {
  t: T;
  programName: string;
  primaryColorHex?: string | null;
  logoUrl: string;
  supportEmail: string;
  disabled?: boolean;
  onLogoUrl: (value: string) => void;
  onSupportEmail: (value: string) => void;
}) {
  const id = useId();
  const shownLogo = /^https:\/\/\S+$/i.test(logoUrl.trim()) ? logoUrl.trim() : null;
  return (
    <div className="ofs-form" data-testid="program-identity">
      <div className="ofs-field">
        <label className="of-label" htmlFor={`${id}-logo`}>
          {t("brandPage.logo", undefined, "Logo address (optional)")}
        </label>
        <div className="of-row" style={{ gap: 8, flexWrap: "nowrap" }}>
          <TenantProgramMark key={shownLogo ?? ""} brandName={programName} primaryColorHex={primaryColorHex} logoUrl={shownLogo} size={38} />
          <input
            id={`${id}-logo`}
            className="of-input"
            type="url"
            inputMode="url"
            placeholder="https://yourbrand.com/logo.png"
            aria-describedby={`${id}-logo-hint`}
            disabled={disabled}
            value={logoUrl}
            onChange={(e) => onLogoUrl(valueOf(e))}
          />
        </div>
        <p className="ofs-hint" id={`${id}-logo-hint`}>
          {t("brandPage.logoHint", undefined, "A square image on your website, starting with https://. Without one, partners see the initials.")}
        </p>
      </div>
      <div className="ofs-field">
        <label className="of-label" htmlFor={`${id}-support`}>
          {t("brandPage.supportEmail", undefined, "Support email for partners (optional)")}
        </label>
        <input
          id={`${id}-support`}
          className="of-input"
          type="email"
          placeholder="partners@yourbrand.com"
          aria-describedby={`${id}-support-hint`}
          disabled={disabled}
          value={supportEmail}
          onChange={(e) => onSupportEmail(valueOf(e))}
        />
        <p className="ofs-hint" id={`${id}-support-hint`}>
          {t("brandPage.supportEmailHint", undefined, "Shown in this program's partner portal.")}
        </p>
      </div>
    </div>
  );
}
