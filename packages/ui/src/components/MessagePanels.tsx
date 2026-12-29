import React, { useCallback, useEffect, useState } from "react";
import { MessageThread, type ThreadMessage } from "./MessageThread.js";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

/** Console: the brand's thread with one partner (loads, marks read, sends). */
export function PartnerMessagesPanel({
  t,
  apiFetch,
  affiliateId,
  partnerName,
  canWrite,
  notify,
  locale,
}: {
  t: T;
  apiFetch: ApiFetch;
  affiliateId: string;
  partnerName: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  locale?: string;
}) {
  const [messages, setMessages] = useState<ThreadMessage[] | null>(null);
  const path = `/v1/affiliates/${encodeURIComponent(affiliateId)}/messages`;
  const load = useCallback(async () => {
    const res = await apiFetch<{ data: ThreadMessage[] }>(path);
    setMessages(res.data);
    if (canWrite && res.data.some((m) => m.sender === "partner")) {
      await apiFetch(`${path}/read`, { method: "POST", body: "{}" }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [affiliateId, canWrite]);
  useEffect(() => {
    void load().catch(() => setMessages([]));
  }, [load]);
  if (!messages) return <p className="of-muted">{t("messages.loading", undefined, "Loading messages…")}</p>;
  return (
    <MessageThread
      t={t}
      viewer="brand"
      messages={messages}
      counterpartName={partnerName}
      locale={locale}
      disabledReason={canWrite ? undefined : t("messages.readOnly", undefined, "Your role can read messages but not send them.")}
      onSend={async (body) => {
        try {
          const res = await apiFetch<{ data: ThreadMessage }>(path, { method: "POST", body: JSON.stringify({ body }) });
          setMessages((m) => [...(m ?? []), res.data]);
        } catch (err) {
          notify(err instanceof Error && err.message ? err.message : t("messages.sendFailed", undefined, "Couldn't send the message. Try again."), "error");
          throw err;
        }
      }}
    />
  );
}

/** Partner portal: the partner's thread with the brand. */
export function PortalMessagesPanel({
  t,
  apiFetch,
  brandName,
  readOnly,
  notify,
  locale,
}: {
  t: T;
  apiFetch: ApiFetch;
  brandName: string;
  /** A team member's "view as" preview: read only. */
  readOnly?: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  locale?: string;
}) {
  const [messages, setMessages] = useState<ThreadMessage[] | null>(null);
  const load = useCallback(async () => {
    const res = await apiFetch<{ data: ThreadMessage[]; unread: number }>("/portal/api/messages");
    setMessages(res.data);
    if (!readOnly && res.unread > 0) await apiFetch("/portal/api/messages/read", { method: "POST", body: "{}" }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);
  useEffect(() => {
    void load().catch(() => setMessages([]));
  }, [load]);
  // Opened from the email ("…/portal#messages") or the notice: the card renders after loading, so scroll then.
  const loaded = messages !== null;
  useEffect(() => {
    const w = globalThis as { location?: { hash?: string }; document?: { getElementById?: (id: string) => { scrollIntoView?: (o: unknown) => void } | null } };
    if (loaded && w.location?.hash === "#messages") w.document?.getElementById?.("messages")?.scrollIntoView?.({ block: "start" });
  }, [loaded]);
  if (!messages) return null;
  return (
    <section id="messages" className="of-card of-stack" style={{ gap: 10, marginTop: 18 }} aria-labelledby="of-portal-messages-title">
      <h2 id="of-portal-messages-title" style={{ margin: 0, fontSize: 16 }}>
        {t("messages.portalTitle", { brand: brandName }, "Messages with {{brand}}")}
      </h2>
      <MessageThread
        t={t}
        viewer="partner"
        messages={messages}
        counterpartName={brandName}
        locale={locale}
        disabledReason={readOnly ? t("messages.previewReadOnly", undefined, "Preview: messages can't be sent as the partner.") : undefined}
        onSend={async (body) => {
          try {
            const res = await apiFetch<{ data: ThreadMessage }>("/portal/api/messages", { method: "POST", body: JSON.stringify({ body }) });
            setMessages((m) => [...(m ?? []), res.data]);
          } catch (err) {
            notify(err instanceof Error && err.message ? err.message : t("messages.sendFailed", undefined, "Couldn't send the message. Try again."), "error");
            throw err;
          }
        }}
      />
    </section>
  );
}

/** Top of the portal home: the brand sent messages the partner hasn't read yet. */
export function PortalUnreadMessagesNotice({ t, count, brandName }: { t: T; count: number; brandName: string }) {
  if (count <= 0) return null;
  return (
    <a
      href="#messages"
      className="of-card"
      role="status"
      style={{ display: "block", margin: "0 0 14px", padding: "10px 14px", fontSize: 13.5, fontWeight: 600, textDecoration: "none" }}
      onClick={(e) => {
        const el = (globalThis as { document?: { getElementById?: (id: string) => { scrollIntoView?: (o: unknown) => void } | null } }).document?.getElementById?.("messages");
        if (el?.scrollIntoView) {
          e.preventDefault();
          el.scrollIntoView({ block: "start", behavior: "smooth" });
        }
      }}
      data-testid="portal-unread-messages"
    >
      {t("messages.unreadNotice", { count, brand: brandName }, "{{brand}} sent you {{count}} new {{count|message|messages}}. Read and reply →")}
    </a>
  );
}

/** Console, above the partner list: partners whose messages nobody has read yet. Hidden when there are none. */
export function UnreadPartnerMessages({
  t,
  apiFetch,
  programId,
  renderPartnerLink,
}: {
  t: T;
  apiFetch: ApiFetch;
  programId?: string;
  /** A link to that partner's Messages tab, in the app's own router. */
  renderPartnerLink: (affiliateId: string, label: string) => React.ReactNode;
}) {
  const [rows, setRows] = useState<Array<{ affiliateId: string; displayName: string; unread: number }>>([]);
  useEffect(() => {
    apiFetch<{ data: Array<{ affiliateId: string; displayName: string; unread: number }> }>(
      `/v1/messages/unread${programId ? `?programId=${encodeURIComponent(programId)}` : ""}`,
    )
      .then((r) => setRows(r.data))
      .catch(() => setRows([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  if (!rows.length) return null;
  return (
    <div className="of-card of-stack" style={{ gap: 6, marginBottom: 14 }} role="status" data-testid="unread-partner-messages">
      <strong style={{ fontSize: 14 }}>
        {t("messages.unreadPartnersTitle", { count: rows.length }, "{{count}} {{count|partner|partners}} waiting for a reply")}
      </strong>
      <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
        {rows.slice(0, 12).map((r) => (
          <span key={r.affiliateId}>
            {renderPartnerLink(r.affiliateId, `${r.displayName} (${r.unread})`)}
          </span>
        ))}
      </div>
    </div>
  );
}
