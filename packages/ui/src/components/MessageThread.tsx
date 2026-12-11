import React, { useEffect, useRef, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;

export interface ThreadMessage {
  id: string;
  sender: "brand" | "partner";
  body: string;
  createdAt: number;
  /** Set when one of the partner's team members wrote it. */
  teamMemberEmail?: string;
}

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");

/**
 * Two-way brand–partner messages. `viewer` decides which side's messages sit on the right.
 * The caller loads messages and sends replies; this component only renders and collects text.
 */
export function MessageThread({
  t,
  viewer,
  messages,
  counterpartName,
  onSend,
  disabledReason,
  locale,
}: {
  t: T;
  viewer: "brand" | "partner";
  messages: ThreadMessage[];
  counterpartName: string;
  onSend: (body: string) => Promise<void>;
  /** When set, the reply box is replaced by this note (e.g. a read-only team preview). */
  disabledReason?: string;
  locale?: string;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    (endRef.current as { scrollIntoView?: (o: unknown) => void } | null)?.scrollIntoView?.({ block: "nearest" });
  }, [messages.length]);
  const fmt = (ms: number) => {
    try {
      return new Intl.DateTimeFormat(locale || undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
    } catch {
      return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
    }
  };
  return (
    <div className="of-stack" style={{ gap: 10 }} data-testid="message-thread">
      <div
        className="of-stack"
        style={{ gap: 8, maxHeight: 420, overflowY: "auto", padding: 2 }}
        role="log"
        aria-live="polite"
        aria-label={t("messages.threadLabel", { name: counterpartName }, "Messages with {{name}}")}
      >
        {messages.length === 0 && (
          <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
            {t("messages.empty", { name: counterpartName }, "No messages yet. Write to {{name}} below.")}
          </p>
        )}
        {messages.map((m) => {
          const mine = m.sender === viewer;
          return (
            <div key={m.id} style={{ display: "flex", justifyContent: mine ? "flex-end" : "flex-start" }}>
              <div
                style={{
                  maxWidth: "85%",
                  padding: "8px 12px",
                  borderRadius: 12,
                  background: mine ? "var(--brand-soft, rgba(91,111,0,0.12))" : "var(--surface-2, rgba(0,0,0,0.04))",
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                  fontSize: 14,
                }}
              >
                <div className="of-muted" style={{ fontSize: 11, marginBottom: 2 }}>
                  {mine
                    ? t("messages.you", undefined, "You")
                    : m.teamMemberEmail
                      ? t("messages.teamMemberSender", { name: counterpartName, email: m.teamMemberEmail }, "{{name}} (team: {{email}})")
                      : counterpartName}{" "}
                  · {fmt(m.createdAt)}
                </div>
                {m.body}
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      {disabledReason ? (
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {disabledReason}
        </p>
      ) : (
        <form
          className="of-stack"
          style={{ gap: 6 }}
          onSubmit={async (e) => {
            e.preventDefault();
            const body = draft.trim();
            if (!body || busy) return;
            setBusy(true);
            try {
              await onSend(body);
              setDraft("");
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="of-sr-only" htmlFor="of-message-draft">
            {t("messages.draftLabel", { name: counterpartName }, "Message to {{name}}")}
          </label>
          <textarea
            id="of-message-draft"
            className="of-input"
            rows={3}
            maxLength={4000}
            value={draft}
            placeholder={t("messages.placeholder", { name: counterpartName }, "Write to {{name}}…")}
            onChange={(e) => setDraft(valueOf(e))}
          />
          <div>
            <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={busy || !draft.trim()}>
              {t("messages.send", undefined, "Send")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
