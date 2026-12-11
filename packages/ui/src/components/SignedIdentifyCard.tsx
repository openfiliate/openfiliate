import React, { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

/** Developer settings: require browser identify calls to be signed by the brand's server. */
export function SignedIdentifyCard({
  t,
  apiFetch,
  programId,
  canWrite,
  notify,
}: {
  t: T;
  apiFetch: ApiFetch;
  programId: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const [state, setState] = useState<{ required: boolean; hasSecret: boolean } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/v1/programs/${encodeURIComponent(programId)}`;
  const load = () =>
    apiFetch<{ data: { required: boolean; hasSecret: boolean } }>(`${base}/identify-settings`)
      .then((r) => setState(r.data))
      .catch(() => setState(null));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("identify.failed", undefined, "Couldn't save the setting."), "error");
    } finally {
      setBusy(false);
    }
  };
  if (!state) return null;
  return (
    <section className="of-card of-stack" style={{ gap: 8 }} aria-labelledby="of-signed-identify-title" data-testid="signed-identify">
      <h3 id="of-signed-identify-title" className="of-card-title" style={{ margin: 0 }}>
        {t("identify.title", undefined, "Signed identify")}
      </h3>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {t(
          "identify.intro",
          undefined,
          "Stops anyone from linking customer ids to their own referral in the browser. Your server signs each customer id with this secret (HMAC-SHA256) and your page passes it as identitySignature.",
        )}
      </p>
      {secret && (
        <div className="of-stack" style={{ gap: 4 }} role="status">
          <span style={{ fontSize: 12.5 }}>{t("identify.secretOnce", undefined, "Copy this secret to your server now. It won't be shown again.")}</span>
          <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>{secret}</code>
        </div>
      )}
      <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
        {canWrite && (
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const r = await apiFetch<{ data: { secret: string } }>(`${base}/identify-secret`, { method: "POST", body: "{}" });
                setSecret(r.data.secret);
                await load();
              })
            }
          >
            {state.hasSecret ? t("identify.rotate", undefined, "Replace secret") : t("identify.create", undefined, "Create secret")}
          </button>
        )}
        <label className="of-row" style={{ gap: 6, fontSize: 13 }}>
          <input
            type="checkbox"
            disabled={!canWrite || busy || !state.hasSecret}
            checked={state.required}
            onChange={(e) => {
              const required = Boolean((e.target as { checked?: unknown }).checked);
              void run(async () => {
                await apiFetch(`${base}/identify-settings`, { method: "PUT", body: JSON.stringify({ required }) });
                notify(required ? t("identify.on", undefined, "Signed identify is required.") : t("identify.off", undefined, "Signed identify is off."));
                await load();
              });
            }}
          />
          {t("identify.require", undefined, "Require a signature on browser identify calls")}
        </label>
      </div>
    </section>
  );
}
