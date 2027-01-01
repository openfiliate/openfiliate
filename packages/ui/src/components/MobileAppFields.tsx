import { useId } from "react";

/** No DOM types here: the Workers type-check this package too. */
const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");

type T = (key: string, params?: Record<string, string | number>, fallback?: string) => string;

/** The in-app offers of a program or of one code (`mobileOfferingKey`, `appleOfferIdentifier`, `googlePlayOfferId`). */
export interface AppOfferValues {
  offeringKey: string;
  appleOffer: string;
  googleOffer: string;
}

export const EMPTY_APP_OFFERS: AppOfferValues = { offeringKey: "", appleOffer: "", googleOffer: "" };

/** Which discount the app gives for a partner's code: in the program's settings, and on a single code. */
export function AppOfferFields({
  t,
  values,
  disabled,
  onChange,
}: {
  t: T;
  values: AppOfferValues;
  disabled?: boolean;
  onChange: (values: AppOfferValues) => void;
}) {
  const id = useId();
  const fields: Array<{ key: keyof AppOfferValues; label: string; hint: string; placeholder: string }> = [
    {
      key: "offeringKey",
      label: t("mobileApp.offering", undefined, "RevenueCat or Adapty offering"),
      hint: t("mobileApp.offeringHint", undefined, "The offering or placement your app should show."),
      placeholder: "creators",
    },
    {
      key: "appleOffer",
      label: t("mobileApp.appleOffer", undefined, "App Store offer"),
      hint: t("mobileApp.appleOfferHint", undefined, "The offer's reference name in App Store Connect."),
      placeholder: "creators_20",
    },
    {
      key: "googleOffer",
      label: t("mobileApp.googleOffer", undefined, "Google Play offer"),
      hint: t("mobileApp.googleOfferHint", undefined, "The offer ID in the Play Console."),
      placeholder: "creators-20",
    },
  ];
  return (
    <div className="of-grid-3" style={{ gap: 10, alignItems: "start" }}>
      {fields.map((f) => (
        <div className="of-field" key={f.key}>
          <label className="of-label" htmlFor={`${id}-${f.key}`}>
            {f.label}
          </label>
          <input
            id={`${id}-${f.key}`}
            className="of-input of-mono"
            maxLength={128}
            dir="ltr"
            autoCapitalize="off"
            spellCheck={false}
            value={values[f.key]}
            placeholder={f.placeholder}
            disabled={disabled}
            aria-describedby={`${id}-${f.key}-hint`}
            onChange={(e) => onChange({ ...values, [f.key]: valueOf(e) })}
          />
          <span id={`${id}-${f.key}-hint`} className="of-hp-field-help">
            {f.hint}
          </span>
        </div>
      ))}
    </div>
  );
}

/** The program's store links and the one offer all its partners' codes unlock. */
export function MobileAppFields({
  t,
  iosUrl,
  androidUrl,
  offers,
  disabled,
  onIosUrl,
  onAndroidUrl,
  onOffers,
}: {
  t: T;
  iosUrl: string;
  androidUrl: string;
  offers: AppOfferValues;
  disabled?: boolean;
  onIosUrl: (value: string) => void;
  onAndroidUrl: (value: string) => void;
  onOffers: (values: AppOfferValues) => void;
}) {
  const id = useId();
  return (
    <div className="of-stack" style={{ gap: 14 }} data-testid="mobile-app-fields">
      <p className="of-hp-field-help" style={{ margin: 0 }}>
        {t(
          "mobileApp.intro",
          undefined,
          "For apps that sell in the App Store or Google Play. Customers type a partner's code in your app, and what they buy there is credited to that partner.",
        )}
      </p>
      <div className="of-grid-2" style={{ gap: 10, alignItems: "start" }}>
        <div className="of-field">
          <label className="of-label" htmlFor={`${id}-ios`}>
            {t("mobileApp.iosLink", undefined, "App Store link")}
          </label>
          <input
            id={`${id}-ios`}
            className="of-input"
            type="url"
            inputMode="url"
            dir="ltr"
            value={iosUrl}
            disabled={disabled}
            placeholder="https://apps.apple.com/…"
            aria-describedby={`${id}-links-hint`}
            onChange={(e) => onIosUrl(valueOf(e))}
          />
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={`${id}-android`}>
            {t("mobileApp.androidLink", undefined, "Google Play link")}
          </label>
          <input
            id={`${id}-android`}
            className="of-input"
            type="url"
            inputMode="url"
            dir="ltr"
            value={androidUrl}
            disabled={disabled}
            placeholder="https://play.google.com/…"
            aria-describedby={`${id}-links-hint`}
            onChange={(e) => onAndroidUrl(valueOf(e))}
          />
        </div>
      </div>
      <span id={`${id}-links-hint`} className="of-hp-field-help" style={{ marginTop: -8 }}>
        {t("mobileApp.linksHint", undefined, "Used on the page that shows visitors the partner's code before the store opens.")}
      </span>
      <div className="of-stack" style={{ gap: 6 }} role="group" aria-labelledby={`${id}-offer`}>
        <strong id={`${id}-offer`} style={{ fontSize: 13 }}>
          {t("mobileApp.offerTitle", undefined, "Discount for customers with a partner's code")}
        </strong>
        <span className="of-hp-field-help">
          {t(
            "mobileApp.offerHint",
            undefined,
            "One offer for all partners is enough: the code decides who gets the credit. Fill in what your app uses and leave the rest empty. Without an offer, codes still work and give no discount.",
          )}
        </span>
        <AppOfferFields t={t} values={offers} disabled={disabled} onChange={onOffers} />
      </div>
    </div>
  );
}
