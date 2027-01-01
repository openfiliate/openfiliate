import React from "react";

type T = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;
type Lock = { isLocked: (id: string) => boolean; runLocked: (id: string, run: () => Promise<void>) => Promise<unknown> };

/** One entry of `GET /v1/programs/:id/invitations`. */
export interface PendingInvite {
  id: string;
  email: string;
  display_name: string | null;
  custom_rate_bps: number | null;
  status: string;
  created_at?: number;
  expires_at?: number | null;
}

export const inviteHasExpired = (invite: PendingInvite, now = Date.now()): boolean => typeof invite.expires_at === "number" && invite.expires_at <= now;

/** Invitations nobody accepted yet: when each was sent, whether its link still works, and a way to send it again. */
export function PendingInvitesList({
  t,
  programId,
  invites,
  canWrite,
  lock,
  apiFetch,
  formatDate,
  notify,
  copyText,
  onChanged,
}: {
  t: T;
  programId: string;
  invites: PendingInvite[];
  canWrite: boolean;
  lock: Lock;
  apiFetch: <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
  formatDate: (ms: number | null | undefined) => string;
  notify: (message: string, kind?: "info" | "error") => void;
  copyText: (text: string) => Promise<boolean>;
  onChanged: () => void;
}) {
  const failed = (err: unknown, fallback: string) => notify(err instanceof Error && err.message ? err.message : fallback, "error");

  const sendAgain = (inv: PendingInvite) =>
    void lock.runLocked(`resend-inv-${inv.id}`, async () => {
      try {
        // Asking for the same address renews the invitation and keeps its rate, group and message.
        const res = await apiFetch<{ inviteUrl: string; emailSent?: boolean }>(`/v1/programs/${programId}/invitations`, {
          method: "POST",
          body: JSON.stringify({ email: inv.email }),
        });
        onChanged();
        if (res.emailSent !== false) {
          notify(t("partnerFlows.inviteSentAgain", { email: inv.email }, "Sent again to {{email}}. The link works for 14 days."));
        } else if (await copyText(res.inviteUrl)) {
          notify(t("partnerFlows.inviteLinkCopied", { email: inv.email }, "The email to {{email}} couldn't be sent, so we copied the invite link. Send it yourself."), "error");
        } else {
          notify(t("partnerFlows.inviteLinkShown", { email: inv.email, url: res.inviteUrl }, "The email to {{email}} couldn't be sent. Send this link yourself: {{url}}"), "error");
        }
      } catch (err) {
        failed(err, t("partnerFlows.inviteSendAgainFailed", undefined, "Couldn't send the invite again."));
      }
    });

  const cancel = (inv: PendingInvite) =>
    void lock.runLocked(`revoke-inv-${inv.id}`, async () => {
      try {
        await apiFetch(`/v1/invitations/${inv.id}`, { method: "DELETE" });
        onChanged();
        notify(t("console.inviteRevoked", { email: inv.email }, "Cancelled the invite for {{email}}."));
      } catch (err) {
        failed(err, t("console.inviteRevokeFailed", undefined, "Couldn't cancel the invite."));
      }
    });

  return (
    <>
      {invites.map((inv) => {
        const expired = inviteHasExpired(inv);
        return (
          <div key={inv.id} className="of-row" data-testid="pending-invite" style={{ justifyContent: "space-between", fontSize: 12.5, gap: 8, flexWrap: "wrap" }}>
            <span className="of-stack" style={{ gap: 2, minWidth: 0 }}>
              <span style={{ overflowWrap: "anywhere" }}>
                {inv.display_name ? `${inv.display_name} · ` : ""}
                {inv.email} {inv.custom_rate_bps ? t("console.inviteCustomRateValue", { rate: inv.custom_rate_bps / 100 }, "({{rate}}% custom rate)") : ""}
              </span>
              <span className={expired ? undefined : "of-muted"} style={{ fontSize: 11.5, ...(expired ? { color: "var(--err)" } : {}) }}>
                {expired
                  ? t("partnerFlows.inviteExpired", { date: formatDate(inv.expires_at) }, "The link expired on {{date}}. Send it again to give them another 14 days.")
                  : inv.expires_at
                    ? t("partnerFlows.inviteWorksUntil", { date: formatDate(inv.expires_at) }, "No reply yet. The link works until {{date}}.")
                    : t("partnerFlows.inviteNoReply", undefined, "No reply yet")}
              </span>
            </span>
            {canWrite && (
              <span className="of-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  aria-label={t("partnerFlows.inviteSendAgainTo", { email: inv.email }, "Send the invite to {{email}} again")}
                  disabled={lock.isLocked(`resend-inv-${inv.id}`)}
                  onClick={() => sendAgain(inv)}
                >
                  {t("partnerFlows.inviteSendAgain", undefined, "Send again")}
                </button>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  aria-label={t("console.revokeInviteFor", { email: inv.email }, "Cancel invite for {{email}}")}
                  disabled={lock.isLocked(`revoke-inv-${inv.id}`)}
                  onClick={() => cancel(inv)}
                >
                  {t("partnerFlows.cancelInvite", undefined, "Cancel invite")}
                </button>
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}
