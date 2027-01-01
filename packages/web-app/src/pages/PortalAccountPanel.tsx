import React, { useCallback, useEffect, useState } from "react";
import { Download, LogOut, Trash2, UserRound } from "lucide-react";
import { formatMoney } from "../lib/boot";
import { useI18n } from "../lib/i18n";
import "./partner-journey.css";

/**
 * Partner self-service account panel: profile name, data export (GDPR), leave program, erase data.
 * Every call is scoped server-side to the signed-in partner's own membership.
 */
export interface PortalAccountPanelProps {
  apiFetch: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  notify: (msg: string, kind?: "info" | "error") => void;
  me: {
    affiliate: { email: string; display_name: string; status: string; leftProgram?: boolean };
    program: { name?: string; currency?: string; minPayoutMinor?: number };
    balance?: { payable_minor?: number };
  };
  /** Called after a change so the dashboard reloads (name saved, left the program). */
  onChanged: () => void;
  /** Called after the partner erased their data: the session is gone, sign them out locally. */
  onErased: () => void;
  /** Optional cross-brand account link (Cloud Creator Passport). */
  passportHref?: string;
  /** The two-factor sign-in settings block (shared UI component). */
  twoFactor?: React.ReactNode;
}

type OutstandingError = Error & {
  code?: string;
};

export function PortalAccountPanel({ apiFetch, notify, me, onChanged, onErased, passportHref, twoFactor }: PortalAccountPanelProps) {
  const { t } = useI18n();
  const [name, setName] = useState(me.affiliate.display_name);
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<"leave" | "erase" | null>(null);
  /** The question opens below its button: on a phone that is under the menu bar, so bring it into view. */
  const showPanel = useCallback((el: HTMLElement | null) => el?.scrollIntoView({ behavior: "smooth", block: "center" }), []);
  /** What is left is under the payout minimum: erasing needs the partner to give it up. */
  const [giveUpOffered, setGiveUpOffered] = useState(false);
  const [giveUp, setGiveUp] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [reason, setReason] = useState("");
  const [blocker, setBlocker] = useState<string | null>(null);
  const currency = me.program.currency ?? "USD";
  const programName = me.program.name ?? "";
  const left = me.affiliate.status === "paused";
  const payableMinor = me.balance?.payable_minor ?? 0;

  useEffect(() => setName(me.affiliate.display_name), [me.affiliate.display_name]);

  // Optional emails the partner can switch off; sign-in, failed-payout and tax emails always arrive.
  const [emailPrefs, setEmailPrefs] = useState<Record<string, boolean> | null>(null);
  // Only email new commissions of at least this amount (program currency, major units as typed).
  const [earningsMin, setEarningsMin] = useState("");
  const currencyDigits = (() => {
    try {
      return new Intl.NumberFormat("en", { style: "currency", currency: me.program.currency ?? "USD" }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      return 2;
    }
  })();
  useEffect(() => {
    let alive = true;
    apiFetch<{ preferences: Record<string, boolean>; earningsMinMinor?: number }>("/portal/api/email-preferences")
      .then((r) => {
        if (!alive) return;
        setEmailPrefs(r.preferences);
        if (r.earningsMinMinor) setEarningsMin(String(r.earningsMinMinor / 10 ** currencyDigits));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // Load once per panel; the parent may pass a new apiFetch function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveEmailPref(category: string, value: boolean) {
    setBusy(`pref:${category}`);
    try {
      const r = await apiFetch<{ preferences: Record<string, boolean> }>("/portal/api/email-preferences", {
        method: "PUT",
        body: JSON.stringify({ preferences: { [category]: value } }),
      });
      setEmailPrefs(r.preferences);
      notify(t("platformFlows.portalEmailPrefsSaved", undefined, "Email settings saved."));
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("portal.accountSaveFailed", undefined, "Couldn't save. Try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function saveEarningsMin() {
    const value = earningsMin.trim() === "" ? 0 : Number(earningsMin);
    if (!Number.isFinite(value) || value < 0) {
      notify(t("platformFlows.portalEmailMinInvalid", undefined, "Enter an amount of 0 or more."), "error");
      return;
    }
    setBusy("pref:earningsMin");
    try {
      await apiFetch("/portal/api/email-preferences", {
        method: "PUT",
        body: JSON.stringify({ earningsMinMinor: Math.round(value * 10 ** currencyDigits) || null }),
      });
      notify(t("platformFlows.portalEmailPrefsSaved", undefined, "Email settings saved."));
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("portal.accountSaveFailed", undefined, "Couldn't save. Try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  const emailPrefLabels: Array<[string, string]> = [
    ["decisions", t("platformFlows.portalEmailDecisions", undefined, "Application decisions")],
    ["earnings", t("platformFlows.portalEmailEarnings", undefined, "New commissions and bonuses")],
    ["payouts", t("platformFlows.portalEmailPayouts", undefined, "Payout receipts")],
    ["announcements", t("platformFlows.portalEmailAnnouncements", undefined, "Announcements and campaign briefs from the brand")],
    ["messages", t("platformFlows.portalEmailMessages", undefined, "New messages from the brand")],
    ["tips", t("platformFlows.portalEmailTips", undefined, "Tips for getting started")],
  ];

  async function saveName() {
    const next = name.trim();
    if (!next || next === me.affiliate.display_name) return;
    setBusy("name");
    try {
      await apiFetch("/portal/api/me", { method: "PATCH", body: JSON.stringify({ displayName: next }) });
      notify(t("portal.accountNameSaved", undefined, "Name saved."));
      onChanged();
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("portal.accountSaveFailed", undefined, "Couldn't save. Try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function downloadData() {
    setBusy("export");
    try {
      const data = await apiFetch<Record<string, unknown>>("/portal/api/account/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `partner-data-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify(t("portal.accountExportReady", undefined, "Your data file has been downloaded."));
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("portal.accountExportFailed", undefined, "Couldn't prepare your data. Try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function submitDestructive() {
    if (!mode) return;
    setBusy(mode);
    setBlocker(null);
    try {
      // Read the raw error body for the balance guard: it carries amounts and the next release date.
      await apiFetch(`/portal/api/account/${mode}`, {
        method: "POST",
        body: JSON.stringify({ confirmEmail: confirmEmail.trim(), reason: reason.trim() || undefined, ...(mode === "erase" && giveUp ? { giveUpBalance: true } : {}) }),
      });
      if (mode === "erase") {
        notify(t("portal.accountErased", undefined, "Your personal data was erased and you've left the program."));
        onErased();
      } else {
        notify(t("portal.accountLeft", { program: programName }, "You left {{program}}. Your links and codes are switched off."));
        setMode(null);
        onChanged();
      }
    } catch (err) {
      const e = err as OutstandingError;
      if (e.code === "balance_outstanding") {
        // Server refused because earnings are still owed: explain instead of silently forfeiting.
        const detail = await apiFetch<{ balance?: { pending_minor?: number; payable_minor?: number } }>("/portal/api/me").catch(() => null);
        const pending = detail?.balance?.pending_minor ?? 0;
        const payable = detail?.balance?.payable_minor ?? 0;
        const minimum = me.program.minPayoutMinor ?? 0;
        if (mode === "erase" && pending <= 0 && payable > 0 && payable < minimum) {
          setGiveUpOffered(true);
          setBlocker(
            t(
              "portal.accountGiveUpHelp",
              { payable: formatMoney(payable, currency), min: formatMoney(minimum, currency) },
              "You still have {{payable}} here, less than the {{min}} minimum payout. To get it, leave the program first (without erasing), then cash it out. Or give it up and erase now.",
            ),
          );
          return;
        }
        setBlocker(
          t(
            "portal.accountBalanceBlocker",
            { payable: formatMoney(payable, currency), pending: formatMoney(pending, currency) },
            "You still have earnings here ({{payable}} ready to cash out, {{pending}} pending). Cash out what's ready and wait for pending earnings to be released first, so nothing is lost. Want to stop now? Just stop sharing your link — nothing else is needed.",
          ),
        );
      } else {
        notify(e.message || t("portal.accountActionFailed", undefined, "That didn't work. Try again."), "error");
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div id="portal-account" className="of-card of-stack" style={{ gap: 14 }} data-testid="portal-account-panel">
      <div className="of-row" style={{ gap: 8 }}>
        <UserRound size={16} aria-hidden="true" />
        <strong style={{ fontSize: 16 }}>{t("portal.accountTitle", undefined, "Your account")}</strong>
      </div>

      <label className="of-stack" style={{ gap: 4 }}>
        <span style={{ fontSize: 13 }}>{t("portal.accountNameLabel", undefined, "Name shown to the brand")}</span>
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <input
            className="of-input"
            style={{ flex: "1 1 200px" }}
            maxLength={120}
            value={name}
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            className="of-btn"
            disabled={busy === "name" || !name.trim() || name.trim() === me.affiliate.display_name}
            onClick={() => void saveName()}
          >
            {busy === "name" ? t("common.pleaseWait") : t("common.save", undefined, "Save")}
          </button>
        </div>
        <span className="of-muted" style={{ fontSize: 12 }}>
          {t("portal.accountEmailNote", { email: me.affiliate.email }, "Signed in as {{email}}.")}
        </span>
      </label>

      {twoFactor}

      {emailPrefs && (
        <fieldset className="of-stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }} data-testid="portal-email-prefs">
          <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
            {t("platformFlows.portalEmailPrefsTitle", undefined, "Emails you get")}
          </legend>
          {emailPrefLabels.map(([key, label]) => (
            <label key={key} className="of-row" style={{ gap: 8, fontSize: 13, flexWrap: "nowrap" }}>
              <input
                type="checkbox"
                checked={emailPrefs[key] !== false}
                disabled={busy === `pref:${key}`}
                onChange={(e) => void saveEmailPref(key, e.target.checked)}
              />
              <span>{label}</span>
            </label>
          ))}
          {emailPrefs.earnings !== false && (
            <form
              className="of-row"
              style={{ gap: 8, fontSize: 13, flexWrap: "wrap", alignItems: "center" }}
              onSubmit={(e) => {
                e.preventDefault();
                void saveEarningsMin();
              }}
            >
              <label htmlFor="of-earnings-min">
                {t("platformFlows.portalEmailMinLabel", { currency: me.program.currency ?? "USD" }, "Only email me about commissions of at least ({{currency}})")}
              </label>
              <input
                id="of-earnings-min"
                className="of-input"
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                placeholder="0"
                style={{ width: 110 }}
                value={earningsMin}
                onChange={(e) => setEarningsMin(e.target.value)}
              />
              <button type="submit" className="of-btn of-btn-sm" disabled={busy === "pref:earningsMin"}>
                {t("common.save", undefined, "Save")}
              </button>
            </form>
          )}
          <span className="of-muted" style={{ fontSize: 12 }}>
            {t(
              "platformFlows.portalEmailPrefsAlways",
              undefined,
              "Sign-in, payout-account changes, failed payouts and tax-form emails are always sent.",
            )}
          </span>
        </fieldset>
      )}

      <div className="of-portal-account-actions">
        <button type="button" className="of-btn" disabled={busy === "export"} onClick={() => void downloadData()}>
          <Download size={13} aria-hidden="true" />{" "}
          {busy === "export" ? t("common.pleaseWait") : t("portal.accountExport", undefined, "Download my data")}
        </button>
        {passportHref && (
          <a className="of-btn" href={passportHref}>
            {t("portal.accountPassport", undefined, "All brands & account deletion (Creator Passport)")}
          </a>
        )}
      </div>

      <div className="of-stack of-portal-account-danger" style={{ gap: 8, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
        <span className="of-muted" style={{ fontSize: 13 }}>
          {left
            ? me.affiliate.leftProgram
              ? t("portal.accountLeftAlready", undefined, "You left this program. Your history stays here; write to the brand if you want to come back.")
              : t("portal.accountAlreadyLeft", undefined, "Your partnership is paused. Your history stays here; contact the brand to resume.")
            : t(
                "portal.accountLeaveHelp",
                { program: programName },
                "Leaving {{program}} switches off your links and promo codes. Your history stays available here.",
              )}
        </span>
        <div className="of-portal-account-actions">
          {!left && (
            <button type="button" className="of-btn" onClick={() => { setMode("leave"); setBlocker(null); setGiveUpOffered(false); setGiveUp(false); }}>
              <LogOut size={13} aria-hidden="true" /> {t("portal.accountLeave", undefined, "Leave this program")}
            </button>
          )}
          <button type="button" className="of-btn" onClick={() => { setMode("erase"); setBlocker(null); setGiveUpOffered(false); setGiveUp(false); }}>
            <Trash2 size={13} aria-hidden="true" /> {t("portal.accountErase", undefined, "Leave and erase my personal data")}
          </button>
        </div>
      </div>

      {mode && (
        <div key={mode} ref={showPanel} className="of-card of-stack" role="group" aria-label={t("portal.accountConfirmAria", undefined, "Confirm")} style={{ gap: 10 }}>
          <strong>
            {mode === "erase"
              ? t("portal.accountEraseTitle", undefined, "Erase your personal data?")
              : t("portal.accountLeaveTitle", { program: programName }, "Leave {{program}}?")}
          </strong>
          <span className="of-muted" style={{ fontSize: 13 }}>
            {mode === "erase"
              ? t(
                  "portal.accountEraseHelp",
                  undefined,
                  "Your name, email, payout details and tax details are removed and you are signed out. Payment records the brand must keep by law are kept without your personal details. This can't be undone — download your data first if you want a copy.",
                )
              : t("portal.accountLeaveConfirmHelp", undefined, "The brand is told you left. You can ask the brand to resume your partnership later.")}
            {mode === "leave" && payableMinor > 0 && (
              <>
                {" "}
                {payableMinor >= (me.program.minPayoutMinor ?? 0)
                  ? t(
                      "portal.accountLeaveCashOutFirst",
                      { amount: formatMoney(payableMinor, currency) },
                      "You have {{amount}} ready to cash out. Request that payout first: you can leave once it has been paid.",
                    )
                  : t(
                      "portal.accountLeaveBelowMinimum",
                      { amount: formatMoney(payableMinor, currency) },
                      "The {{amount}} you earned stays yours: after leaving you can cash it out, even though it is below the minimum.",
                    )}
              </>
            )}
          </span>
          <label className="of-stack" style={{ gap: 4 }}>
            <span style={{ fontSize: 13 }}>{t("portal.accountReasonLabel", undefined, "Reason (optional, shared with the brand)")}</span>
            <input className="of-input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <label className="of-stack" style={{ gap: 4 }}>
            <span style={{ fontSize: 13 }}>{t("portal.accountConfirmLabel", { email: me.affiliate.email }, "Type {{email}} to confirm")}</span>
            <input
              className="of-input"
              type="email"
              autoComplete="off"
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
            />
          </label>
          {blocker && (
            <div className="of-muted" role="alert" style={{ fontSize: 13 }}>
              {blocker}
            </div>
          )}
          {mode === "erase" && giveUpOffered && (
            <label className="of-row" style={{ gap: 8, fontSize: 13, flexWrap: "nowrap" }}>
              <input type="checkbox" checked={giveUp} onChange={(e) => setGiveUp(e.target.checked)} />
              <span>{t("portal.accountGiveUpLabel", undefined, "I give up my remaining balance")}</span>
            </label>
          )}
          <div className="of-portal-account-actions">
            <button
              type="button"
              className="of-btn of-btn-primary"
              disabled={Boolean(busy) || confirmEmail.trim().toLowerCase() !== me.affiliate.email.trim().toLowerCase()}
              onClick={() => void submitDestructive()}
            >
              {busy === mode
                ? t("common.pleaseWait")
                : mode === "erase"
                  ? t("portal.accountEraseConfirm", undefined, "Erase my data")
                  : t("portal.accountLeaveConfirm", undefined, "Leave program")}
            </button>
            <button type="button" className="of-btn" onClick={() => setMode(null)}>
              {t("common.cancel", undefined, "Cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
