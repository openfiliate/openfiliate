import React, { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
type Screening = { score: number; fit: "strong" | "possible" | "weak"; reason: string; createdAt: number };

const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Console, a pending applicant's overview: the advisory AI fit score and a re-check button. */
export function ApplicationScreeningCard({
  t,
  apiFetch,
  affiliateId,
  canWrite,
  notify,
}: {
  t: T;
  apiFetch: ApiFetch;
  affiliateId: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const [state, setState] = useState<{ data: Screening | null; available: boolean; criteriaSet: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/v1/affiliates/${encodeURIComponent(affiliateId)}/screening`;
  useEffect(() => {
    apiFetch<{ data: Screening | null; available: boolean; criteriaSet: boolean }>(path)
      .then(setState)
      .catch(() => setState(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [affiliateId]);
  if (!state || !state.available || !state.criteriaSet) return null;
  const fitLabel = (f: Screening["fit"]) =>
    f === "strong" ? t("screening.fitStrong", undefined, "Strong fit") : f === "possible" ? t("screening.fitPossible", undefined, "Possible fit") : t("screening.fitWeak", undefined, "Weak fit");
  return (
    <div className="of-card of-stack" style={{ gap: 6, padding: 12 }} data-testid="application-screening">
      <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13.5 }}>
          {t("screening.title", undefined, "AI fit check")}
          {state.data ? (
            <>
              {" "}
              <span className={`of-badge ${state.data.fit === "strong" ? "of-badge-ok" : state.data.fit === "weak" ? "of-badge-warn" : ""}`}>
                {fitLabel(state.data.fit)} · {state.data.score}/100
              </span>
            </>
          ) : null}
        </strong>
        {canWrite && (
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              apiFetch<{ data: Screening | null }>(path, { method: "POST", body: "{}" })
                .then((r) => setState((s) => (s ? { ...s, data: r.data } : s)))
                .catch((err) => notify(errMessage(err, t("screening.failed", undefined, "The AI check didn't work this time. Try again in a moment.")), "error"))
                .finally(() => setBusy(false));
            }}
          >
            {state.data ? t("screening.recheck", undefined, "Check again") : t("screening.check", undefined, "Check fit")}
          </button>
        )}
      </div>
      {state.data && <p style={{ margin: 0, fontSize: 13 }}>{state.data.reason}</p>}
      <p className="of-muted" style={{ margin: 0, fontSize: 11.5 }}>
        {t("screening.note", undefined, "Advisory only, based on your criteria and what the applicant wrote. You decide.")}
      </p>
    </div>
  );
}
