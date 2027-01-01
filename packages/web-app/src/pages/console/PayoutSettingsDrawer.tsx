import React, { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Lock } from "lucide-react";
import { copyToClipboard, CurrencyAmountInput, SlideOverDrawer, useActionLock } from "@openfiliate/ui";
import { apiFetch } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import type { ProgramItem } from "./OverviewAndPrograms";
import { TierHoldInput } from "./TierHoldInput";

/**
 * Payout settings, opened from the gear on the Payouts page. Basics first (how you pay, when, the
 * minimum); everything else (tax form rule, extra payout accounts, status URLs, hold per group)
 * sits under Advanced with sensible defaults. The PUT body is the same one the API always took.
 */

export type PayoutExecutionMode = "cloud_auto_payout" | "self_managed_api" | "manual_export";
export type PayoutScheduleFrequency = "manual" | "weekly" | "monthly_1st" | "instant_on_request";
type UsdcNetwork = "base" | "polygon" | "arbitrum" | "solana";

export interface PayoutConfigData {
  program_id: string;
  execution_mode: PayoutExecutionMode;
  schedule_frequency: PayoutScheduleFrequency;
  /** Monthly payouts: day of the month (1-28); null = the 1st. */
  schedule_day_of_month?: number | null;
  require_verified_tax_form: number;
  auto_settle_threshold_minor: number;
  wise_profile_id?: string | null;
  paypal_client_id?: string | null;
  paypal_sandbox?: number;
  has_stripe_key?: number;
  /** "secret": a full sk_ key saved before restricted keys were required (still works; replace it). */
  stripe_key_kind?: "restricted" | "secret" | "invalid" | null;
  has_wise_token?: number;
  has_paypal_secret?: number;
  has_usdc_key?: number;
  usdc_network?: UsdcNetwork;
  usdc_api_base?: string | null;
  webhook_token?: string;
}

/** The one "how you pay" choice the merchant makes. Own-account options all save as `self_managed_api`. */
type PayChoice = "platform" | "stripe" | "wise" | "paypal" | "usdc" | "csv";
type OwnProvider = "stripe" | "wise" | "paypal" | "usdc";
const OWN_PROVIDERS: readonly OwnProvider[] = ["stripe", "wise", "paypal", "usdc"];
const PROVIDER_NAMES: Record<OwnProvider, string> = { stripe: "Stripe", wise: "Wise", paypal: "PayPal", usdc: "USDC" };
const TEST_PROVIDER_ID: Record<OwnProvider, string> = { stripe: "stripe_connect", wise: "wise", paypal: "paypal", usdc: "crypto_usdc" };

function isConnected(cfg: PayoutConfigData | undefined, p: OwnProvider): boolean {
  if (!cfg) return false;
  if (p === "stripe") return Boolean(cfg.has_stripe_key);
  if (p === "wise") return Boolean(cfg.has_wise_token);
  if (p === "paypal") return Boolean(cfg.has_paypal_secret);
  return Boolean(cfg.has_usdc_key);
}

function choiceFromConfig(cfg: PayoutConfigData | undefined, allowPlatformPay: boolean): PayChoice {
  if (!cfg) return allowPlatformPay ? "platform" : "stripe";
  if (cfg.execution_mode === "manual_export") return "csv";
  if (cfg.execution_mode === "cloud_auto_payout" && allowPlatformPay) return "platform";
  return OWN_PROVIDERS.find((p) => isConnected(cfg, p)) ?? "stripe";
}

/** Short label for how a payout run sends money (used in the pay confirmation and the run list). */
export function payModeLabel(
  t: (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string,
  mode: string | undefined,
): string {
  if (mode === "cloud_auto_payout") return t("payoutsUi.modePlatformShort", undefined, "We pay everyone for you (one invoice)");
  if (mode === "self_managed_api") return t("payoutsUi.modeOwnShort", undefined, "Your own payout account");
  if (mode === "manual_export") return t("payoutsUi.modeCsvShort", undefined, "You pay yourself from a CSV file");
  return (mode ?? "").replace(/_/g, " ") || "—";
}

export function PayoutSettingsDrawer({
  open,
  onClose,
  program,
  cfg,
  cfgLoading,
  canEdit,
  allowPlatformPay,
  envScope,
  notify,
  onNavigateToPrograms,
}: {
  open: boolean;
  onClose: () => void;
  program: ProgramItem;
  cfg: PayoutConfigData | undefined;
  cfgLoading: boolean;
  canEdit: boolean;
  /** Cloud only: "We pay everyone for you" (OpenFiliate sends the money, you get one invoice). */
  allowPlatformPay: boolean;
  envScope: string;
  notify: (msg: string, kind?: "info" | "error") => void;
  onNavigateToPrograms?: () => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const currency = program.currency || "USD";
  const minFloorMinor = allowPlatformPay ? 0 : 1;

  const [choice, setChoice] = useState<PayChoice>(() => choiceFromConfig(cfg, allowPlatformPay));
  const [savedChoice, setSavedChoice] = useState<PayChoice>(() => choiceFromConfig(cfg, allowPlatformPay));
  const [schedule, setSchedule] = useState<PayoutScheduleFrequency>(cfg?.schedule_frequency ?? "monthly_1st");
  const [payDay, setPayDay] = useState<number>(cfg?.schedule_day_of_month ?? 1);
  const [minMinor, setMinMinor] = useState<number>(cfg?.auto_settle_threshold_minor ?? program.min_payout_minor ?? 5000);
  const [requireTax, setRequireTax] = useState<boolean>(cfg ? cfg.require_verified_tax_form !== 0 : true);
  const [stripeKey, setStripeKey] = useState("");
  const [wiseToken, setWiseToken] = useState("");
  const [wiseProfileId, setWiseProfileId] = useState(cfg?.wise_profile_id ?? "");
  const [paypalClientId, setPaypalClientId] = useState(cfg?.paypal_client_id ?? "");
  const [paypalSecret, setPaypalSecret] = useState("");
  const [paypalSandbox, setPaypalSandbox] = useState(cfg?.paypal_sandbox === 1);
  const [usdcNetwork, setUsdcNetwork] = useState<UsdcNetwork>(cfg?.usdc_network ?? "base");
  const [usdcApiKey, setUsdcApiKey] = useState("");
  const [usdcApiBase, setUsdcApiBase] = useState(cfg?.usdc_api_base ?? "");
  const [testing, setTesting] = useState<OwnProvider | null>(null);
  const [errors, setErrors] = useState<{ credential?: string; minimum?: string; form?: string }>({});
  const credentialRef = useRef<HTMLInputElement | null>(null);

  // Load the saved settings every time the drawer opens (typed secrets are never kept).
  useEffect(() => {
    if (!open) return;
    setChoice(choiceFromConfig(cfg, allowPlatformPay));
    setSavedChoice(choiceFromConfig(cfg, allowPlatformPay));
    setSchedule(cfg?.schedule_frequency ?? "monthly_1st");
    setPayDay(cfg?.schedule_day_of_month ?? 1);
    setMinMinor(typeof cfg?.auto_settle_threshold_minor === "number" ? cfg.auto_settle_threshold_minor : (program.min_payout_minor ?? 5000));
    setRequireTax(cfg ? cfg.require_verified_tax_form !== 0 : true);
    setWiseProfileId(cfg?.wise_profile_id ?? "");
    setPaypalClientId(cfg?.paypal_client_id ?? "");
    setPaypalSandbox(cfg?.paypal_sandbox === 1);
    setUsdcNetwork(cfg?.usdc_network ?? "base");
    setUsdcApiBase(cfg?.usdc_api_base ?? "");
    setStripeKey("");
    setWiseToken("");
    setPaypalSecret("");
    setUsdcApiKey("");
    setErrors({});
  }, [open, cfg, allowPlatformPay, program.min_payout_minor]);

  const groupsQuery = useQuery({
    queryKey: ["aff-groups", envScope, program.id],
    enabled: open,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; name: string; hold_window_days?: number | null }> }>(`/v1/programs/${program.id}/groups`),
  });

  const ownProvider: OwnProvider | null = choice === "platform" || choice === "csv" ? null : choice;
  const executionMode: PayoutExecutionMode =
    choice === "platform" ? "cloud_auto_payout" : choice === "csv" ? "manual_export" : "self_managed_api";

  const typedSecret = (p: OwnProvider): string =>
    p === "stripe" ? stripeKey : p === "wise" ? wiseToken : p === "paypal" ? paypalSecret : usdcApiKey;

  async function testProvider(p: OwnProvider) {
    setTesting(p);
    try {
      const body: Record<string, unknown> = { provider: TEST_PROVIDER_ID[p] };
      if (p === "stripe") body.stripeSecretKey = stripeKey.trim() || undefined;
      if (p === "wise") Object.assign(body, { wiseApiToken: wiseToken.trim() || undefined, wiseProfileId: wiseProfileId.trim() || undefined });
      if (p === "paypal")
        Object.assign(body, {
          paypalClientId: paypalClientId.trim() || undefined,
          paypalClientSecret: paypalSecret.trim() || undefined,
          paypalSandbox,
        });
      if (p === "usdc") Object.assign(body, { usdcNetwork, usdcApiKey: usdcApiKey.trim() || undefined, usdcApiBase: usdcApiBase.trim() || undefined });
      const r = await apiFetch<{ ok?: boolean; message: string; discoveredProfileId?: string }>(
        `/v1/programs/${program.id}/payout-config/test-provider`,
        { method: "POST", body: JSON.stringify(body) },
      );
      if (r.discoveredProfileId && !wiseProfileId) setWiseProfileId(r.discoveredProfileId);
      notify(r.message, r.ok === false ? "error" : "info");
    } catch (e) {
      notify(
        e instanceof Error && e.message
          ? e.message
          : t("payoutsUi.testFailed", { provider: PROVIDER_NAMES[p] }, "Couldn't connect to {{provider}}."),
        "error",
      );
    } finally {
      setTesting(null);
    }
  }

  function validate(): boolean {
    const next: typeof errors = {};
    if (!Number.isInteger(minMinor) || minMinor < minFloorMinor) {
      next.minimum = t("payoutsUi.minTooLow", { amount: formatMoney(minFloorMinor, currency) }, "Enter a minimum payout of {{amount}} or more.");
    }
    // Only when switching to an account that isn't connected yet; changing the schedule never blocks.
    const switching = choice !== savedChoice;
    if (switching && ownProvider && ownProvider !== "usdc" && !isConnected(cfg, ownProvider) && !typedSecret(ownProvider).trim()) {
      next.credential = t(
        "payoutsUi.credentialMissing",
        { provider: PROVIDER_NAMES[ownProvider] },
        "Paste your {{provider}} details to pay through it, or pick another way to pay.",
      );
    }
    if (switching && ownProvider === "paypal" && !paypalClientId.trim() && !isConnected(cfg, "paypal")) {
      next.credential = t("payoutsUi.paypalIdMissing", undefined, "Enter both your PayPal client ID and secret.");
    }
    setErrors(next);
    if (next.minimum) document.getElementById(fid("minimum"))?.focus();
    else if (next.credential) credentialRef.current?.focus();
    return !next.minimum && !next.credential;
  }

  function save() {
    if (!canEdit || !validate()) return;
    void runLocked("save-payout-settings", async () => {
      try {
        await apiFetch(`/v1/programs/${program.id}/payout-config`, {
          method: "PUT",
          body: JSON.stringify({
            executionMode,
            scheduleFrequency: schedule,
            ...(schedule === "monthly_1st" ? { scheduleDayOfMonth: payDay } : {}),
            requireVerifiedTaxForm: requireTax,
            autoSettleThresholdMinor: Math.max(minFloorMinor, Math.round(minMinor)),
            stripeSecretKey: stripeKey.trim() || undefined,
            wiseApiToken: wiseToken.trim() || undefined,
            wiseProfileId: wiseProfileId.trim() || undefined,
            paypalClientId: paypalClientId.trim() || undefined,
            paypalClientSecret: paypalSecret.trim() || undefined,
            paypalSandbox,
            usdcNetwork,
            usdcApiKey: usdcApiKey.trim() || undefined,
            usdcApiBase: usdcApiBase.trim() || undefined,
          }),
        });
        await qc.invalidateQueries({ queryKey: ["payout-config"] });
        notify(t("payoutsUi.settingsSaved", undefined, "Payout settings saved."));
        onClose();
      } catch (err) {
        const msg = err instanceof Error && err.message ? err.message : t("payoutsUi.settingsSaveFailed", undefined, "Couldn't save payout settings.");
        setErrors((prev) => ({ ...prev, form: msg }));
        notify(msg, "error");
      }
    });
  }

  function removeCredential(p: OwnProvider) {
    const vars = { provider: PROVIDER_NAMES[p] };
    if (
      !window.confirm(
        t(
          "payoutsUi.removeCredentialConfirm",
          vars,
          "Remove the saved {{provider}} credentials? Payouts through {{provider}} stop until you add new ones.",
        ),
      )
    ) {
      return;
    }
    void runLocked(`remove-credential-${p}`, async () => {
      try {
        await apiFetch(`/v1/programs/${program.id}/payout-config/credentials/${p}`, { method: "DELETE" });
        await qc.invalidateQueries({ queryKey: ["payout-config"] });
        notify(t("payoutsUi.credentialRemoved", vars, "{{provider}} credentials removed."));
      } catch (err) {
        notify(err instanceof Error && err.message ? err.message : t("payoutsUi.settingsSaveFailed", undefined, "Couldn't save payout settings."), "error");
      }
    });
  }

  const savedBadge = (p: OwnProvider) =>
    isConnected(cfg, p) ? (
      <>
        <span className="of-badge of-badge-ok">{t("payoutsUi.connected", undefined, "Connected")}</span>{" "}
        {canEdit ? (
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={isLocked(`remove-credential-${p}`)}
            onClick={() => removeCredential(p)}
          >
            {t("payoutsUi.removeCredential", undefined, "Remove")}
          </button>
        ) : null}
      </>
    ) : null;

  const secretPlaceholder = (p: OwnProvider) =>
    isConnected(cfg, p) ? t("payoutsUi.secretSaved", undefined, "Saved. Type a new one to replace it.") : "";

  /** The credential fields for one provider. `primary` marks the one chosen in Basics. */
  const providerFields = (p: OwnProvider, primary: boolean) => {
    const errId = primary && errors.credential ? fid("cred-error") : undefined;
    const testBtn = (
      <button
        type="button"
        className="of-btn of-btn-sm"
        disabled={!canEdit || testing !== null}
        onClick={() => void testProvider(p)}
      >
        {testing === p ? t("payoutsUi.testing", undefined, "Checking…") : t("payoutsUi.testConnection", undefined, "Test connection")}
      </button>
    );
    if (p === "stripe") {
      return (
        <div className="of-field">
          <label className="of-label" htmlFor={fid(`stripe-${primary}`)}>
            {t("payoutsUi.stripeKey", undefined, "Stripe restricted key")} {savedBadge("stripe")}
          </label>
          <div className="of-row" style={{ gap: 6 }}>
            <input
              id={fid(`stripe-${primary}`)}
              ref={primary ? credentialRef : undefined}
              className="of-input of-mono"
              type="password"
              autoComplete="off"
              disabled={!canEdit}
              placeholder={secretPlaceholder("stripe")}
              aria-invalid={Boolean(errId) || undefined}
              aria-describedby={errId}
              value={stripeKey}
              onChange={(e) => setStripeKey(e.target.value)}
            />
            {testBtn}
          </div>
          <p className="ofp-hint">
            {t(
              "payoutsUi.stripeKeyHint",
              undefined,
              "In Stripe, open Developers → API keys → Create restricted key. Allow Connect Accounts, Account Links and Transfers (write) and Balance (read). Full secret keys (sk_…) aren't accepted.",
            )}
          </p>
          {cfg?.stripe_key_kind === "secret" ? (
            <p className="ofp-hint" role="alert">
              <span className="of-badge of-badge-warn">
                {t(
                  "payoutsUi.stripeFullKeyWarning",
                  undefined,
                  "Your saved Stripe key is a full secret key. It still works, but replace it with a restricted key so a leak can't reach the rest of your Stripe account.",
                )}
              </span>
            </p>
          ) : null}
        </div>
      );
    }
    if (p === "wise") {
      return (
        <div className="of-field">
          <label className="of-label" htmlFor={fid(`wise-${primary}`)}>
            {t("payoutsUi.wiseToken", undefined, "Wise API token")} {savedBadge("wise")}
          </label>
          <div className="of-row" style={{ gap: 6 }}>
            <input
              id={fid(`wise-${primary}`)}
              ref={primary ? credentialRef : undefined}
              className="of-input of-mono"
              type="password"
              autoComplete="off"
              disabled={!canEdit}
              placeholder={secretPlaceholder("wise")}
              aria-invalid={Boolean(errId) || undefined}
              aria-describedby={errId}
              value={wiseToken}
              onChange={(e) => setWiseToken(e.target.value)}
            />
            {testBtn}
          </div>
          <p className="ofp-hint">{t("payoutsUi.wiseHint", undefined, "Testing the connection fills in your Wise business profile for you.")}</p>
        </div>
      );
    }
    if (p === "paypal") {
      return (
        <div className="of-stack" style={{ gap: 8 }}>
          <div className="of-field">
            <label className="of-label" htmlFor={fid(`paypal-id-${primary}`)}>
              {t("payoutsUi.paypalClientId", undefined, "PayPal client ID")} {savedBadge("paypal")}
            </label>
            <input
              id={fid(`paypal-id-${primary}`)}
              ref={primary ? credentialRef : undefined}
              className="of-input of-mono"
              autoComplete="off"
              disabled={!canEdit}
              aria-invalid={Boolean(errId) || undefined}
              aria-describedby={errId}
              value={paypalClientId}
              onChange={(e) => setPaypalClientId(e.target.value)}
            />
          </div>
          <div className="of-field">
            <label className="of-label" htmlFor={fid(`paypal-secret-${primary}`)}>
              {t("payoutsUi.paypalSecret", undefined, "PayPal client secret")}
            </label>
            <div className="of-row" style={{ gap: 6 }}>
              <input
                id={fid(`paypal-secret-${primary}`)}
                className="of-input of-mono"
                type="password"
                autoComplete="off"
                disabled={!canEdit}
                placeholder={secretPlaceholder("paypal")}
                aria-describedby={errId}
                value={paypalSecret}
                onChange={(e) => setPaypalSecret(e.target.value)}
              />
              {testBtn}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="of-field">
        <label className="of-label" htmlFor={fid(`usdc-${primary}`)}>
          {t("payoutsUi.usdcKey", undefined, "USDC wallet provider API key (optional)")} {savedBadge("usdc")}
        </label>
        <div className="of-row" style={{ gap: 6 }}>
          <input
            id={fid(`usdc-${primary}`)}
            ref={primary ? credentialRef : undefined}
            className="of-input of-mono"
            type="password"
            autoComplete="off"
            disabled={!canEdit}
            placeholder={secretPlaceholder("usdc")}
            value={usdcApiKey}
            onChange={(e) => setUsdcApiKey(e.target.value)}
          />
          {testBtn}
        </div>
        <p className="ofp-hint">{t("payoutsUi.usdcHint", undefined, "Network and provider address are under Advanced (Base by default).")}</p>
      </div>
    );
  };

  const choices: Array<{ id: PayChoice; title: string; desc: string }> = [
    ...(allowPlatformPay
      ? [
          {
            id: "platform" as const,
            title: t("payoutsUi.choicePlatform", undefined, "We pay everyone for you"),
            desc: t("payoutsUi.choicePlatformDesc", undefined, "Partners get paid by bank, PayPal or Wise. You pay one invoice per payout run."),
          },
        ]
      : []),
    {
      id: "stripe",
      title: t("payoutsUi.choiceStripe", undefined, "My Stripe account"),
      desc: t("payoutsUi.choiceOwnDesc", undefined, "Money goes straight from your account. No platform fee."),
    },
    { id: "wise", title: t("payoutsUi.choiceWise", undefined, "My Wise account"), desc: t("payoutsUi.choiceOwnDesc", undefined, "Money goes straight from your account. No platform fee.") },
    { id: "paypal", title: t("payoutsUi.choicePaypal", undefined, "My PayPal account"), desc: t("payoutsUi.choiceOwnDesc", undefined, "Money goes straight from your account. No platform fee.") },
    { id: "usdc", title: t("payoutsUi.choiceUsdc", undefined, "USDC stablecoin wallet"), desc: t("payoutsUi.choiceUsdcDesc", undefined, "For partners who asked to be paid in USDC.") },
    {
      id: "csv",
      title: t("payoutsUi.choiceCsv", undefined, "I'll pay partners myself"),
      desc: t("payoutsUi.choiceCsvDesc", undefined, "Download a CSV for your bank, PayPal or Wise, pay, then mark the run as paid."),
    },
  ];

  const otherProviders = OWN_PROVIDERS.filter((p) => p !== ownProvider);
  const webhookToken = cfg?.webhook_token;

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      width={560}
      dataTestId="payout-settings-drawer"
      closeLabel={t("payoutsUi.close", undefined, "Close")}
      title={t("payoutsUi.settingsTitle", undefined, "Payout settings")}
      subtitle={program.name}
      footer={
        <div className="of-row" style={{ justifyContent: "flex-end", gap: 8, width: "100%" }}>
          <button type="button" className="of-btn of-btn-sm" onClick={onClose}>
            {t("payoutsUi.cancel", undefined, "Cancel")}
          </button>
          <button
            type="button"
            className="of-btn of-btn-primary of-btn-sm"
            disabled={!canEdit || cfgLoading || isLocked("save-payout-settings")}
            onClick={save}
          >
            {isLocked("save-payout-settings") ? t("payoutsUi.saving", undefined, "Saving…") : t("payoutsUi.saveSettings", undefined, "Save settings")}
          </button>
        </div>
      }
    >
      <form
        className="of-stack"
        style={{ gap: 16 }}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {!canEdit && (
          <p className="of-muted" style={{ margin: 0 }}>
            {t("payoutsUi.settingsReadOnly", undefined, "Only workspace owners, admins and finance members can change payout settings.")}
          </p>
        )}
        {errors.form && (
          <p className="ofp-field-error" role="alert">
            {errors.form}
          </p>
        )}

        <fieldset className="ofp-choices" disabled={!canEdit}>
          <legend className="of-label" style={{ marginBottom: 6 }}>
            {t("payoutsUi.howYouPay", undefined, "How you pay partners")}
          </legend>
          {choices.map((c) => (
            <label key={c.id} className="ofp-choice">
              <input type="radio" name={fid("pay-choice")} value={c.id} checked={choice === c.id} onChange={() => setChoice(c.id)} />
              <span>
                <span className="ofp-choice-title">{c.title}</span>
                <br />
                <span className="ofp-choice-desc">{c.desc}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {ownProvider && (
          <div className="of-stack" style={{ gap: 6 }}>
            {providerFields(ownProvider, true)}
            {otherProviders.some((p) => isConnected(cfg, p)) && (
              <p className="ofp-hint">
                {t(
                  "payoutsUi.alsoConnected",
                  { accounts: otherProviders.filter((p) => isConnected(cfg, p)).map((p) => choices.find((c) => c.id === p)?.title ?? p).join(", ") },
                  "Also connected: {{accounts}}. Each partner is paid through the method they picked, so all of these are used.",
                )}
              </p>
            )}
            {errors.credential ? (
              <p id={fid("cred-error")} className="ofp-field-error" role="alert">
                {errors.credential}
              </p>
            ) : ownProvider !== "usdc" && !isConnected(cfg, ownProvider) && !typedSecret(ownProvider).trim() ? (
              <p className="ofp-hint" style={{ color: "var(--warn)" }}>
                {t(
                  "payoutsUi.notConnectedYet",
                  { provider: PROVIDER_NAMES[ownProvider] },
                  "{{provider}} isn't connected yet. Payments through it can't be sent until you add it.",
                )}
              </p>
            ) : null}
            <p className="ofp-hint" style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <Lock size={11} aria-hidden="true" /> {t("payoutsUi.encrypted", undefined, "Stored encrypted. We never show it again.")}
            </p>
          </div>
        )}

        <div className="of-grid-2" style={{ gap: 12 }}>
          <div className="of-field">
            <label className="of-label" htmlFor={fid("schedule")}>
              {t("payoutsUi.whenYouPay", undefined, "When partners get paid")}
            </label>
            <select
              id={fid("schedule")}
              className="of-select"
              disabled={!canEdit}
              value={schedule}
              onChange={(e) => setSchedule(e.target.value as PayoutScheduleFrequency)}
            >
              <option value="monthly_1st">{t("payoutsUi.scheduleMonthlyAny", undefined, "Monthly")}</option>
              <option value="weekly">{t("payoutsUi.scheduleWeekly", undefined, "Every week")}</option>
              <option value="instant_on_request">{t("payoutsUi.scheduleOnRequest", undefined, "When a partner asks to cash out")}</option>
              <option value="manual">{t("payoutsUi.scheduleManual", undefined, "Only when I click Pay")}</option>
            </select>
            {schedule === "monthly_1st" && (
              <div className="of-row" style={{ gap: 6, marginTop: 6, alignItems: "center" }}>
                <label className="of-muted" style={{ fontSize: 12.5 }} htmlFor={fid("payday")}>
                  {t("payoutsUi.payDayLabel", undefined, "Day of the month")}
                </label>
                <select
                  id={fid("payday")}
                  className="of-select"
                  style={{ width: 80 }}
                  disabled={!canEdit}
                  value={payDay}
                  onChange={(e) => setPayDay(Number(e.target.value))}
                  aria-describedby={fid("payday-help")}
                >
                  {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <span id={fid("payday-help")} className="ofp-hint" style={{ margin: 0 }}>
                  {t("payoutsUi.payDayHelp", undefined, "1–28, so it falls in every month. Times are UTC.")}
                </span>
              </div>
            )}
          </div>
          <div className="of-field">
            <label className="of-label" htmlFor={fid("minimum")}>
              {t("payoutsUi.minimum", { currency }, "Minimum payout ({{currency}})")}
            </label>
            <CurrencyAmountInput
              id={fid("minimum")}
              valueMinor={minMinor}
              currency={currency}
              minMinor={minFloorMinor}
              disabled={!canEdit}
              aria-invalid={Boolean(errors.minimum) || undefined}
              aria-describedby={errors.minimum ? fid("min-error") : fid("min-hint")}
              onChangeMinor={setMinMinor}
            />
            {errors.minimum ? (
              <p id={fid("min-error")} className="ofp-field-error" role="alert">
                {errors.minimum}
              </p>
            ) : (
              <p id={fid("min-hint")} className="ofp-hint">
                {t("payoutsUi.minimumHint", undefined, "Smaller balances roll over to the next payout.")}
              </p>
            )}
          </div>
        </div>

        <details className="ofp-advanced">
          <summary>{t("payoutsUi.advanced", undefined, "Advanced")}</summary>
          <div className="ofp-advanced-body" style={{ gap: 16 }}>
            <div className="of-field">
              <label className="of-row" style={{ gap: 8, cursor: "pointer", alignItems: "flex-start" }}>
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={requireTax}
                  aria-describedby={fid("tax-hint")}
                  onChange={(e) => setRequireTax(e.target.checked)}
                />
                <span>{t("payoutsUi.requireTax", undefined, "Hold payments until the partner's tax form is checked")}</span>
              </label>
              <p id={fid("tax-hint")} className="ofp-hint">
                {t("payoutsUi.requireTaxHint", undefined, "On by default. US partners send a W-9, everyone else a W-8BEN. You review them on the Tax tab.")}
              </p>
            </div>

            <div className="of-stack" style={{ gap: 10 }}>
              <strong style={{ fontSize: 13.5 }}>{t("payoutsUi.moreAccounts", undefined, "Other payout accounts")}</strong>
              <p className="ofp-hint" style={{ marginTop: -6 }}>
                {t(
                  "payoutsUi.moreAccountsHint",
                  undefined,
                  "Each partner picks a payout method in their portal. Connect the accounts your partners use; leave the rest empty.",
                )}
              </p>
              {otherProviders.map((p) => (
                <div key={p} className="of-card of-card-white" style={{ padding: 12 }}>
                  {providerFields(p, false)}
                </div>
              ))}
              <div className="of-grid-2" style={{ gap: 10 }}>
                <div className="of-field">
                  <label className="of-label" htmlFor={fid("wise-profile")}>
                    {t("payoutsUi.wiseProfile", undefined, "Wise business profile ID")}
                  </label>
                  <input
                    id={fid("wise-profile")}
                    className="of-input of-mono"
                    disabled={!canEdit}
                    value={wiseProfileId}
                    onChange={(e) => setWiseProfileId(e.target.value)}
                  />
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor={fid("usdc-network")}>
                    {t("payoutsUi.usdcNetwork", undefined, "USDC network")}
                  </label>
                  <select
                    id={fid("usdc-network")}
                    className="of-select"
                    disabled={!canEdit}
                    value={usdcNetwork}
                    onChange={(e) => setUsdcNetwork(e.target.value as UsdcNetwork)}
                  >
                    <option value="base">Base</option>
                    <option value="polygon">Polygon</option>
                    <option value="arbitrum">Arbitrum</option>
                    <option value="solana">Solana</option>
                  </select>
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor={fid("usdc-base")}>
                    {t("payoutsUi.usdcBase", undefined, "USDC provider address (optional)")}
                  </label>
                  <input
                    id={fid("usdc-base")}
                    className="of-input of-mono"
                    type="url"
                    disabled={!canEdit}
                    value={usdcApiBase}
                    onChange={(e) => setUsdcApiBase(e.target.value)}
                  />
                </div>
                <div className="of-field" style={{ justifyContent: "flex-end" }}>
                  <label className="of-row" style={{ gap: 8, cursor: "pointer" }}>
                    <input type="checkbox" disabled={!canEdit} checked={paypalSandbox} onChange={(e) => setPaypalSandbox(e.target.checked)} />
                    <span>{t("payoutsUi.paypalSandbox", undefined, "Use a PayPal test account")}</span>
                  </label>
                </div>
              </div>
            </div>

            {webhookToken && (
              <div className="of-stack" style={{ gap: 6 }}>
                <strong style={{ fontSize: 13.5 }}>{t("payoutsUi.statusUrlsTitle", undefined, "Automatic payment status updates")}</strong>
                <p className="ofp-hint" style={{ marginTop: 0 }}>
                  {t(
                    "payoutsUi.statusUrlsHint",
                    undefined,
                    "Paste these URLs into your payout provider so payments are marked paid automatically, and bounced payments go back to the partner's balance.",
                  )}
                </p>
                <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {(["stripe", "wise", "paypal", "usdc"] as const).map((prv) => (
                    <button
                      key={prv}
                      type="button"
                      className="of-btn of-btn-sm"
                      onClick={() => {
                        const url = `${window.location.origin}/v1/webhooks/payouts/${prv}/${webhookToken}`;
                        void copyToClipboard(url).then((ok) =>
                          ok
                            ? notify(t("payoutsUi.statusUrlCopied", { provider: PROVIDER_NAMES[prv] }, "Copied the {{provider}} status URL."))
                            : notify(t("payoutsUi.copyFailed", { text: url }, "Couldn't copy automatically. Select and copy it yourself: {{text}}"), "error"),
                        );
                      }}
                    >
                      <Copy size={11} aria-hidden="true" /> {t("payoutsUi.copyStatusUrl", { provider: PROVIDER_NAMES[prv] }, "Copy {{provider}} URL")}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="of-stack" style={{ gap: 6 }}>
              <strong style={{ fontSize: 13.5 }}>{t("payoutsUi.holdTitle", undefined, "Hold before commissions can be paid")}</strong>
              <p className="ofp-hint" style={{ marginTop: 0 }}>
                {t(
                  "payoutsUi.holdBody",
                  { days: program.hold_window_days ?? 30 },
                  "New commissions wait {{days}} days (your refund window) before they can be paid. A partner group can use its own wait; leave it blank to use the program's.",
                )}{" "}
                {onNavigateToPrograms && (
                  <button type="button" className="of-btn of-btn-sm" onClick={onNavigateToPrograms}>
                    {t("payoutsUi.changeProgramHold", undefined, "Change the program's hold")}
                  </button>
                )}
              </p>
              {groupsQuery.isLoading ? (
                <p className="ofp-hint" role="status">
                  {t("payoutsUi.loading", undefined, "Loading…")}
                </p>
              ) : (groupsQuery.data?.data ?? []).length === 0 ? null : (
                <ul className="ofp-rule-list">
                  {(groupsQuery.data?.data ?? []).map((g) => (
                    <li key={g.id} className="ofp-rule">
                      <span>{g.name}</span>
                      <TierHoldInput
                        programId={program.id}
                        group={g}
                        programHoldDays={program.hold_window_days ?? 30}
                        disabled={!canEdit}
                        notify={notify}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </details>

      </form>
    </SlideOverDrawer>
  );
}
