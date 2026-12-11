import React from "react";
import { Copy } from "lucide-react";
import { useI18n } from "../../lib/i18n";

/**
 * Chargebee webhooks are protected with HTTP basic auth (no signing secret). OpenFiliate creates the
 * username and password when the connection is made (`POST /v1/connectors` returns `basicAuth` once);
 * this shows them with the steps to paste into Chargebee. The same component ships in both consoles.
 */
export function ChargebeeConnectorNote({
  address,
  credentials,
  copy,
  apiKey,
}: {
  address?: string | null;
  credentials?: { username: string; password: string } | null;
  copy: (text: string, okMessage: string) => void;
  /**
   * Optional read-only API key (recommended): with it, every event is read back from Chargebee by id.
   * Shown once the connector exists. The key is write-only: only "set / not set" comes back.
   */
  apiKey?: {
    site: string | null;
    isSet: boolean;
    disabled?: boolean;
    onSave: (site: string, key: string) => void;
    onRemove: () => void;
  } | null;
}) {
  const { t } = useI18n();
  const [siteDraft, setSiteDraft] = React.useState<string | null>(null);
  const [keyDraft, setKeyDraft] = React.useState("");
  const site = siteDraft ?? apiKey?.site ?? "";
  const canSave = Boolean(apiKey && !apiKey.disabled && site.trim() && (keyDraft.trim() || apiKey.isSet));
  const save = () => {
    if (!apiKey || !canSave) return;
    apiKey.onSave(site.trim(), keyDraft.trim());
    setKeyDraft("");
  };
  const onEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // The fields can sit inside the connector form: Enter saves the key, never the outer form.
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    }
  };
  const copied = t("gapWins.cbCopied", undefined, "Copied. Paste it into Chargebee's webhook settings.");
  const row = (label: string, value: string, secret = false) => (
    <div className="ofs-secret" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <span>
        <strong>{label}</strong> <code className="of-mono" style={{ wordBreak: "break-all" }}>{value}</code>
      </span>
      <button type="button" className="of-btn of-btn-sm" aria-label={`${t("common.copy", undefined, "Copy")} ${label}`} onClick={() => copy(value, copied)}>
        <Copy size={11} aria-hidden /> {t("common.copy", undefined, "Copy")}
      </button>
      {secret && (
        <span className="of-muted" style={{ fontSize: 12 }} role="note">
          {t("gapWins.cbOnce", undefined, "Copy the password now: it's shown only once.")}
        </span>
      )}
    </div>
  );
  return (
    <div className="of-stack" style={{ gap: 8 }}>
      <p className="ofs-hint" style={{ margin: 0 }}>
        {t(
          "gapWins.cbIntro",
          undefined,
          "Chargebee checks webhooks with a username and password instead of a signing secret. We create them for you when you connect.",
        )}
      </p>
      {address && row(t("gapWins.cbAddress", undefined, "Webhook address"), address)}
      {credentials && row(t("gapWins.cbUsername", undefined, "Username"), credentials.username)}
      {credentials && row(t("gapWins.cbPassword", undefined, "Password"), credentials.password, true)}
      <p className="ofs-hint" style={{ margin: 0 }}>
        {t(
          "gapWins.cbSteps",
          undefined,
          "In Chargebee, open Settings → Configure Chargebee → Webhooks → Add webhook. Paste the address, turn on “Protect webhook URL with basic authentication” and enter the username and password. Send these events: Payment Succeeded, Invoice Generated, Subscription Created, Payment Refunded, Credit Note Created, Subscription Cancelled.",
        )}
      </p>
      <p className="ofs-hint" style={{ margin: 0 }}>
        {t(
          "gapWins.cbAttribution",
          undefined,
          "To credit the right partner, save the visitor's click id on the Chargebee customer or subscription, as meta_data of_click_id or as a custom field cf_of_click_id. Promo codes and referral handles work the same way (of_coupon_code, of_referral_handle).",
        )}
      </p>
      {apiKey && (
        <fieldset className="of-stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
          <legend className="of-label">{t("gapWins.cbKeyTitle", undefined, "Check each event with Chargebee (recommended)")}</legend>
          <p className="ofs-hint" style={{ margin: 0 }}>
            {t(
              "gapWins.cbKeyIntro",
              undefined,
              "With a read-only Chargebee API key, every webhook is read back from Chargebee by its event id and only Chargebee's copy is recorded, so the webhook password alone can't create a sale.",
            )}
          </p>
          <p className="ofs-hint" style={{ margin: 0 }} role="status">
            <strong>
              {apiKey.isSet
                ? t("gapWins.cbKeySet", undefined, "Read-only API key: set. Events are checked with Chargebee.")
                : t(
                    "gapWins.cbKeyNotSet",
                    undefined,
                    "Read-only API key: not set. Events are accepted on the webhook username and password alone; we recommend adding a key.",
                  )}
            </strong>
          </p>
          <div className="ofs-form">
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-cb-site">
                {t("gapWins.cbSiteLabel", undefined, "Chargebee site")}
              </label>
              <input
                id="of-cb-site"
                className="of-input"
                value={site}
                placeholder="acme"
                autoComplete="off"
                spellCheck={false}
                disabled={apiKey.disabled}
                onChange={(e) => setSiteDraft(e.target.value)}
                onKeyDown={onEnter}
              />
            </div>
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-cb-key">
                {t("gapWins.cbKeyLabel", undefined, "Read-only API key")}
              </label>
              <input
                id="of-cb-key"
                className="of-input"
                type="password"
                value={keyDraft}
                placeholder={apiKey.isSet ? t("gapWins.cbKeyKeep", undefined, "Saved. Enter a new key to replace it.") : ""}
                autoComplete="off"
                spellCheck={false}
                disabled={apiKey.disabled}
                aria-describedby="of-cb-key-hint"
                onChange={(e) => setKeyDraft(e.target.value)}
                onKeyDown={onEnter}
              />
            </div>
          </div>
          <p id="of-cb-key-hint" className="ofs-hint" style={{ margin: 0 }}>
            {t(
              "gapWins.cbKeyHint",
              undefined,
              "In Chargebee: Settings → Configure Chargebee → API Keys → Add API Key → Read-Only Key. Your site is the part before .chargebee.com (for example acme or acme-test). The key is stored encrypted and never shown again.",
            )}
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="of-btn of-btn-sm" disabled={!canSave} onClick={save}>
              {t("gapWins.cbKeySave", undefined, "Save key")}
            </button>
            {apiKey.isSet && (
              <button type="button" className="of-btn of-btn-sm" disabled={apiKey.disabled} onClick={() => apiKey.onRemove()}>
                {t("gapWins.cbKeyRemove", undefined, "Remove key")}
              </button>
            )}
          </div>
        </fieldset>
      )}
    </div>
  );
}
