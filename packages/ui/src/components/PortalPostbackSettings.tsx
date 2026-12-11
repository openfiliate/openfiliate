import React, { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

interface Delivery {
  id: string;
  event: string;
  status: "delivered" | "retrying" | "failed" | string;
  httpStatus: number | null;
  error: string | null;
  attempt: number;
  createdAt: number;
}
interface PostbackState {
  url: string | null;
  secret: string | null;
  macros: string[];
  deliveries: Delivery[];
}

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");
const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/**
 * Partner portal: the partner's own server-to-server postback (for their tracker). Save a URL with
 * macros, send a test call, see recent results, rotate the signing secret or remove it.
 */
export function PortalPostbackSettings({
  t,
  apiFetch,
  notify,
  locale,
}: {
  t: T;
  apiFetch: ApiFetch;
  notify: (msg: string, kind?: "info" | "error") => void;
  locale?: string;
}) {
  const [state, setState] = useState<PostbackState | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [showSecret, setShowSecret] = useState(false);

  const load = async () => {
    const s = await apiFetch<PostbackState>("/portal/api/postback");
    setState(s);
    setDraft(s.url ?? "");
  };
  useEffect(() => {
    void load().catch(() => setState(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify(errMessage(err, t("postback.failed", undefined, "Couldn't save the postback. Check the URL and try again.")), "error");
    } finally {
      setBusy(false);
    }
  };
  const fmt = (ms: number) => {
    try {
      return new Intl.DateTimeFormat(locale || undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date(ms));
    } catch {
      return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
    }
  };
  const statusLabel = (d: Delivery) =>
    d.status === "delivered"
      ? t("postback.statusDelivered", undefined, "Delivered")
      : d.status === "retrying"
        ? t("postback.statusRetrying", undefined, "Will retry")
        : t("postback.statusFailed", undefined, "Failed");

  if (!state) return null;
  return (
    <fieldset className="of-stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }} data-testid="portal-postback">
      <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{t("postback.title", undefined, "Postback to your tracker")}</legend>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {t(
          "postback.intro",
          undefined,
          "We call this URL when you earn on a sale or lead, and when one is refunded. Add your click ID to links as sub1–sub5 and use the macros below to pass it back.",
        )}
      </p>
      <form
        className="of-stack"
        style={{ gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await apiFetch("/portal/api/postback", { method: "PUT", body: JSON.stringify({ url: draft.trim() }) });
            notify(t("postback.saved", undefined, "Postback saved."));
            await load();
          });
        }}
      >
        <label className="of-stack" style={{ gap: 4 }}>
          <span style={{ fontSize: 12.5 }}>{t("postback.urlLabel", undefined, "Postback URL (https)")}</span>
          <input
            className="of-input of-mono"
            type="url"
            inputMode="url"
            maxLength={1024}
            placeholder="https://tracker.example.com/postback?cid={sub1}&payout={commission}"
            value={draft}
            onChange={(e) => setDraft(valueOf(e))}
          />
        </label>
        <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
          {t("postback.macros", undefined, "Macros:")} <code className="of-mono">{state.macros.map((m) => `{${m}}`).join(" ")}</code>
        </p>
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button type="submit" className="of-btn of-btn-sm of-btn-primary" disabled={busy || !draft.trim() || draft.trim() === state.url}>
            {t("postback.save", undefined, "Save")}
          </button>
          {state.url && (
            <>
              <button
                type="button"
                className="of-btn of-btn-sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const res = await apiFetch<{ ok: boolean; httpStatus: number | null; error: string | null }>("/portal/api/postback/test", { method: "POST", body: "{}" });
                    notify(
                      res.ok
                        ? t("postback.testOk", { status: res.httpStatus ?? 200 }, "Test call delivered (HTTP {{status}}).")
                        : t("postback.testFailed", { error: res.error ?? "" }, "Test call failed: {{error}}"),
                      res.ok ? "info" : "error",
                    );
                    await load();
                  })
                }
              >
                {t("postback.test", undefined, "Send a test call")}
              </button>
              <button
                type="button"
                className="of-btn of-btn-sm of-btn-ghost"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await apiFetch("/portal/api/postback", { method: "DELETE" });
                    notify(t("postback.removed", undefined, "Postback removed."));
                    await load();
                  })
                }
              >
                {t("postback.remove", undefined, "Remove")}
              </button>
            </>
          )}
        </div>
      </form>
      {state.secret && (
        <div className="of-stack" style={{ gap: 4 }}>
          <span style={{ fontSize: 12.5 }}>
            {t(
              "postback.secretHelp",
              undefined,
              "Optional check: each call has X-OpenFiliate-Timestamp and X-OpenFiliate-Signature: v1=HMAC-SHA256(secret, \"timestamp.url\").",
            )}
          </span>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
              {showSecret ? state.secret : "pbsec_••••••••••••"}
            </code>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setShowSecret((v) => !v)}>
              {showSecret ? t("postback.hideSecret", undefined, "Hide") : t("postback.showSecret", undefined, "Show secret")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await apiFetch("/portal/api/postback/rotate-secret", { method: "POST", body: "{}" });
                  setShowSecret(true);
                  notify(t("postback.rotated", undefined, "New secret created. Update your tracker."));
                  await load();
                })
              }
            >
              {t("postback.rotate", undefined, "New secret")}
            </button>
          </div>
        </div>
      )}
      {state.deliveries.length > 0 && (
        <div className="of-table-wrap">
          <table className="of-table" style={{ fontSize: 12.5 }}>
            <caption className="of-sr-only">{t("postback.recent", undefined, "Recent postbacks")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("postback.colWhen", undefined, "When")}</th>
                <th scope="col">{t("postback.colEvent", undefined, "Event")}</th>
                <th scope="col">{t("postback.colResult", undefined, "Result")}</th>
              </tr>
            </thead>
            <tbody>
              {state.deliveries.map((d) => (
                <tr key={d.id}>
                  <td>{fmt(d.createdAt)}</td>
                  <td>{d.event}</td>
                  <td>
                    {statusLabel(d)}
                    {d.httpStatus ? ` · HTTP ${d.httpStatus}` : ""}
                    {d.error && d.status !== "delivered" ? ` · ${d.error}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </fieldset>
  );
}

/** Console: whether a partner uses a postback, where it goes and whether recent calls worked. Hidden when unused. */
export function PartnerPostbackStatus({ t, apiFetch, affiliateId }: { t: T; apiFetch: ApiFetch; affiliateId: string }) {
  const [data, setData] = useState<{ enabled: boolean; host: string | null; deliveries: Delivery[] } | null>(null);
  useEffect(() => {
    apiFetch<{ data: { enabled: boolean; host: string | null; deliveries: Delivery[] } }>(`/v1/affiliates/${encodeURIComponent(affiliateId)}/postback`)
      .then((r) => setData(r.data))
      .catch(() => setData(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [affiliateId]);
  if (!data?.enabled) return null;
  const failed = data.deliveries.filter((d) => d.status === "failed").length;
  const last = data.deliveries[0];
  return (
    <p className={`of-badge ${failed ? "of-badge-warn" : ""}`} style={{ margin: 0, whiteSpace: "normal" }} role="note" data-testid="partner-postback-status">
      {t("postback.brandStatus", { host: data.host ?? "?" }, "This partner receives postbacks at {{host}}.")}{" "}
      {last
        ? failed
          ? t("postback.brandFailures", { count: failed, total: data.deliveries.length }, "{{count}} of the last {{total}} calls failed.")
          : t("postback.brandHealthy", undefined, "Recent calls were delivered.")
        : t("postback.brandNone", undefined, "No calls yet.")}
    </p>
  );
}
