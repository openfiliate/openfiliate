import React, { useEffect, useId, useRef, useState } from "react";
import { MAGIC_LINK_FRAGMENT_PARAM, MAGIC_LINK_RESEND_COOLDOWN_SEC } from "@openfiliate/core";

/** The host app's translator: `t("ns.key", vars, "English fallback")`. */
export type MagicLinkTranslate = (
  key: string,
  vars?: Record<string, string | number | null | undefined>,
  fallback?: string,
) => string;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Minimal browser surface (this package also type-checks in DOM-less worker builds). */
interface BrowserLocationHost {
  window?: {
    location: { hash: string; pathname: string; search: string };
    history: { state: unknown; replaceState: (state: unknown, unused: string, url: string) => void };
  };
  document?: { getElementById: (id: string) => { focus?: () => void } | null };
}
const browser = (): BrowserLocationHost => globalThis as unknown as BrowserLocationHost;

/**
 * Reads the emailed sign-in token from the URL fragment (`#magic_token=…`). Fragments are never
 * sent to servers, so mail scanners that prefetch the link cannot spend it. Pure (safe in render);
 * call {@link clearMagicLinkTokenFromLocation} from an effect to scrub it from the address bar.
 */
export function readMagicLinkTokenFromLocation(): string {
  const w = browser().window;
  if (!w) return "";
  try {
    const token = new URLSearchParams(w.location.hash.replace(/^#/, "")).get(MAGIC_LINK_FRAGMENT_PARAM)?.trim() ?? "";
    return /^[A-Za-z0-9_-]{40,128}$/.test(token) ? token : "";
  } catch {
    return "";
  }
}

/** Removes the token from the address bar so it never lands in history, bookmarks or screenshots. */
export function clearMagicLinkTokenFromLocation(): void {
  const w = browser().window;
  if (!w) return;
  try {
    const params = new URLSearchParams(w.location.hash.replace(/^#/, ""));
    if (!params.has(MAGIC_LINK_FRAGMENT_PARAM)) return;
    params.delete(MAGIC_LINK_FRAGMENT_PARAM);
    const rest = params.toString();
    w.history.replaceState(w.history.state, "", `${w.location.pathname}${w.location.search}${rest ? `#${rest}` : ""}`);
  } catch {
    // ignore
  }
}

export interface MagicLinkRequestFormProps {
  t: MagicLinkTranslate;
  initialEmail?: string;
  /** Sends the link; resolve on success (the server answers the same whether or not the account exists). */
  onRequest: (email: string) => Promise<void>;
  /** Back to the password form. */
  onUsePassword?: () => void;
  idPrefix?: string;
  /** Turns a thrown error into a message; defaults to the generic "couldn't send" copy. */
  errorText?: (err: unknown) => string | null;
}

/**
 * "Email me a sign-in link": one email field, then a confirmation state with "Resend link" enabled
 * after a 60-second cooldown. Never says whether the account exists.
 */
export function MagicLinkRequestForm({ t, initialEmail = "", onRequest, onUsePassword, idPrefix, errorText }: MagicLinkRequestFormProps) {
  const autoId = useId();
  const base = idPrefix ?? `of-magic-${autoId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [email, setEmail] = useState(initialEmail);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const statusRef = useRef<HTMLHeadingElement | null>(null);
  const statusId = `${base}-sent-title`;

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  useEffect(() => {
    if (sentTo) browser().document?.getElementById(statusId)?.focus?.();
  }, [sentTo]);

  const send = async (target: string) => {
    setBusy(true);
    setError(null);
    try {
      await onRequest(target);
      setSentTo(target);
      setCooldown(MAGIC_LINK_RESEND_COOLDOWN_SEC);
    } catch (err) {
      setError(errorText?.(err) || t("auth.magicLinkSendFailed", undefined, "Couldn't send the link. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <div className="of-stack" style={{ gap: 12 }}>
        <h2 id={statusId} ref={statusRef} tabIndex={-1} style={{ margin: 0, fontSize: 20 }}>
          {t("auth.magicLinkSentTitle", undefined, "Check your inbox")}
        </h2>
        <p role="status" className="of-muted" style={{ margin: 0 }}>
          {t(
            "auth.magicLinkSentBody",
            { email: sentTo },
            "If an account exists for {{email}}, we sent a sign-in link. It works once and expires in 15 minutes.",
          )}
        </p>
        {error && (
          <div role="alert" className="of-badge of-badge-err" style={{ padding: "8px 12px", borderRadius: 8 }}>
            {error}
          </div>
        )}
        <button
          type="button"
          className="of-btn"
          style={{ width: "100%" }}
          disabled={busy || cooldown > 0}
          onClick={() => void send(sentTo)}
        >
          {cooldown > 0
            ? t("auth.magicLinkResendIn", { seconds: cooldown }, "Resend in {{seconds}}s")
            : t("auth.magicLinkResend", undefined, "Resend link")}
        </button>
        <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="of-btn of-btn-sm"
            onClick={() => {
              setSentTo(null);
              setError(null);
            }}
          >
            {t("auth.magicLinkDifferentEmail", undefined, "Use a different email")}
          </button>
          {onUsePassword && (
            <button type="button" className="of-btn of-btn-sm" onClick={onUsePassword}>
              {t("auth.magicLinkUsePassword", undefined, "Sign in with a password instead")}
            </button>
          )}
        </div>
      </div>
    );
  }

  const emailId = `${base}-email`;
  const errId = `${emailId}-error`;
  return (
    <form
      className="of-stack"
      style={{ gap: 12 }}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const clean = email.trim().toLowerCase();
        if (!EMAIL_RE.test(clean)) {
          setFieldError(t("auth.magicLinkEmailInvalid", undefined, "Enter an email address like name@example.com."));
          browser().document?.getElementById(emailId)?.focus?.();
          return;
        }
        setFieldError(null);
        void send(clean);
      }}
    >
      <div className="of-stack" style={{ gap: 4 }}>
        <strong style={{ fontSize: 15 }}>{t("auth.magicLinkTitle", undefined, "Get a sign-in link")}</strong>
        <span className="of-muted" style={{ fontSize: 13 }}>
          {t("auth.magicLinkHelp", undefined, "Enter your email and we'll send you a link that signs you in. No password needed.")}
        </span>
      </div>
      <div className="of-field">
        <label className="of-label" htmlFor={emailId}>
          {t("auth.magicLinkEmailLabel", undefined, "Email address")}
        </label>
        <input
          id={emailId}
          className="of-input"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? errId : undefined}
          onChange={(e) => {
            const next = (e.target as unknown as { value: string }).value;
            setEmail(next);
            if (fieldError && EMAIL_RE.test(next.trim())) setFieldError(null);
          }}
        />
        {fieldError && (
          <p id={errId} className="of-field-error" style={{ margin: 0, color: "var(--err)", fontSize: 12 }}>
            {fieldError}
          </p>
        )}
      </div>
      {error && (
        <div role="alert" className="of-badge of-badge-err" style={{ padding: "8px 12px", borderRadius: 8 }}>
          {error}
        </div>
      )}
      <button type="submit" className="of-btn of-btn-primary" style={{ width: "100%" }} disabled={busy}>
        {busy ? t("common.pleaseWait", undefined, "Please wait...") : t("auth.magicLinkSend", undefined, "Email me a sign-in link")}
      </button>
      {onUsePassword && (
        <button type="button" className="of-btn of-btn-sm" style={{ width: "100%" }} onClick={onUsePassword}>
          {t("auth.magicLinkUsePassword", undefined, "Sign in with a password instead")}
        </button>
      )}
    </form>
  );
}

export interface MagicLinkConfirmCardProps {
  t: MagicLinkTranslate;
  /** POSTs the token. Throw to show an error (e.g. expired link, suspended account). */
  onConfirm: () => Promise<void>;
  onCancel: () => void;
  errorText?: (err: unknown) => string | null;
}

/**
 * The page an emailed link opens: a single "Sign in" button. Opening the page (or a mail scanner
 * prefetching it) does nothing; only pressing the button spends the link.
 */
export function MagicLinkConfirmCard({ t, onConfirm, onCancel, errorText }: MagicLinkConfirmCardProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="of-stack" style={{ gap: 12 }}>
      <h2 style={{ margin: 0, fontSize: 22 }}>{t("auth.magicLinkConfirmTitle", undefined, "Finish signing in")}</h2>
      <p className="of-muted" style={{ margin: 0 }}>
        {t(
          "auth.magicLinkConfirmBody",
          undefined,
          "Press the button to sign in. Each link works only once.",
        )}
      </p>
      {error && (
        <div role="alert" className="of-badge of-badge-err" style={{ padding: "8px 12px", borderRadius: 8 }}>
          {error}
        </div>
      )}
      {!error && (
        <button
          type="button"
          className="of-btn of-btn-primary of-btn-lg"
          style={{ width: "100%" }}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onConfirm();
            } catch (err) {
              setError(
                errorText?.(err) ||
                  t("auth.magicLinkInvalid", undefined, "This sign-in link is invalid, expired or already used. Request a new one."),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? t("auth.magicLinkSigningIn", undefined, "Signing you in...") : t("auth.magicLinkConfirmCta", undefined, "Sign in")}
        </button>
      )}
      <button type="button" className="of-btn of-btn-sm" style={{ width: "100%" }} onClick={onCancel}>
        {t("auth.magicLinkBackToSignIn", undefined, "Back to sign in")}
      </button>
    </div>
  );
}
