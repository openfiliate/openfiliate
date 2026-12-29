import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useActionLock } from "@openfiliate/ui";
import { Download, ExternalLink, KeyRound, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { apiDownloadFile, apiFetch } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";

/**
 * "Import from another platform": source picker, read-only API key, dry-run preview (counts,
 * sample rows, status mapping), then a background import with live progress and a downloadable
 * report. The key is never shown again: the server keeps it encrypted only while the job runs.
 */

type Source = "rewardful" | "tolt" | "firstpromoter" | "partnerstack" | "dub" | "tapfiliate" | "partnero";
const SOURCES: Array<{ id: Source; label: string; keyUrl: string; readOnly: boolean }> = [
  { id: "rewardful", label: "Rewardful", keyUrl: "https://app.getrewardful.com/company/edit", readOnly: false },
  { id: "tolt", label: "Tolt", keyUrl: "https://app.tolt.com/settings/integrations", readOnly: false },
  { id: "firstpromoter", label: "FirstPromoter", keyUrl: "https://app.firstpromoter.com/settings/integrations", readOnly: true },
  { id: "partnerstack", label: "PartnerStack", keyUrl: "https://app.partnerstack.com/settings/integrations", readOnly: false },
  { id: "dub", label: "Dub Partners", keyUrl: "https://app.dub.co/settings/tokens", readOnly: true },
  { id: "tapfiliate", label: "Tapfiliate", keyUrl: "https://app.tapfiliate.com/a/profile/", readOnly: false },
  { id: "partnero", label: "Partnero", keyUrl: "https://app.partnero.com/", readOnly: false },
];
const WHERE_FALLBACK: Record<Source, string> = {
  rewardful: "Company settings → API Secret",
  tolt: "Settings → Integrations → Tolt API",
  firstpromoter: "Settings → Integrations → Manage API keys (choose Read-only)",
  partnerstack: "Settings → Integrations → PartnerStack API keys (paste public_key:secret_key)",
  dub: "Workspace settings → API keys (choose Read only)",
  tapfiliate: "Profile settings → API key",
  partnero: "Program → Integration → API",
};

type Counts = {
  partners: { seen: number; created: number; matched: number; alreadyImported: number; skipped: number };
  links: { created: number; conflicts: number };
  coupons: { created: number; conflicts: number };
  customers: { seen: number; created: number; existing: number; alreadyImported: number; skipped: number };
  commissions: { seen: number; history: number; payable: number; alreadyImported: number; skipped: number; paidHistoryMinor: Record<string, number> };
  parents: { linked: number };
  invitesSent: number;
};
type Job = {
  id: string;
  source: Source;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  phase: string;
  counts: Counts;
  errorCount: number;
  errors?: Array<{ entity: string; sourceId: string | null; kind: string; message: string }>;
  failureReason: string | null;
  keyStored: boolean;
  createdAt: number;
};
type Preview = {
  sourceLabel: string;
  readOnlyKeyAvailable: boolean;
  sourcePrograms: Array<{ id: string; name: string }>;
  entities: Record<"codes" | "partners" | "customers" | "commissions", { available: boolean; firstPageCount: number; total: number | null; morePages: boolean }>;
  samples: {
    partners: Array<{ sourceId: string; email: string; name: string; referralCode: string | null; couponCodes: string[]; action: string; conflicts: string[] }>;
    commissions: Array<{ sourceId: string; amountMinor: number; currency: string; sourceStatus: string; status: string; treatment: string }>;
  };
  mapping: { commissionStatus: Record<string, string>; amounts: string; paidCommissions: string; unpaidApproved: string };
  warnings: string[];
};

const ACTIVE = new Set(["queued", "running"]);

export function PlatformImportWizard({
  program,
  canWrite,
  canPayouts,
  notify,
}: {
  program: { id: string; currency?: string | null } | null | undefined;
  canWrite: boolean;
  canPayouts: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const [source, setSource] = useState<Source>("rewardful");
  const [apiKey, setApiKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [sourceProgramId, setSourceProgramId] = useState("");
  const [unpaidAs, setUnpaidAs] = useState<"history" | "payable">("history");
  const [notifyPartners, setNotifyPartners] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const meta = SOURCES.find((s) => s.id === source)!;
  const currency = program?.currency || "USD";

  const recent = useQuery({
    queryKey: ["platform-imports", program?.id],
    enabled: Boolean(program?.id),
    queryFn: () => apiFetch<{ data: Job[] }>(`/v1/imports?programId=${encodeURIComponent(program!.id)}`),
  });
  // Pick up a running import after a reload.
  useEffect(() => {
    if (!jobId && recent.data?.data[0] && ACTIVE.has(recent.data.data[0].status)) setJobId(recent.data.data[0].id);
  }, [jobId, recent.data]);
  const job = useQuery({
    queryKey: ["platform-import", jobId],
    enabled: Boolean(jobId),
    queryFn: () => apiFetch<{ data: Job }>(`/v1/imports/${encodeURIComponent(jobId!)}`),
    refetchInterval: (q) => (q.state.data && !ACTIVE.has(q.state.data.data.status) ? false : 3000),
  });
  const current = job.data?.data ?? null;
  useEffect(() => {
    if (current && !ACTIVE.has(current.status)) {
      qc.invalidateQueries({ queryKey: ["affiliates"] });
      qc.invalidateQueries({ queryKey: ["coupons"] });
      qc.invalidateQueries({ queryKey: ["platform-imports", program?.id] });
    }
  }, [current?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = (dryRun: boolean) =>
    JSON.stringify({
      source,
      apiKey: apiKey.trim(),
      ...(source === "firstpromoter" ? { accountId: accountId.trim() } : {}),
      programId: program!.id,
      dryRun,
      options: { sourceProgramId: sourceProgramId || undefined, unpaidApprovedAs: unpaidAs, notifyPartners },
    });

  const runPreview = () =>
    runLocked("platform-import-preview", async () => {
      try {
        setPreview(await apiFetch<Preview>("/v1/imports", { method: "POST", body: body(true) }));
      } catch (err) {
        setPreview(null);
        notify(err instanceof Error ? err.message : t("platformImport.previewFailed", undefined, "Couldn't read from the other platform."), "error");
      }
    });
  const start = () =>
    runLocked("platform-import-start", async () => {
      if (!window.confirm(t("platformImport.confirmStart", { source: meta.label }, "Start importing from {{source}} into this program?"))) return;
      try {
        const res = await apiFetch<{ data: Job }>("/v1/imports", { method: "POST", body: body(false) });
        setApiKey("");
        setAccountId("");
        setPreview(null);
        setJobId(res.data.id);
        notify(t("platformImport.started", undefined, "Import started. You can leave this page; it keeps running."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("platformImport.startFailed", undefined, "Couldn't start the import."), "error");
      }
    });
  const cancel = () =>
    runLocked("platform-import-cancel", async () => {
      if (!current || !window.confirm(t("platformImport.confirmCancel", undefined, "Stop the import? Rows already imported stay; the key is deleted."))) return;
      try {
        await apiFetch(`/v1/imports/${encodeURIComponent(current.id)}/cancel`, { method: "POST", body: "{}" });
        await job.refetch();
        notify(t("platformImport.cancelled", undefined, "Import cancelled. The key was deleted."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("platformImport.cancelFailed", undefined, "Couldn't cancel the import."), "error");
      }
    });

  const statusLabel = (s: Job["status"]) =>
    ({
      queued: t("platformImport.statusQueued", undefined, "Waiting to start"),
      running: t("platformImport.statusRunning", undefined, "Importing"),
      completed: t("platformImport.statusCompleted", undefined, "Finished"),
      failed: t("platformImport.statusFailed", undefined, "Failed"),
      cancelled: t("platformImport.statusCancelled", undefined, "Cancelled"),
    })[s];
  const phaseLabel = (p: string) =>
    ({
      codes: t("platformImport.phaseCodes", undefined, "Reading referral and promo codes"),
      partners: t("platformImport.phasePartners", undefined, "Importing partners"),
      customers: t("platformImport.phaseCustomers", undefined, "Importing referred customers"),
      commissions: t("platformImport.phaseCommissions", undefined, "Importing commission history"),
      finalize: t("platformImport.phaseFinalize", undefined, "Finishing up"),
    })[p] ?? p;
  const actionLabel = (a: string) =>
    a === "match_existing"
      ? t("platformImport.actionMatch", undefined, "Matches an existing partner (same email)")
      : a === "already_imported"
        ? t("platformImport.actionAlready", undefined, "Already imported")
        : t("platformImport.actionCreate", undefined, "New partner");

  const whereLabel = (s: Source) =>
    ({
      rewardful: t("platformImport.whereRewardful", undefined, WHERE_FALLBACK.rewardful),
      tolt: t("platformImport.whereTolt", undefined, WHERE_FALLBACK.tolt),
      firstpromoter: t("platformImport.whereFirstpromoter", undefined, WHERE_FALLBACK.firstpromoter),
      partnerstack: t("platformImport.wherePartnerstack", undefined, WHERE_FALLBACK.partnerstack),
      dub: t("platformImport.whereDub", undefined, WHERE_FALLBACK.dub),
      tapfiliate: t("platformImport.whereTapfiliate", undefined, WHERE_FALLBACK.tapfiliate),
      partnero: t("platformImport.wherePartnero", undefined, WHERE_FALLBACK.partnero),
    })[s];
  const ready = Boolean(program && canWrite && apiKey.trim().length >= 8 && (source !== "firstpromoter" || accountId.trim()));
  const running = current && ACTIVE.has(current.status);

  return (
    <section className="of-card of-stack" style={{ gap: 10 }} aria-labelledby="of-platform-import-title" data-testid="platform-import-wizard">
      <div className="of-card-header">
        <h3 className="of-card-title" id="of-platform-import-title" style={{ margin: 0 }}>
          <KeyRound size={16} aria-hidden="true" /> {t("platformImport.title", undefined, "Import from another platform")}
        </h3>
        {!canWrite && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
      </div>
      <p className="ofs-desc">
        {t(
          "platformImport.intro",
          undefined,
          "Bring over partners, their referral and promo codes, referred customers and commission history with the other platform's API key.",
        )}
      </p>

      {current && (
        <div className="of-stack" style={{ gap: 8 }} aria-live="polite" data-testid="platform-import-progress">
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <strong style={{ fontSize: 13 }}>{t("platformImport.progressTitle", { source: SOURCES.find((s) => s.id === current.source)?.label ?? current.source }, "Import from {{source}}")}</strong>
            <span className={`of-badge ${current.status === "completed" ? "of-badge-ok" : current.status === "failed" ? "of-badge-warn" : ""}`}>{statusLabel(current.status)}</span>
            {running && <span className="ofs-hint">{phaseLabel(current.phase)}</span>}
          </div>
          <ul className="ofpf-checklist" style={{ margin: 0 }}>
            <li>
              {t(
                "platformImport.countPartners",
                { created: current.counts.partners.created, matched: current.counts.partners.matched, already: current.counts.partners.alreadyImported },
                "Partners: {{created}} new, {{matched}} matched by email, {{already}} already imported",
              )}
            </li>
            <li>
              {t(
                "platformImport.countCodes",
                { links: current.counts.links.created, coupons: current.counts.coupons.created },
                "Codes: {{links}} referral links, {{coupons}} promo codes",
              )}
            </li>
            <li>{t("platformImport.countCustomers", { created: current.counts.customers.created, existing: current.counts.customers.existing }, "Customers: {{created}} attributed, {{existing}} already here")}</li>
            <li>
              {t(
                "platformImport.countCommissions",
                { history: current.counts.commissions.history, payable: current.counts.commissions.payable },
                "Commissions: {{history}} recorded as history, {{payable}} made payable",
              )}
              {Object.entries(current.counts.commissions.paidHistoryMinor ?? {}).map(([ccy, minor]) => (
                <span key={ccy} className="ofs-hint">
                  {" "}
                  · {t("platformImport.paidElsewhere", { amount: formatMoney(minor, ccy) }, "{{amount}} already paid elsewhere (never paid again)")}
                </span>
              ))}
            </li>
            {current.counts.invitesSent > 0 && <li>{t("platformImport.countInvites", { count: current.counts.invitesSent }, "{{count}} invitation {{count|email|emails}} sent")}</li>}
          </ul>
          {current.failureReason && <p className="ofs-hint" role="alert">{current.failureReason}</p>}
          {current.errorCount > 0 && (
            <details className="ofs-advanced">
              <summary>{t("platformImport.issues", { count: current.errorCount }, "{{count}} {{count|conflict|conflicts}} or skipped {{count|row|rows}}")}</summary>
              <ul className="ofpf-checklist">
                {(current.errors ?? []).slice(0, 30).map((e, i) => (
                  <li key={i}>
                    <code>{e.sourceId ?? e.entity}</code> {e.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!running && <p className="ofs-hint">{t("platformImport.keyDeleted", undefined, "The API key has been deleted.")}</p>}
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            {running && canWrite && (
              <button type="button" className="of-btn of-btn-sm" disabled={isLocked("platform-import-cancel")} onClick={() => void cancel()}>
                <XCircle size={12} aria-hidden="true" /> {t("platformImport.cancel", undefined, "Cancel import")}
              </button>
            )}
            {current.errorCount > 0 && (
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() =>
                  void apiDownloadFile(`/v1/imports/${encodeURIComponent(current.id)}?format=csv`, `openfiliate-import-${current.id}-report.csv`).catch((err) =>
                    notify(err instanceof Error ? err.message : t("platformImport.downloadFailed", undefined, "Couldn't download the report."), "error"),
                  )
                }
              >
                <Download size={12} aria-hidden="true" /> {t("platformImport.downloadReport", undefined, "Download report (CSV)")}
              </button>
            )}
            {!running && (
              <button type="button" className="of-btn of-btn-sm" onClick={() => setJobId(null)}>
                <RefreshCw size={12} aria-hidden="true" /> {t("platformImport.newImport", undefined, "New import")}
              </button>
            )}
          </div>
        </div>
      )}

      {!current && (
        <form
          className="of-stack"
          style={{ gap: 10 }}
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void runPreview();
          }}
        >
          <div className="ofs-field">
            <label className="of-label" htmlFor="of-platform-import-source">
              {t("platformImport.source", undefined, "Platform")}
            </label>
            <select
              id="of-platform-import-source"
              className="of-select"
              style={{ maxWidth: 260 }}
              disabled={!canWrite}
              value={source}
              onChange={(e) => {
                setSource(e.target.value as Source);
                setPreview(null);
                setSourceProgramId("");
              }}
            >
              {SOURCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div className="ofs-field">
            <label className="of-label" htmlFor="of-platform-import-key">
              {t("platformImport.apiKey", undefined, "API key")}
            </label>
            <input
              id="of-platform-import-key"
              className="of-input of-mono"
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={!canWrite}
              value={apiKey}
              aria-describedby="of-platform-import-key-hint"
              onChange={(e) => {
                setApiKey(e.target.value);
                setPreview(null);
              }}
            />
            <p className="ofs-hint" id="of-platform-import-key-hint">
              {whereLabel(source)}.{" "}
              <a href={meta.keyUrl} target="_blank" rel="noopener noreferrer">
                {t("platformImport.keyHelp", { source: meta.label }, "Open {{source}}")} <ExternalLink size={10} aria-hidden="true" />
              </a>
              <br />
              {meta.readOnly
                ? t("platformImport.readOnlyTip", { source: meta.label }, "Create a read-only key: {{source}} offers one.")
                : t("platformImport.noReadOnly", { source: meta.label }, "{{source}} has no read-only keys; we only ever read with it.")}
            </p>
          </div>
          {source === "firstpromoter" && (
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-platform-import-account">
                {t("platformImport.accountId", undefined, "Account ID")}
              </label>
              <input id="of-platform-import-account" className="of-input of-mono" style={{ maxWidth: 260 }} disabled={!canWrite} value={accountId} onChange={(e) => setAccountId(e.target.value)} />
            </div>
          )}
          <p className="ofs-hint" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
            <ShieldCheck size={14} aria-hidden="true" style={{ flexShrink: 0 }} />
            {t(
              "platformImport.keySecurity",
              undefined,
              "We only read with this key. It is stored encrypted while the import runs and deleted as soon as it finishes, fails or is cancelled.",
            )}
          </p>
          <fieldset className="ofs-field" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="of-label">{t("platformImport.unpaidLabel", undefined, "Unpaid approved commissions")}</legend>
            <label className="of-row" style={{ gap: 6 }}>
              <input type="radio" name="of-platform-import-unpaid" checked={unpaidAs === "history"} disabled={!canWrite} onChange={() => setUnpaidAs("history")} />
              {t("platformImport.unpaidHistory", undefined, "Record as history only (recommended)")}
            </label>
            <label className="of-row" style={{ gap: 6 }}>
              <input type="radio" name="of-platform-import-unpaid" checked={unpaidAs === "payable"} disabled={!canWrite || !canPayouts} onChange={() => setUnpaidAs("payable")} />
              {t("platformImport.unpaidPayable", undefined, "Make them payable here (paid by your next payout run)")}
              {!canPayouts && <span className="ofs-hint"> · {t("platformImport.payableNeedsRole", undefined, "Needs payout permission.")}</span>}
            </label>
            <p className="ofs-hint">{t("platformImport.paidNote", undefined, "Paid commissions are always recorded as history and never paid again.")}</p>
          </fieldset>
          <label className="of-row" style={{ gap: 6 }}>
            <input type="checkbox" checked={notifyPartners} disabled={!canWrite} onChange={(e) => setNotifyPartners(e.target.checked)} />
            {t("platformImport.notify", undefined, "Email new partners an invitation when the import finishes (off by default)")}
          </label>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button type="submit" className="of-btn of-btn-sm" disabled={!ready || isLocked("platform-import-preview")}>
              {t("platformImport.preview", undefined, "Preview (nothing is imported)")}
            </button>
            <button type="button" className="of-btn of-btn-primary of-btn-sm" disabled={!ready || !preview || isLocked("platform-import-start")} onClick={() => void start()}>
              {t("platformImport.start", undefined, "Start import")}
            </button>
          </div>
        </form>
      )}

      {!current && preview && (
        <div className="ofpf-preview of-stack" style={{ gap: 8 }} aria-live="polite" data-testid="platform-import-preview">
          <strong style={{ fontSize: 13 }}>{t("platformImport.previewTitle", undefined, "Preview (first page of each list)")}</strong>
          {preview.sourcePrograms.length > 1 && (
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-platform-import-sprog">
                {t("platformImport.sourceProgram", undefined, "Their campaign / program")}
              </label>
              <select id="of-platform-import-sprog" className="of-select" style={{ maxWidth: 260 }} value={sourceProgramId} onChange={(e) => setSourceProgramId(e.target.value)}>
                <option value="">{t("platformImport.sourceProgramAll", undefined, "All")}</option>
                {preview.sourcePrograms.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name || p.id}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="ofpf-stats">
            {(["partners", "customers", "commissions"] as const).map((k) => {
              const e = preview.entities[k];
              const name = {
                partners: t("platformImport.entityPartners", undefined, "Partners"),
                customers: t("platformImport.entityCustomers", undefined, "Customers"),
                commissions: t("platformImport.entityCommissions", undefined, "Commissions"),
              }[k];
              return (
                <span key={k} className="of-badge">
                  {name}:{" "}
                  {!e.available
                    ? t("platformImport.notAvailable", undefined, "not available")
                    : e.total != null
                      ? t("platformImport.total", { count: e.total }, "{{count}} in total")
                      : e.morePages
                        ? t("platformImport.firstPageMore", { count: e.firstPageCount }, "{{count}}+ (more pages)")
                        : String(e.firstPageCount)}
                </span>
              );
            })}
          </div>
          {preview.samples.partners.length > 0 && (
            <div className="of-table-wrap">
              <table className="of-table">
                <thead>
                  <tr>
                    <th>{t("platformImport.colEmail", undefined, "Email")}</th>
                    <th>{t("platformImport.colCode", undefined, "Referral / promo code")}</th>
                    <th>{t("platformImport.colAction", undefined, "What happens")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.samples.partners.map((p) => (
                    <tr key={p.sourceId}>
                      <td>{p.email}</td>
                      <td className="of-mono">{[p.referralCode, ...p.couponCodes].filter(Boolean).join(", ") || "—"}</td>
                      <td>
                        {actionLabel(p.action)}
                        {p.conflicts.map((c, i) => (
                          <div key={i} className="ofs-hint">
                            {c}
                          </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {preview.samples.commissions.length > 0 && (
            <div className="of-table-wrap">
              <table className="of-table">
                <thead>
                  <tr>
                    <th>{t("platformImport.colAmount", undefined, "Amount")}</th>
                    <th>{t("platformImport.colTheirStatus", { source: preview.sourceLabel }, "Status in {{source}}")}</th>
                    <th>{t("platformImport.colOurStatus", undefined, "Recorded here as")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.samples.commissions.map((c) => (
                    <tr key={c.sourceId}>
                      <td>{formatMoney(c.amountMinor, c.currency || currency)}</td>
                      <td className="of-mono">{c.sourceStatus}</td>
                      <td>
                        {c.status} · {c.treatment === "payable" ? t("platformImport.treatmentPayable", undefined, "payable") : t("platformImport.treatmentHistory", undefined, "history")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <details className="ofs-advanced">
            <summary>{t("platformImport.mappingTitle", undefined, "How statuses and amounts are mapped")}</summary>
            <ul className="ofpf-checklist">
              {Object.entries(preview.mapping.commissionStatus).map(([theirs, ours]) => (
                <li key={theirs}>
                  <code>{theirs}</code> → <code>{ours}</code>
                </li>
              ))}
              <li>{preview.mapping.amounts}</li>
              <li>{preview.mapping.paidCommissions}</li>
              <li>{preview.mapping.unpaidApproved}</li>
            </ul>
          </details>
          {preview.warnings.length > 0 && (
            <ul className="ofpf-checklist">
              {preview.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          <p className="ofpf-note">{t("platformImport.rerunSafe", undefined, "Running the import again never creates duplicates: every row is matched by its id on the other platform.")}</p>
        </div>
      )}
    </section>
  );
}
