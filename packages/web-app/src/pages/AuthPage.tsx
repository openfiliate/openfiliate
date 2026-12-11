import React, { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, KeyRound, Mail, ShieldCheck, UserPlus } from "lucide-react";
import {
  assignSafeExternalUrl,
  BrandTwoFactorSignInStep,
  OpenFiliateMark,
  parseInternalHref,
  sanitizeInternalRedirectPath,
  useActionLock,
} from "@openfiliate/ui";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { apiFetch, authClient, scrubSensitiveUrlParams, setApiContext } from "../lib/auth-client";
import { getBootConfig } from "../lib/boot";
import { useI18n } from "../lib/i18n";
import risoLimeImg from "../assets/granola-riso-lime.jpg";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function readInitialUrlSecret(param: "invite" | "reset", fromRoute?: string): string {
  if (fromRoute) return fromRoute;
  if (typeof window === "undefined") return "";
  try {
    return new URLSearchParams(window.location.search).get(param)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function AuthPage({ defaultMode = "login" }: { defaultMode?: "login" | "signup" }) {
  const boot = getBootConfig();
  const { t } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { isLocked, runLocked } = useActionLock();
  const routeSearch = useSearch({ strict: false }) as {
    invite?: string;
    reset?: string;
    next?: string;
    error?: string;
    two_factor?: string;
  };
  // Second sign-in step (account has two-factor on): after a password sign-in below, or on return from Google.
  const [twoFactorStep, setTwoFactorStep] = useState(routeSearch.two_factor === "1");

  // Capture `?invite=` and `?reset=` into React state on mount and immediately scrub from URL/history (`FE-01`)
  const [inviteToken, setInviteToken] = useState<string>(() => readInitialUrlSecret("invite", routeSearch.invite));
  const [resetToken, setResetToken] = useState<string>(() => readInitialUrlSecret("reset", routeSearch.reset));

  useIsomorphicLayoutEffect(() => {
    if (routeSearch.invite && routeSearch.invite !== inviteToken) {
      setInviteToken(routeSearch.invite);
    }
    if (routeSearch.reset && routeSearch.reset !== resetToken) {
      setResetToken(routeSearch.reset);
    }
    scrubSensitiveUrlParams(["reset", "invite"]);
  }, [routeSearch.invite, routeSearch.reset]);

  const nextPath = useMemo(() => sanitizeInternalRedirectPath(routeSearch.next, "/app"), [routeSearch.next]);

  async function navigateToNext(target: string) {
    await qc.invalidateQueries({ queryKey: ["oss-auth-status"] });
    const safeTarget = sanitizeInternalRedirectPath(target, "/app");
    const parsed = parseInternalHref(safeTarget);
    if (parsed.isExternal) return;
    await navigate({
      to: parsed.to,
      search: Object.keys(parsed.search).length > 0 ? parsed.search : undefined,
      hash: parsed.hash,
    });
  }

  const statusQuery = useQuery({
    queryKey: ["oss-auth-status"],
    queryFn: () =>
      apiFetch<{
        setupRequired: boolean;
        setupTokenRequired?: boolean;
        googleOAuthEnabled?: boolean;
        authenticated: boolean;
        actor: { actorType: string; email?: string; role: string } | null;
      }>("/auth/status"),
  });

  const inviteQuery = useQuery({
    queryKey: ["oss-team-invite", inviteToken],
    enabled: Boolean(inviteToken),
    retry: false,
    staleTime: 60_000,
    queryFn: () =>
      apiFetch<{ valid: boolean; email: string; role: string; orgId: string }>(
        `/auth/invite/${encodeURIComponent(inviteToken)}`,
      ),
  });

  const [mode, setMode] = useState<"login" | "signup" | "forgot">(
    inviteToken ? "signup" : defaultMode,
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newResetPassword, setNewResetPassword] = useState("");
  const [resetDone, setResetDone] = useState(false);
  const [fullName, setFullName] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const setupRequired = statusQuery.data?.setupRequired ?? false;
  const googleOAuthEnabled = statusQuery.data?.googleOAuthEnabled ?? false;
  const canSignup = setupRequired || Boolean(inviteToken && inviteQuery.data?.valid);

  useEffect(() => {
    if (routeSearch.error === "uninvited_google_account") {
      setError(t("auth.googleNotInvited", undefined, "This Google account hasn't been invited to this workspace. Ask an admin to send you a team invite."));
    } else if (routeSearch.error === "setup_with_email_first") {
      setError(
        t(
          "auth.googleSetupFirst",
          undefined,
          "Create the first owner with email and the setup token from your deployment first. After that, you and your team can sign in with Google.",
        ),
      );
    }
  }, [routeSearch.error]);

  useEffect(() => {
    if (statusQuery.isSuccess) {
      if (statusQuery.data.setupRequired && !inviteToken && !resetToken) {
        setMode("signup");
      } else if (!statusQuery.data.setupRequired && !inviteToken && mode === "signup") {
        setMode("login");
      }
    }
  }, [statusQuery.isSuccess, statusQuery.data?.setupRequired, inviteToken, resetToken]);

  useEffect(() => {
    if (inviteQuery.data?.email) {
      setEmail(inviteQuery.data.email);
      setMode("signup");
    }
  }, [inviteQuery.data?.email]);

  async function handleResetSubmit(e: React.FormEvent) {
    e.preventDefault();
    await runLocked("auth-reset", async () => {
      setError(null);
      setBusy(true);
      try {
        const res = await apiFetch<{ message: string }>("/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({ token: resetToken, newPassword: newResetPassword }),
        });
        setResetDone(true);
        setResetToken("");
        scrubSensitiveUrlParams(["reset", "invite"]);
        setStatusMsg(res.message);
        setMode("login");
      } catch (err) {
        setError(err instanceof Error ? err.message : t("auth.resetFailed", undefined, "Couldn't send the reset link. Try again."));
      } finally {
        setBusy(false);
      }
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await runLocked("auth-submit", async () => {
      setError(null);
      setStatusMsg(null);
      setBusy(true);
      try {
        if (mode === "forgot") {
          const res = await apiFetch<{ message: string }>("/auth/forgot-password", {
            method: "POST",
            body: JSON.stringify({ email: email.trim() }),
          });
          setStatusMsg(res.message);
          return;
        }

        if (mode === "signup") {
          // Never send secret invite tokens in POST query strings (`FE-01`); pass strictly in body + header
          const resp = await fetch("/api/auth/sign-up/email", {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              ...(inviteToken ? { "X-OpenFiliate-Invite": inviteToken } : {}),
              ...(!inviteToken && setupToken.trim() ? { "X-OpenFiliate-Setup-Token": setupToken.trim() } : {}),
            },
            body: JSON.stringify({
              email: email.trim(),
              password,
              name: fullName.trim() || email.split("@")[0]!,
              ...(inviteToken ? { inviteToken } : {}),
            }),
          });
          if (!resp.ok) {
            const errJson = (await resp.json().catch(() => ({}))) as {
              message?: string;
              error?: { message?: string };
            };
            throw new Error(errJson.error?.message || errJson.message || t("auth.setupFailed", undefined, "Couldn't create the account. Try again."));
          }
          setInviteToken("");
          scrubSensitiveUrlParams(["reset", "invite"]);
          setApiContext({ orgId: "org_default", bearerToken: "" });
          await navigateToNext(nextPath);
        } else {
          const res = await authClient.signIn.email({
            email: email.trim(),
            password,
          });
          if ((res.data as { twoFactorRequired?: boolean } | null)?.twoFactorRequired) {
            setTwoFactorStep(true);
            return;
          }
          if (res.error) {
            const legacy = await apiFetch<{ token?: string; twoFactorRequired?: boolean }>("/auth/login", {
              method: "POST",
              body: JSON.stringify({ email: email.trim(), password }),
            });
            if (legacy.twoFactorRequired || !legacy.token) {
              setTwoFactorStep(true);
              return;
            }
            setApiContext({ orgId: "org_default", bearerToken: legacy.token });
            await navigateToNext(nextPath);
            return;
          }
          setApiContext({ orgId: "org_default", bearerToken: "" });
          await navigateToNext(nextPath);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t("auth.signInFailed", undefined, "Couldn't sign you in. Check your email and password."));
      } finally {
        setBusy(false);
      }
    });
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "var(--bg-warm)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        position: "relative",
        overflow: "hidden",
      }}
    >
      <img
        src={risoLimeImg}
        alt=""
        style={{
          position: "absolute",
          right: -80,
          bottom: -80,
          width: 400,
          height: 500,
          objectFit: "cover",
          borderRadius: 24,
          opacity: 0.25,
          pointerEvents: "none",
        }}
      />

      <div className="of-macos-window of-stack" style={{ width: "100%", maxWidth: 450, background: "var(--surface)", zIndex: 2 }}>
        <div className="of-row" style={{ justifyContent: "space-between" }}>
          <Link to="/app" className="of-brand" style={{ padding: 0 }}>
            <OpenFiliateMark size={30} />
            <span>{boot.brandName}</span>
          </Link>
          <div className="of-row" style={{ gap: 6 }}>
            <LanguageSwitcher compact />
            <span className="of-badge">{t("auth.selfHostedBadge", undefined, "Self-hosted")}</span>
          </div>
        </div>

        {twoFactorStep ? (
          <BrandTwoFactorSignInStep<{ token?: string }>
            t={t}
            apiFetch={(path, init) => apiFetch(path, init)}
            verifyPath="/auth/two-factor/verify"
            onDone={async (res) => {
              setApiContext({ orgId: "org_default", bearerToken: res.token ?? "" });
              await navigateToNext(nextPath);
            }}
            onCancel={() => {
              setTwoFactorStep(false);
              setPassword("");
            }}
          />
        ) : resetToken && !resetDone ? (
          <form className="of-stack" style={{ gap: 13 }} onSubmit={handleResetSubmit}>
            <div>
              <h1 style={{ fontSize: 30, margin: "4px 0 6px" }}>{t("auth.resetNewPasswordTitle")}</h1>
              <p className="of-muted" style={{ margin: 0 }}>
                Choose a new workspace password (minimum 8 characters). Active sessions will be refreshed.
              </p>
            </div>
            <div className="of-field">
              <label className="of-label">{t("auth.passwordLabel")}</label>
              <input
                className="of-input"
                type="password"
                minLength={8}
                value={newResetPassword}
                onChange={(e) => setNewResetPassword(e.target.value)}
                required
              />
            </div>
            {error && (
              <div className="of-badge of-badge-err" style={{ padding: "8px 14px", borderRadius: 12 }}>
                {error}
              </div>
            )}
            <button
              type="submit"
              className="of-btn of-btn-primary of-btn-lg"
              disabled={busy || isLocked("auth-reset")}
              style={{ width: "100%" }}
            >
              {busy ? t("common.pleaseWait") : t("auth.saveNewPassword")} <ArrowRight size={15} />
            </button>
          </form>
        ) : (
          <>
            <div>
              <h1 style={{ fontSize: 32, margin: "4px 0 6px" }}>
                {inviteToken && inviteQuery.data?.valid
                  ? t("auth.teamInviteBanner", { orgName: boot.brandName, role: inviteQuery.data.role })
                  : mode === "signup"
                    ? t("auth.ossSetupTitle")
                    : mode === "forgot"
                      ? t("auth.forgotTitle")
                      : t("auth.ossSignInTitle")}
              </h1>
              <p className="of-muted" style={{ margin: 0 }}>
                {inviteToken && inviteQuery.data?.valid
                  ? t("auth.invitedSubtitle", undefined, "You've been invited to join this workspace.")
                  : t("auth.selfHostSubtitle", undefined, "Manage your referral links, promo codes and partner payouts.")}
              </p>
            </div>

            {inviteToken && inviteQuery.data?.valid && (
              <div className="of-badge of-badge-ok" style={{ padding: "8px 12px", borderRadius: 10 }}>
                <ShieldCheck size={13} /> {t("auth.inviteRoleLabel", undefined, "You're invited as:")}{" "}
                <strong>
                  {(() => {
                    const r = inviteQuery.data.role;
                    const key = `ux.role${r.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("")}`;
                    return t(key, undefined, r.replace(/_/g, " "));
                  })()}
                </strong>
              </div>
            )}
            {inviteToken && inviteQuery.isError && (
              <div className="of-badge of-badge-err" style={{ padding: "8px 12px", borderRadius: 10 }}>
                {t("auth.inviteInvalid", undefined, "This invite link is invalid or has expired. Ask an admin to send a new one.")}
              </div>
            )}

            <div className="of-tabs">
              <button type="button" className={`of-tab ${mode === "login" ? "active" : ""}`} onClick={() => setMode("login")}>
                <KeyRound size={13} style={{ marginRight: 4, verticalAlign: -2 }} /> {t("common.signIn")}
              </button>
              {canSignup && (
                <button type="button" className={`of-tab ${mode === "signup" ? "active" : ""}`} onClick={() => setMode("signup")}>
                  <UserPlus size={13} style={{ marginRight: 4, verticalAlign: -2 }} />{" "}
                  {inviteToken ? t("auth.tabJoinTeam", undefined, "Join team") : t("auth.tabFirstAdmin", undefined, "Create first admin")}
                </button>
              )}
              <button type="button" className={`of-tab ${mode === "forgot" ? "active" : ""}`} onClick={() => setMode("forgot")}>
                <Mail size={13} style={{ marginRight: 4, verticalAlign: -2 }} /> {t("auth.tabResetPassword", undefined, "Reset password")}
              </button>
            </div>

            <form className="of-stack" style={{ gap: 13 }} onSubmit={handleSubmit}>
              {mode !== "forgot" && googleOAuthEnabled && (
                <>
                  <button
                    type="button"
                    className="of-btn of-btn-lg"
                    disabled={busy || isLocked("auth-google")}
                    onClick={() =>
                      void runLocked("auth-google", async () => {
                        setError(null);
                        setBusy(true);
                        try {
                          const socialRes = await fetch("/api/auth/sign-in/social", {
                            method: "POST",
                            credentials: "include",
                            headers: {
                              "Content-Type": "application/json",
                              ...(inviteToken ? { "X-OpenFiliate-Invite": inviteToken } : {}),
                            },
                            body: JSON.stringify({
                              provider: "google",
                              callbackURL: `${window.location.origin}${nextPath}`,
                              ...(inviteToken ? { inviteToken } : {}),
                            }),
                          });
                          const data = (await socialRes.json().catch(() => ({}))) as {
                            url?: string;
                            error?: { message?: string };
                          };
                          if (!socialRes.ok || !data.url) {
                            throw new Error(data.error?.message || t("auth.googleStartFailed", undefined, "Couldn't start Google sign-in. Try again."));
                          }
                          if (!assignSafeExternalUrl(data.url)) {
                            throw new Error(t("auth.googleStartFailed", undefined, "Couldn't start Google sign-in. Try again."));
                          }
                        } catch (err) {
                          setError(err instanceof Error ? err.message : t("auth.googleStartFailed", undefined, "Couldn't start Google sign-in. Try again."));
                          setBusy(false);
                        }
                      })
                    }
                    style={{
                      width: "100%",
                      justifyContent: "center",
                      gap: 10,
                      background: "var(--surface)",
                      border: "1px solid var(--border)",
                      fontWeight: 600,
                    }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v2.98h3.86c2.26-2.09 3.56-5.17 3.56-8.8z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-2.98c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.27 14.31c-.24-.72-.38-1.49-.38-2.31s.14-1.59.38-2.31V6.6H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.4l3.98-3.09z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.6l3.98 3.09c.95-2.85 3.6-4.94 6.73-4.94z"
                      />
                    </svg>
                    <span>{t("auth.continueWithGoogle", undefined, "Continue with Google")}</span>
                  </button>
                  <div className="of-row" style={{ gap: 10, color: "var(--muted)", fontSize: 12 }}>
                    <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
                    <span>or continue with email</span>
                    <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
                  </div>
                </>
              )}
              {mode === "signup" && !inviteToken && statusQuery.data?.setupTokenRequired && (
                <div className="of-field">
                  <label className="of-label" htmlFor="of-setup-token">
                    {t("auth.setupTokenLabel")}
                  </label>
                  <input
                    id="of-setup-token"
                    className="of-input"
                    name="setupToken"
                    autoComplete="off"
                    spellCheck={false}
                    value={setupToken}
                    onChange={(e) => setSetupToken(e.target.value)}
                    aria-describedby="of-setup-token-help"
                    required
                  />
                  <div id="of-setup-token-help" className="of-muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                    {t("auth.setupTokenHelp")}
                  </div>
                </div>
              )}
              {mode === "signup" && (
                <div className="of-field">
                  <label className="of-label">{t("auth.fullNameLabel")}</label>
                  <input
                    className="of-input"
                    name="fullName"
                    placeholder="Alex Rivera"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    required
                  />
                </div>
              )}

              <div className="of-field">
                <label className="of-label">{t("auth.emailLabel")}</label>
                <input
                  className="of-input"
                  type="email"
                  name="email"
                  placeholder="admin@yourdomain.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  readOnly={Boolean(inviteToken && inviteQuery.data?.email)}
                  required
                />
              </div>

              {mode !== "forgot" && (
                <div className="of-field">
                  <div className="of-row" style={{ justifyContent: "space-between" }}>
                    <label className="of-label">{t("auth.passwordLabel")}</label>
                    {mode === "login" && (
                      <button
                        type="button"
                        style={{ background: "none", border: "none", color: "var(--brand)", fontSize: 12, cursor: "pointer", padding: 0 }}
                        onClick={() => setMode("forgot")}
                      >
                        {t("auth.forgotPasswordLink")}
                      </button>
                    )}
                  </div>
                  <input
                    className="of-input"
                    type="password"
                    name="password"
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>
              )}

              {error && (
                <div className="of-badge of-badge-err" style={{ padding: "8px 14px", borderRadius: 12 }}>
                  {error}
                </div>
              )}
              {statusMsg && (
                <div className="of-badge of-badge-ok" style={{ padding: "8px 14px", borderRadius: 12 }}>
                  <CheckCircle2 size={13} /> {statusMsg}
                </div>
              )}

              <button
                type="submit"
                className="of-btn of-btn-primary of-btn-lg"
                disabled={busy || isLocked("auth-submit")}
                style={{ width: "100%" }}
              >
                {busy
                  ? t("common.pleaseWait")
                  : mode === "forgot"
                    ? t("auth.sendResetLink")
                    : mode === "signup"
                      ? inviteToken
                        ? t("auth.acceptInvite", undefined, "Accept invite and join")
                        : t("auth.finishSetup", undefined, "Create admin account")
                      : t("common.signIn")}{" "}
                <ArrowRight size={15} />
              </button>
            </form>
          </>
        )}

        <div className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
          <Link to="/docs" className="of-muted">
            {t("nav.integrationGuides")}
          </Link>
          <Link to="/portal" className="of-muted">
            {t("nav.partnerPortal")} →
          </Link>
        </div>
      </div>
    </div>
  );
}
