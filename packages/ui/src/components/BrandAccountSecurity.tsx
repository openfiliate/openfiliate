import React, { useEffect, useState } from "react";
import { QrCodeSvg } from "./QrCodeSvg.js";

/** Translation function as both consoles provide it: `t(key, vars, fallback)`. */
type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");
const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

export interface BrandSecuritySession {
  id: string;
  current: boolean;
  createdAt: number;
  lastSeenAt: number;
  ipAddress: string | null;
  browser: string | null;
  os: string | null;
}
export interface BrandSecurityState {
  email: string;
  /** false when the address isn't proven yet: two-factor sign-in can't be turned on until it is. */
  emailVerified?: boolean;
  twoFactor: { enabled: boolean; recoveryCodesLeft: number };
  twoFactorSetupRequired: boolean;
  sessions: BrandSecuritySession[];
  hasPassword: boolean;
  workspace: { requireTwoFactor: boolean; canManage: boolean } | null;
}

export interface BrandSecurityEndpoints {
  /** GET: the state above. */
  security: string;
  /** Prefix for `/two-factor/*`, `/sessions/*` and `/password`. */
  base: string;
  /** PUT `{ requireTwoFactor }` (owner only), or null when there is no workspace in context. */
  workspacePolicy: string | null;
}

/** Recovery codes just issued, kept outside the component so a reload of the page state never drops them. */
let unsavedRecoveryCodes: string[] | null = null;

/**
 * Account → Security for workspace users: two-factor sign-in, signed-in devices, password change and
 * (for the owner) the workspace rule "require two-factor sign-in for all members".
 */
export function BrandAccountSecurityPanel({
  t,
  apiFetch,
  notify,
  endpoints,
  onSessionToken,
  onResendVerification,
}: {
  t: T;
  apiFetch: ApiFetch;
  notify: (msg: string, kind?: "info" | "error") => void;
  endpoints: BrandSecurityEndpoints;
  /** Called when the server re-issues this device's session token (older sign-in method). */
  onSessionToken?: (token: string) => void;
  /** Re-sends the "confirm your email" link (shown while the address isn't proven). Throws on failure. */
  onResendVerification?: (email: string) => Promise<void>;
}) {
  const [state, setState] = useState<BrandSecurityState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [factor, setFactor] = useState("");
  const [codes, setCodesState] = useState<string[] | null>(() => unsavedRecoveryCodes);
  const [pw, setPw] = useState({ current: "", next: "" });
  const [busy, setBusy] = useState(false);
  const setCodes = (next: string[] | null) => {
    unsavedRecoveryCodes = next;
    setCodesState(next);
  };

  const load = () =>
    apiFetch<BrandSecurityState>(endpoints.security)
      .then((s) => {
        setState(s);
        setLoadError(null);
      })
      .catch((err) => setLoadError(errMessage(err, t("security.failed", undefined, "That didn't work. Try again."))));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoints.security]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify(errMessage(err, t("security.failed", undefined, "That didn't work. Try again.")), "error");
    } finally {
      setBusy(false);
    }
  };
  const post = <R,>(path: string, body: unknown, method = "POST") => apiFetch<R>(path, { method, body: JSON.stringify(body ?? {}) });
  const takeToken = (res: { token?: string }) => {
    if (res.token) onSessionToken?.(res.token);
  };

  if (loadError && !state) {
    return (
      <p role="alert" className="of-muted">
        {loadError}
      </p>
    );
  }
  if (!state) return <p className="of-muted">{t("common.loading", undefined, "Loading…")}</p>;

  const section = { gap: 10, padding: 16 } as const;
  const deviceName = (s: BrandSecuritySession) =>
    s.browser && s.os
      ? t("security.deviceLabel", { browser: s.browser, os: s.os }, "{{browser}} on {{os}}")
      : s.browser || s.os || t("security.unknownDevice", undefined, "Unknown device");

  return (
    <div className="of-stack" style={{ gap: 16, maxWidth: 720 }} data-testid="brand-account-security">
      {state.twoFactorSetupRequired && (
        <div role="alert" className="of-card" style={{ padding: "10px 14px", borderColor: "var(--warn-border, #d97706)" }}>
          {t("security.requiredBanner", undefined, "Your workspace requires two-factor sign-in. Turn it on below to keep using the console.")}
        </div>
      )}

      <section className="of-card of-stack" style={section} aria-labelledby="of-sec-2fa">
        <h2 id="of-sec-2fa" style={{ margin: 0, fontSize: 16 }}>
          {t("security.tfTitle", undefined, "Two-factor sign-in")}
        </h2>
        {codes && (
          <div className="of-stack" style={{ gap: 6 }} role="status">
            <p style={{ margin: 0, fontSize: 13 }}>
              {t(
                "security.tfCodesIntro",
                undefined,
                "Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone. They won't be shown again.",
              )}
            </p>
            <pre className="of-mono" style={{ margin: 0, fontSize: 13, columns: 2 }}>{codes.join("\n")}</pre>
            <div>
              <button type="button" className="of-btn of-btn-sm" onClick={() => setCodes(null)}>
                {t("security.tfCodesSaved", undefined, "I've saved them")}
              </button>
            </div>
          </div>
        )}
        {state.twoFactor.enabled && state.emailVerified === false && (
          <div role="alert" className="of-card of-stack" style={{ gap: 8, padding: "10px 14px", borderColor: "var(--warn-border, #d97706)" }} data-testid="security-verify-email-2fa">
            <p style={{ margin: 0, fontSize: 13 }}>
              {t(
                "security.verifyEmailWith2fa",
                { email: state.email },
                "Two-factor sign-in is on, but your email {{email}} isn't verified yet. Verify it now: if you ever lose your authenticator and recovery codes, support can only restore access to a verified address.",
              )}
            </p>
            {onResendVerification && (
              <div>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await onResendVerification(state.email);
                      notify(t("account.verificationSent", undefined, "Verification email sent"));
                    })
                  }
                >
                  {t("account.resendVerification", undefined, "Resend email")}
                </button>
              </div>
            )}
          </div>
        )}
        {!state.twoFactor.enabled && !setup && state.emailVerified === false && (
          <div className="of-stack" style={{ gap: 8 }} data-testid="security-verify-email">
            <p style={{ margin: 0, fontSize: 13 }}>
              {t("security.verifyEmailFirst", { email: state.email }, "Verify your email to turn on two-factor sign-in. Open the link we sent to {{email}}.")}
            </p>
            {onResendVerification && (
              <div>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await onResendVerification(state.email);
                      notify(t("account.verificationSent", undefined, "Verification email sent"));
                    })
                  }
                >
                  {t("account.resendVerification", undefined, "Resend email")}
                </button>
              </div>
            )}
          </div>
        )}
        {!state.twoFactor.enabled && !setup && state.emailVerified !== false && (
          <>
            <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
              {t(
                "security.tfOffBody",
                undefined,
                "After your password or Google sign-in, also enter a code from an authenticator app. This keeps your account safe even if your password leaks.",
              )}
            </p>
            <div>
              <button
                type="button"
                className="of-btn of-btn-sm of-btn-primary"
                disabled={busy}
                onClick={() => run(async () => setSetup(await post<{ secret: string; otpauthUri: string }>(`${endpoints.base}/two-factor/setup`, {})))}
              >
                {t("security.tfSetUp", undefined, "Set up two-factor sign-in")}
              </button>
            </div>
          </>
        )}
        {!state.twoFactor.enabled && setup && (
          <form
            className="of-stack"
            style={{ gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const res = await post<{ recoveryCodes: string[] }>(`${endpoints.base}/two-factor/enable`, { code: code.trim() });
                setCodes(res.recoveryCodes);
                setSetup(null);
                setCode("");
                notify(t("security.tfOn", undefined, "Two-factor sign-in is on."));
                await load();
              });
            }}
          >
            <p style={{ margin: 0, fontSize: 13 }}>
              {t(
                "security.tfScan",
                undefined,
                "Scan this QR code with an authenticator app (Google Authenticator, 1Password, Authy…), or type the key by hand. Then enter the 6-digit code it shows.",
              )}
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
                style={{ width: 130 }}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                aria-label={t("security.tfCodeLabel", undefined, "6-digit code")}
                placeholder={t("security.tfCodeLabel", undefined, "6-digit code")}
                value={code}
                onChange={(e) => setCode(valueOf(e))}
              />
              <button type="submit" className="of-btn of-btn-sm of-btn-primary" disabled={busy || code.trim().length !== 6}>
                {t("security.tfTurnOn", undefined, "Turn on")}
              </button>
              <button type="button" className="of-btn of-btn-sm" onClick={() => setSetup(null)}>
                {t("security.cancel", undefined, "Cancel")}
              </button>
            </div>
          </form>
        )}
        {state.twoFactor.enabled && (
          <div className="of-stack" style={{ gap: 8 }}>
            <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
              {t("security.tfOnBody", { count: state.twoFactor.recoveryCodesLeft }, "On. {{count}} recovery codes left.")}
            </p>
            <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <input
                className="of-input"
                style={{ width: 190 }}
                autoComplete="one-time-code"
                placeholder={t("security.tfCodeOrRecovery", undefined, "Code or recovery code")}
                aria-label={t("security.tfCodeOrRecovery", undefined, "Code or recovery code")}
                value={factor}
                onChange={(e) => setFactor(valueOf(e))}
              />
              <button
                type="button"
                className="of-btn of-btn-sm"
                disabled={busy || !/^\d{6}$/.test(factor.trim())}
                onClick={() =>
                  run(async () => {
                    const res = await post<{ recoveryCodes: string[] }>(`${endpoints.base}/two-factor/recovery-codes`, { code: factor.trim() });
                    setCodes(res.recoveryCodes);
                    setFactor("");
                    await load();
                  })
                }
              >
                {t("security.tfNewCodes", undefined, "New recovery codes")}
              </button>
              <button
                type="button"
                className="of-btn of-btn-sm of-btn-danger"
                disabled={busy || !factor.trim()}
                onClick={() =>
                  run(async () => {
                    const v = factor.trim();
                    await post(`${endpoints.base}/two-factor/disable`, /^\d{6}$/.test(v) ? { code: v } : { recoveryCode: v });
                    setFactor("");
                    notify(t("security.tfOff", undefined, "Two-factor sign-in is off."));
                    await load();
                  })
                }
              >
                {t("security.tfTurnOff", undefined, "Turn off")}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="of-card of-stack" style={section} aria-labelledby="of-sec-sessions">
        <h2 id="of-sec-sessions" style={{ margin: 0, fontSize: 16 }}>
          {t("security.sessionsTitle", undefined, "Where you're signed in")}
        </h2>
        {state.sessions.length === 0 ? (
          <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
            {t("security.sessionsEmpty", undefined, "No sessions to show.")}
          </p>
        ) : (
          <ul className="of-stack" style={{ gap: 6, listStyle: "none", margin: 0, padding: 0 }}>
            {state.sessions.map((s) => (
              <li key={s.id} className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13 }}>
                  <strong>{deviceName(s)}</strong>
                  {s.current && <span className="of-badge of-badge-ok" style={{ marginInlineStart: 6 }}>{t("security.thisDevice", undefined, "This device")}</span>}
                  <span className="of-muted" style={{ display: "block", fontSize: 12 }}>
                    {t("security.lastActive", { when: new Date(s.lastSeenAt).toLocaleString() }, "Last active {{when}}")}
                    {s.ipAddress ? ` · ${s.ipAddress}` : ""}
                  </span>
                </span>
                {!s.current && (
                  <button
                    type="button"
                    className="of-btn of-btn-sm"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await apiFetch(`${endpoints.base}/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" });
                        notify(t("security.sessionEnded", undefined, "That device was signed out."));
                        await load();
                      })
                    }
                  >
                    {t("security.signOutSession", undefined, "Sign out")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div>
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={busy}
            onClick={() =>
              run(async () => {
                takeToken(await post<{ token?: string }>(`${endpoints.base}/sessions/revoke-others`, {}));
                notify(t("security.signedOutOthers", undefined, "Other devices were signed out."));
                await load();
              })
            }
          >
            {t("security.signOutOthers", undefined, "Sign out other devices")}
          </button>
        </div>
      </section>

      <section className="of-card of-stack" style={section} aria-labelledby="of-sec-password">
        <h2 id="of-sec-password" style={{ margin: 0, fontSize: 16 }}>
          {t("security.passwordTitle", undefined, "Change password")}
        </h2>
        {!state.hasPassword ? (
          <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
            {t("security.noPassword", undefined, "You sign in without a password (for example with Google), so there's nothing to change here.")}
          </p>
        ) : (
          <form
            className="of-stack"
            style={{ gap: 8, maxWidth: 360 }}
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                takeToken(await post<{ token?: string }>(`${endpoints.base}/password`, { currentPassword: pw.current, newPassword: pw.next }));
                setPw({ current: "", next: "" });
                notify(t("security.passwordChanged", undefined, "Password changed. Other devices were signed out."));
                await load();
              });
            }}
          >
            <label className="of-field">
              <span className="of-label">{t("security.currentPassword", undefined, "Current password")}</span>
              <input className="of-input" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: valueOf(e) })} required />
            </label>
            <label className="of-field">
              <span className="of-label">{t("security.newPassword", undefined, "New password (at least 8 characters)")}</span>
              <input className="of-input" type="password" autoComplete="new-password" minLength={8} value={pw.next} onChange={(e) => setPw({ ...pw, next: valueOf(e) })} required />
            </label>
            <div>
              <button type="submit" className="of-btn of-btn-sm of-btn-primary" disabled={busy || !pw.current || pw.next.length < 8}>
                {t("security.passwordTitle", undefined, "Change password")}
              </button>
            </div>
          </form>
        )}
      </section>

      {state.workspace && (state.workspace.canManage || state.workspace.requireTwoFactor) && (
        <section className="of-card of-stack" style={section} aria-labelledby="of-sec-workspace">
          <h2 id="of-sec-workspace" style={{ margin: 0, fontSize: 16 }}>
            {t("security.workspaceTitle", undefined, "Workspace sign-in rule")}
          </h2>
          {state.workspace.canManage && endpoints.workspacePolicy ? (
            <>
              <label className="of-row" style={{ gap: 8, alignItems: "center", fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={state.workspace.requireTwoFactor}
                  disabled={busy}
                  onChange={(e) => {
                    const on = Boolean((e.target as { checked?: boolean }).checked);
                    void run(async () => {
                      await post(endpoints.workspacePolicy!, { requireTwoFactor: on }, "PUT");
                      notify(t("security.saved", undefined, "Saved."));
                      await load();
                    });
                  }}
                />
                {t("security.requireForAll", undefined, "Require two-factor sign-in for all members")}
              </label>
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t(
                  "security.requireHint",
                  undefined,
                  "Members who haven't turned it on are asked to set it up the next time they use the console. Turn it on for your own account first.",
                )}
              </p>
            </>
          ) : (
            <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
              {t("security.requiredByWorkspace", undefined, "Your workspace requires two-factor sign-in for every member.")}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * The second sign-in step: shown after a correct password or Google sign-in when the account has
 * two-factor on. Finishes sign-in with an authenticator code or a recovery code.
 */
export function BrandTwoFactorSignInStep<R extends { token?: string }>({
  t,
  apiFetch,
  verifyPath,
  onDone,
  onCancel,
}: {
  t: T;
  apiFetch: ApiFetch;
  verifyPath: string;
  onDone: (res: R) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="of-stack"
      style={{ gap: 12 }}
      data-testid="brand-two-factor-step"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !value.trim()) return;
        setBusy(true);
        setError(null);
        try {
          const res = await apiFetch<R>(verifyPath, {
            method: "POST",
            body: JSON.stringify(useRecovery ? { recoveryCode: value.trim() } : { code: value.trim() }),
          });
          await onDone(res);
        } catch (err) {
          setError(errMessage(err, t("security.failed", undefined, "That didn't work. Try again.")));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h1 style={{ margin: 0, fontSize: 24 }}>{t("security.signInStepTitle", undefined, "Two-factor sign-in")}</h1>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {useRecovery
          ? t("security.signInStepRecovery", undefined, "Enter one of your recovery codes. Each code works once.")
          : t("security.signInStepBody", undefined, "Enter the 6-digit code from your authenticator app.")}
      </p>
      <input
        className="of-input"
        autoFocus
        autoComplete="one-time-code"
        inputMode={useRecovery ? "text" : "numeric"}
        maxLength={useRecovery ? 20 : 6}
        aria-label={useRecovery ? t("security.tfCodeOrRecovery", undefined, "Code or recovery code") : t("security.tfCodeLabel", undefined, "6-digit code")}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? "of-brand-2fa-error" : undefined}
        value={value}
        onChange={(e) => setValue(valueOf(e))}
      />
      {error && (
        <p id="of-brand-2fa-error" role="alert" style={{ margin: 0, color: "var(--danger, #b42318)", fontSize: 13 }}>
          {error}
        </p>
      )}
      <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="submit" className="of-btn of-btn-primary" disabled={busy || !value.trim()}>
          {t("security.continue", undefined, "Continue")}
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
          {useRecovery ? t("security.useApp", undefined, "Use the app code") : t("security.useRecovery", undefined, "Use a recovery code")}
        </button>
        <button type="button" className="of-btn of-btn-ghost" onClick={onCancel}>
          {t("security.backToSignIn", undefined, "Back to sign in")}
        </button>
      </div>
    </form>
  );
}
