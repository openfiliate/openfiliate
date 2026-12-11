import React, { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

interface TeamMember {
  id: string;
  email: string;
  status: "invited" | "active";
  invitedAt: number;
  acceptedAt: number | null;
  lastSeenAt: number | null;
}

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");
const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Account settings (owner only): invite people to help run the partner account, resend, remove. */
export function PortalTeamSettings({
  t,
  apiFetch,
  notify,
  returnTo,
}: {
  t: T;
  apiFetch: ApiFetch;
  notify: (msg: string, kind?: "info" | "error") => void;
  /** Where the invitation link opens (e.g. Cloud's `/{org}/portal`). */
  returnTo?: string;
}) {
  const [team, setTeam] = useState<{ data: TeamMember[]; max: number } | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () =>
    apiFetch<{ data: TeamMember[]; max: number }>("/portal/api/team")
      .then(setTeam)
      .catch(() => setTeam(null));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify(errMessage(err, t("team.failed", undefined, "Couldn't update your team. Try again.")), "error");
    } finally {
      setBusy(false);
    }
  };
  const invite = (address: string) =>
    run(async () => {
      await apiFetch("/portal/api/team", { method: "POST", body: JSON.stringify({ email: address, returnTo }) });
      notify(t("team.invited", { email: address }, "Invitation sent to {{email}}."));
      setEmail("");
      await load();
    });

  if (!team) return null;
  return (
    <fieldset className="of-stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }} data-testid="portal-team">
      <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{t("team.title", undefined, "Team")}</legend>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {t(
          "team.intro",
          undefined,
          "Invite an assistant, manager or agency to help run this account. They sign in with their own email and can manage links, campaigns, content and messages. Payouts, tax, agreements and security stay with you.",
        )}
      </p>
      {team.data.length > 0 && (
        <ul className="of-stack" style={{ gap: 6, listStyle: "none", padding: 0, margin: 0 }}>
          {team.data.map((m) => (
            <li key={m.id} className="of-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 13, overflowWrap: "anywhere" }}>
                {m.email}{" "}
                <span className={`of-badge ${m.status === "active" ? "of-badge-ok" : ""}`}>
                  {m.status === "active" ? t("team.statusActive", undefined, "Active") : t("team.statusInvited", undefined, "Invited")}
                </span>
              </span>
              <span className="of-row" style={{ gap: 6 }}>
                {m.status === "invited" && (
                  <button type="button" className="of-btn of-btn-sm" disabled={busy} onClick={() => invite(m.email)}>
                    {t("team.resend", undefined, "Resend")}
                  </button>
                )}
                <button
                  type="button"
                  className="of-btn of-btn-sm of-btn-ghost"
                  disabled={busy}
                  aria-label={t("team.removeLabel", { email: m.email }, "Remove {{email}}")}
                  onClick={() =>
                    run(async () => {
                      await apiFetch(`/portal/api/team/${encodeURIComponent(m.id)}`, { method: "DELETE" });
                      notify(t("team.removed", { email: m.email }, "{{email}} no longer has access."));
                      await load();
                    })
                  }
                >
                  {t("team.remove", undefined, "Remove")}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {team.data.length < team.max && (
        <form
          className="of-row"
          style={{ gap: 8, flexWrap: "wrap" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (email.trim()) void invite(email.trim());
          }}
        >
          <input
            className="of-input"
            type="email"
            autoComplete="off"
            style={{ flex: "1 1 220px" }}
            placeholder={t("team.emailPlaceholder", undefined, "name@example.com")}
            aria-label={t("team.emailLabel", undefined, "Team member's email")}
            value={email}
            onChange={(e) => setEmail(valueOf(e))}
          />
          <button type="submit" className="of-btn of-btn-sm of-btn-primary" disabled={busy || !email.trim()}>
            {t("team.invite", undefined, "Invite")}
          </button>
        </form>
      )}
    </fieldset>
  );
}

/** Shown on every portal page while a team member (not the owner) is signed in. */
/** Portal: shown when a brand opens a partner's portal from the console. */
export function PortalBrandPreviewBanner({ t, partnerName }: { t: T; partnerName: string }) {
  return (
    <p className="of-card" role="note" style={{ margin: "0 0 12px", padding: "10px 12px", fontSize: 13 }} data-testid="portal-brand-preview-banner">
      {t(
        "team.previewBanner",
        { partner: partnerName },
        "You're previewing {{partner}}'s portal as the brand. Their account, payout, tax and security settings are hidden, and only they can change them.",
      )}
    </p>
  );
}

export function PortalTeamMemberBanner({ t, ownerName, memberEmail }: { t: T; ownerName: string; memberEmail: string }) {
  return (
    <p className="of-card" role="note" style={{ margin: "0 0 12px", padding: "10px 12px", fontSize: 13 }} data-testid="portal-team-member-banner">
      {t(
        "team.memberBanner",
        { owner: ownerName, email: memberEmail },
        "You're signed in as {{email}}, a team member of {{owner}}'s account. Payouts, tax, agreements and account settings are managed by {{owner}}.",
      )}
    </p>
  );
}
