import React, { useEffect, useState } from "react";
import { QrCodeSvg } from "./QrCodeSvg.js";

/** Translation function as both portals provide it: `t(key, vars, fallback)`. */
type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

/** Input value without relying on DOM lib types (the self-hosted build type-checks without them). */
const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");

const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/**
 * Recovery codes just issued, kept outside the component: turning two-factor on switches the portal to
 * a new session, which reloads the account panel and would otherwise drop them before they are seen.
 */
let unsavedRecoveryCodes: string[] | null = null;

/**
 * Second sign-in step: shown when the server answers `two_factor_required`. Exchanges the current
 * session for one that passed two-factor, using an authenticator code or a recovery code.
 */
export function PortalTwoFactorPrompt({
  t,
  apiFetch,
  onDone,
  onCancel,
}: {
  t: T;
  apiFetch: ApiFetch;
  onDone: (token: string) => void;
  onCancel: () => void;
}) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="of-card of-stack"
      style={{ gap: 12, maxWidth: 420, margin: "48px auto" }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !value.trim()) return;
        setBusy(true);
        setError(null);
        try {
          const res = await apiFetch<{ token: string }>("/portal/api/2fa/verify", {
            method: "POST",
            body: JSON.stringify(useRecovery ? { recoveryCode: value } : { code: value }),
          });
          onDone(res.token);
        } catch (err) {
          setError(errMessage(err, t("portal.twoFactorFailed", undefined, "That code didn't work. Try the newest code, or a recovery code.")));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h1 style={{ margin: 0, fontSize: 20 }}>{t("portal.twoFactorPromptTitle", undefined, "Two-factor sign-in")}</h1>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {useRecovery
          ? t("portal.twoFactorPromptRecovery", undefined, "Enter one of the recovery codes you saved. Each code works once.")
          : t("portal.twoFactorPromptBody", undefined, "Enter the 6-digit code from your authenticator app.")}
      </p>
      <label className="of-stack" style={{ gap: 4 }}>
        <span className="of-sr-only">{t("portal.twoFactorCodeLabel", undefined, "Code")}</span>
        <input
          className="of-input"
          autoFocus
          autoComplete="one-time-code"
          inputMode={useRecovery ? "text" : "numeric"}
          maxLength={useRecovery ? 20 : 6}
          value={value}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "of-2fa-error" : undefined}
          onChange={(e) => setValue(valueOf(e))}
        />
      </label>
      {error && (
        <p id="of-2fa-error" role="alert" style={{ margin: 0, color: "var(--danger, #b42318)", fontSize: 13 }}>
          {error}
        </p>
      )}
      <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="submit" className="of-btn of-btn-primary" disabled={busy || !value.trim()}>
          {t("portal.twoFactorVerify", undefined, "Continue")}
        </button>
        <button
          type="button"
          className="of-btn"
          onClick={() => {
            setUseRecovery((v) => !v);
            setValue("");
            setError(null);
          }}
        >
          {useRecovery ? t("portal.twoFactorUseApp", undefined, "Use the app code") : t("portal.twoFactorUseRecovery", undefined, "Use a recovery code")}
        </button>
        <button type="button" className="of-btn of-btn-ghost" onClick={onCancel}>
          {t("portal.twoFactorCancel", undefined, "Sign out")}
        </button>
      </div>
    </form>
  );
}

/** Account settings: turn two-factor sign-in on (QR + first code), see recovery codes once, turn it off. */
export function PortalTwoFactorSettings({
  t,
  apiFetch,
  notify,
  onSessionUpgraded,
}: {
  t: T;
  apiFetch: ApiFetch;
  notify: (msg: string, kind?: "info" | "error") => void;
  /** Called with the new session token after turning it on (the current session stays signed in). */
  onSessionUpgraded: (token: string) => void;
}) {
  const [status, setStatus] = useState<{ enabled: boolean; recoveryCodesLeft: number } | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodesState] = useState<string[] | null>(() => unsavedRecoveryCodes);
  const setCodes = (next: string[] | null) => {
    unsavedRecoveryCodes = next;
    setCodesState(next);
  };
  // The codes are shown once: make sure they are on screen (the panel may have just reloaded).
  useEffect(() => {
    if (!codes) return;
    const d = (globalThis as { document?: { getElementById?: (id: string) => { scrollIntoView?: (o: unknown) => void } | null } }).document;
    d?.getElementById?.("of-2fa-recovery-codes")?.scrollIntoView?.({ block: "center" });
  }, [codes]);
  const [busy, setBusy] = useState(false);

  const load = () =>
    apiFetch<{ enabled: boolean; recoveryCodesLeft: number }>("/portal/api/2fa")
      .then(setStatus)
      .catch(() => setStatus(null));
  useEffect(() => {
    void load();
    // Load once; the parent may pass a new apiFetch on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify(errMessage(err, t("portal.twoFactorFailed", undefined, "That code didn't work. Try the newest code, or a recovery code.")), "error");
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;
  return (
    <fieldset className="of-stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }} data-testid="portal-two-factor">
      <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{t("portal.twoFactorTitle", undefined, "Two-factor sign-in")}</legend>
      {codes && (
        <div id="of-2fa-recovery-codes" className="of-stack" style={{ gap: 6 }} role="status">
          <p style={{ margin: 0, fontSize: 13 }}>
            {t(
              "portal.twoFactorCodesIntro",
              undefined,
              "Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone. They won't be shown again.",
            )}
          </p>
          <pre className="of-mono" style={{ margin: 0, fontSize: 13, columns: 2 }}>{codes.join("\n")}</pre>
          <div>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setCodes(null)}>
              {t("portal.twoFactorCodesSaved", undefined, "I've saved them")}
            </button>
          </div>
        </div>
      )}
      {!status.enabled && !setup && (
        <>
          <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
            {t("portal.twoFactorOffBody", undefined, "Protect your earnings and payout details: after your password or email link, also enter a code from an authenticator app.")}
          </p>
          <div>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  setSetup(await apiFetch<{ secret: string; otpauthUri: string }>("/portal/api/2fa/setup", { method: "POST", body: "{}" }));
                })
              }
            >
              {t("portal.twoFactorSetUp", undefined, "Set up two-factor sign-in")}
            </button>
          </div>
        </>
      )}
      {!status.enabled && setup && (
        <form
          className="of-stack"
          style={{ gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const res = await apiFetch<{ recoveryCodes: string[]; token: string }>("/portal/api/2fa/enable", {
                method: "POST",
                body: JSON.stringify({ code }),
              });
              setCodes(res.recoveryCodes);
              setSetup(null);
              setCode("");
              onSessionUpgraded(res.token);
              notify(t("portal.twoFactorOn", undefined, "Two-factor sign-in is on."));
              await load();
            });
          }}
        >
          <p style={{ margin: 0, fontSize: 13 }}>
            {t("portal.twoFactorScan", undefined, "Scan this with an authenticator app (Google Authenticator, 1Password, Authy…), or enter the key by hand. Then type the 6-digit code it shows.")}
          </p>
          <div className="of-row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <QrCodeSvg value={setup.otpauthUri} size={140} />
            <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all", maxWidth: 260 }}>
              {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
            </code>
          </div>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <input
              className="of-input"
              style={{ width: 120 }}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              aria-label={t("portal.twoFactorCodeLabel", undefined, "Code")}
              value={code}
              onChange={(e) => setCode(valueOf(e))}
            />
            <button type="submit" className="of-btn of-btn-sm of-btn-primary" disabled={busy || code.trim().length !== 6}>
              {t("portal.twoFactorTurnOn", undefined, "Turn on")}
            </button>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setSetup(null)}>
              {t("portal.twoFactorCancelSetup", undefined, "Cancel")}
            </button>
          </div>
        </form>
      )}
      {status.enabled && (
        <form
          className="of-stack"
          style={{ gap: 8 }}
          onSubmit={(e) => e.preventDefault()}
        >
          <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
            {t("portal.twoFactorOnBody", { count: status.recoveryCodesLeft }, "On. {{count}} recovery codes left.")}
          </p>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <input
              className="of-input"
              style={{ width: 160 }}
              autoComplete="one-time-code"
              placeholder={t("portal.twoFactorCodeOrRecovery", undefined, "Code or recovery code")}
              aria-label={t("portal.twoFactorCodeOrRecovery", undefined, "Code or recovery code")}
              value={code}
              onChange={(e) => setCode(valueOf(e))}
            />
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={busy || !code.trim()}
              onClick={() =>
                run(async () => {
                  const res = await apiFetch<{ recoveryCodes: string[] }>("/portal/api/2fa/recovery-codes", {
                    method: "POST",
                    body: JSON.stringify({ code: code.trim() }),
                  });
                  setCodes(res.recoveryCodes);
                  setCode("");
                  await load();
                })
              }
            >
              {t("portal.twoFactorNewCodes", undefined, "New recovery codes")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={busy || !code.trim()}
              onClick={() =>
                run(async () => {
                  const v = code.trim();
                  await apiFetch("/portal/api/2fa/disable", {
                    method: "POST",
                    body: JSON.stringify(/^\d{6}$/.test(v) ? { code: v } : { recoveryCode: v }),
                  });
                  setCode("");
                  notify(t("portal.twoFactorOff", undefined, "Two-factor sign-in is off."));
                  await load();
                })
              }
            >
              {t("portal.twoFactorTurnOff", undefined, "Turn off")}
            </button>
          </div>
        </form>
      )}
    </fieldset>
  );
}
