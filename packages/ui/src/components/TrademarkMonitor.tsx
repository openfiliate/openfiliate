import React, { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

interface Finding {
  id: string;
  affiliateId: string;
  partnerName: string | null;
  handle: string | null;
  keyword: string;
  adTitle: string;
  adUrl: string;
  foundAt: number;
}

interface MonitorSettings {
  enabled: boolean;
  keywords: string[];
  available: boolean;
  /** Whether the plan can start monitoring. A program that has it on keeps it. */
  planAllows?: boolean;
}

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");

/** Console: watch paid search ads on the brand's keywords for partners bidding on it. */
export function TrademarkMonitorCard({
  t,
  apiFetch,
  programId,
  canWrite,
  notify,
  locale,
  renderPartnerLink,
  planNote,
}: {
  t: T;
  apiFetch: ApiFetch;
  programId: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  locale?: string;
  renderPartnerLink: (affiliateId: string, label: string) => React.ReactNode;
  /** Shown instead of the settings when the workspace's plan can't start monitoring (which plan can). */
  planNote?: React.ReactNode;
}) {
  const [cfg, setCfg] = useState<MonitorSettings | null>(null);
  const [draft, setDraft] = useState("");
  const [findings, setFindings] = useState<Finding[]>([]);
  const [busy, setBusy] = useState(false);
  const base = `/v1/programs/${encodeURIComponent(programId)}`;
  useEffect(() => {
    apiFetch<{ data: MonitorSettings }>(`${base}/trademark-monitoring`)
      .then((r) => {
        setCfg(r.data);
        setDraft(r.data.keywords.join(", "));
      })
      .catch(() => setCfg(null));
    apiFetch<{ data: Finding[] }>(`${base}/trademark-findings`)
      .then((r) => setFindings(r.data))
      .catch(() => setFindings([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  if (!cfg) return null;
  const locked = cfg.planAllows === false && !cfg.enabled;
  const keywords = draft.split(",").map((k) => k.trim()).filter(Boolean);
  const save = (enabled: boolean) => {
    setBusy(true);
    apiFetch<{ data: MonitorSettings }>(`${base}/trademark-monitoring`, {
      method: "PUT",
      body: JSON.stringify({ enabled, keywords }),
    })
      .then((r) => {
        setCfg(r.data);
        notify(enabled ? t("trademark.on", undefined, "Monitoring is on. Brand keywords are checked once a day.") : t("trademark.saved", undefined, "Saved."));
      })
      .catch((err) => notify(err instanceof Error && err.message ? err.message : t("trademark.failed", undefined, "Couldn't save."), "error"))
      .finally(() => setBusy(false));
  };
  const fmt = (ms: number) => {
    try {
      return new Intl.DateTimeFormat(locale || undefined, { dateStyle: "medium" }).format(new Date(ms));
    } catch {
      return new Date(ms).toISOString().slice(0, 10);
    }
  };
  return (
    <section className="of-card of-stack" style={{ gap: 8 }} aria-labelledby="of-trademark-title" data-testid="trademark-monitor">
      <h3 id="of-trademark-title" className="of-card-title" style={{ margin: 0 }}>
        {t("trademark.title", undefined, "Brand-bidding monitor")}
      </h3>
      <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
        {t(
          "trademark.intro",
          undefined,
          "Once a day we search your brand keywords and flag paid ads that send people through a partner's referral link, and email you about new ones.",
        )}
      </p>
      {locked && planNote}
      {!locked && !cfg.available && (
        <p className="of-badge of-badge-warn" style={{ margin: 0, whiteSpace: "normal" }} role="note">
          {t("trademark.unavailable", undefined, "Needs a search API key on this deployment (DataForSEO / SerpAPI). Settings are saved and start working once it's added.")}
        </p>
      )}
      {!locked && <label className="of-stack" style={{ gap: 4 }}>
        <span style={{ fontSize: 12.5 }}>{t("trademark.keywords", undefined, "Brand keywords, comma separated (up to 5)")}</span>
        <input className="of-input" disabled={!canWrite} value={draft} placeholder="acme, acme coupon" onChange={(e) => setDraft(valueOf(e))} />
      </label>}
      {canWrite && !locked && (
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="of-btn of-btn-sm of-btn-primary" disabled={busy || keywords.length === 0} onClick={() => save(true)}>
            {cfg.enabled ? t("trademark.update", undefined, "Save keywords") : t("trademark.enable", undefined, "Start monitoring")}
          </button>
          {cfg.enabled && (
            <button type="button" className="of-btn of-btn-sm" disabled={busy} onClick={() => save(false)}>
              {t("trademark.disable", undefined, "Stop monitoring")}
            </button>
          )}
        </div>
      )}
      {findings.length > 0 ? (
        <ul style={{ margin: 0, paddingInlineStart: 18, fontSize: 13 }}>
          {findings.slice(0, 20).map((f) => (
            <li key={f.id} style={{ overflowWrap: "anywhere" }}>
              {fmt(f.foundAt)} · {renderPartnerLink(f.affiliateId, f.partnerName ? `${f.partnerName} (@${f.handle ?? ""})` : `@${f.handle ?? ""}`)} · “{f.keyword}” · {f.adTitle}
            </li>
          ))}
        </ul>
      ) : (
        cfg.enabled && (
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {t("trademark.none", undefined, "No partner ads found on your keywords so far.")}
          </p>
        )
      )}
    </section>
  );
}
