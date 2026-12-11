import React, { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
type Metric = "sales" | "revenue" | "commission";

interface Contest {
  id: string;
  title: string;
  description: string | null;
  metric: Metric;
  startsAt: number;
  endsAt: number;
  prizes: Array<{ rank: number; label: string }>;
  showNames: boolean;
  status: "scheduled" | "running" | "ended";
}

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");
const checkedOf = (e: { target: unknown }): boolean => Boolean((e.target as { checked?: unknown }).checked);
const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** A contest value as people read it: a count of sales, or money in the program's currency. */
function formatValue(metric: Metric, value: number, currency: string, locale?: string): string {
  if (metric === "sales") return String(value);
  try {
    const nf = new Intl.NumberFormat(locale || undefined, { style: "currency", currency });
    const digits = nf.resolvedOptions().maximumFractionDigits ?? 2;
    return nf.format(value / 10 ** digits);
  } catch {
    return `${(value / 100).toFixed(2)} ${currency}`;
  }
}

const fmtDate = (ms: number, locale?: string) => {
  try {
    return new Intl.DateTimeFormat(locale || undefined, { dateStyle: "medium" }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
};

const metricLabel = (t: T, m: Metric) =>
  m === "sales"
    ? t("contests.metricSales", undefined, "Most sales")
    : m === "revenue"
      ? t("contests.metricRevenue", undefined, "Most revenue")
      : t("contests.metricCommission", undefined, "Most commission earned");

const statusLabel = (t: T, s: Contest["status"]) =>
  s === "running" ? t("contests.statusRunning", undefined, "Running") : s === "scheduled" ? t("contests.statusScheduled", undefined, "Starts soon") : t("contests.statusEnded", undefined, "Ended");

/** "1: $200 bonus" lines ⇄ prizes. */
const prizesToText = (p: Contest["prizes"]) => p.map((x) => `${x.rank}: ${x.label}`).join("\n");
const textToPrizes = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^(\d{1,3})\s*[:.)\-]\s*(.+)$/.exec(l);
      return m ? { rank: Number(m[1]), label: m[2]!.trim() } : { rank: 0, label: l };
    });

/** Console (Partners page): create contests, see standings, link winners for their prize bonus. */
export function ContestsPanel({
  t,
  apiFetch,
  programId,
  canWrite,
  notify,
  locale,
  renderPartnerLink,
}: {
  t: T;
  apiFetch: ApiFetch;
  programId: string;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  locale?: string;
  /** A link to the partner's page (where a prize bonus is paid). */
  renderPartnerLink: (affiliateId: string, label: string) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ data: Contest[]; currency: string } | null>(null);
  const [form, setForm] = useState<{ title: string; metric: Metric; start: string; end: string; prizes: string; showNames: boolean } | null>(null);
  const [standings, setStandings] = useState<Record<string, Array<{ rank: number; affiliateId: string; displayName: string; value: number }>>>({});
  const [busy, setBusy] = useState(false);
  const base = `/v1/programs/${encodeURIComponent(programId)}/contests`;
  const load = () =>
    apiFetch<{ data: Contest[]; currency: string }>(base)
      .then(setList)
      .catch(() => setList({ data: [], currency: "USD" }));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  if (!list) return null;
  const live = list.data.filter((c) => c.status !== "ended").length;
  const today = new Date().toISOString().slice(0, 10);
  const in30 = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  return (
    <div className="of-card of-stack" style={{ gap: 10, marginBottom: 14 }} data-testid="contests-panel">
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <button type="button" className="of-btn of-btn-ghost of-btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)} style={{ fontWeight: 600 }}>
          {open ? "▾" : "▸"} {t("contests.title", undefined, "Contests")} {live > 0 ? `· ${t("contests.liveCount", { count: live }, "{{count}} running or upcoming")}` : ""}
        </button>
        {open && canWrite && !form && (
          <button type="button" className="of-btn of-btn-sm" onClick={() => setForm({ title: "", metric: "sales", start: today, end: in30, prizes: "1: ", showNames: false })}>
            {t("contests.new", undefined, "New contest")}
          </button>
        )}
      </div>
      {open && (
        <>
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {t(
              "contests.intro",
              undefined,
              "Run a time-boxed race with prizes. Partners see the leaderboard in their portal; only live, non-refunded sales count. Pay prizes as a bonus from the winner's page.",
            )}
          </p>
          {form && (
            <form
              className="of-stack"
              style={{ gap: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (busy) return;
                setBusy(true);
                const startsAt = new Date(`${form.start}T00:00:00`).getTime();
                const endsAt = new Date(`${form.end}T23:59:59`).getTime();
                apiFetch(base, {
                  method: "POST",
                  body: JSON.stringify({ title: form.title, metric: form.metric, startsAt, endsAt, prizes: textToPrizes(form.prizes), showNames: form.showNames }),
                })
                  .then(async () => {
                    notify(t("contests.created", undefined, "Contest created. Partners can see it in their portal."));
                    setForm(null);
                    await load();
                  })
                  .catch((err) => notify(errMessage(err, t("contests.failed", undefined, "Couldn't save the contest.")), "error"))
                  .finally(() => setBusy(false));
              }}
            >
              <label className="of-stack" style={{ gap: 4 }}>
                <span style={{ fontSize: 12.5 }}>{t("contests.fieldTitle", undefined, "Name")}</span>
                <input className="of-input" maxLength={120} required value={form.title} onChange={(e) => setForm({ ...form, title: valueOf(e) })} />
              </label>
              <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <label className="of-stack" style={{ gap: 4 }}>
                  <span style={{ fontSize: 12.5 }}>{t("contests.fieldMetric", undefined, "Ranked by")}</span>
                  <select className="of-input" value={form.metric} onChange={(e) => setForm({ ...form, metric: valueOf(e) as Metric })}>
                    {(["sales", "revenue", "commission"] as const).map((m) => (
                      <option key={m} value={m}>
                        {metricLabel(t, m)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="of-stack" style={{ gap: 4 }}>
                  <span style={{ fontSize: 12.5 }}>{t("contests.fieldStart", undefined, "Starts")}</span>
                  <input className="of-input" type="date" required value={form.start} onChange={(e) => setForm({ ...form, start: valueOf(e) })} />
                </label>
                <label className="of-stack" style={{ gap: 4 }}>
                  <span style={{ fontSize: 12.5 }}>{t("contests.fieldEnd", undefined, "Ends")}</span>
                  <input className="of-input" type="date" required value={form.end} onChange={(e) => setForm({ ...form, end: valueOf(e) })} />
                </label>
              </div>
              <label className="of-stack" style={{ gap: 4 }}>
                <span style={{ fontSize: 12.5 }}>{t("contests.fieldPrizes", undefined, "Prizes, one per line (place: prize)")}</span>
                <textarea className="of-input" rows={3} value={form.prizes} placeholder={"1: $200 bonus\n2: $100 bonus"} onChange={(e) => setForm({ ...form, prizes: valueOf(e) })} />
              </label>
              <label className="of-row" style={{ gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={form.showNames} onChange={(e) => setForm({ ...form, showNames: checkedOf(e) })} />
                {t("contests.fieldShowNames", undefined, "Show partners' names on the leaderboard (otherwise others appear as anonymous places)")}
              </label>
              <div className="of-row" style={{ gap: 8 }}>
                <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={busy || !form.title.trim()}>
                  {t("contests.save", undefined, "Create contest")}
                </button>
                <button type="button" className="of-btn of-btn-sm" onClick={() => setForm(null)}>
                  {t("contests.cancel", undefined, "Cancel")}
                </button>
              </div>
            </form>
          )}
          {list.data.length === 0 && !form && (
            <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
              {t("contests.empty", undefined, "No contests yet.")}
            </p>
          )}
          {list.data.map((c) => (
            <div key={c.id} className="of-stack" style={{ gap: 6, borderTop: "1px solid var(--border, #e5e5de)", paddingTop: 8 }}>
              <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span>
                  <strong>{c.title}</strong> <span className="of-badge">{statusLabel(t, c.status)}</span>{" "}
                  <span className="of-muted" style={{ fontSize: 12.5 }}>
                    {metricLabel(t, c.metric)} · {fmtDate(c.startsAt, locale)} – {fmtDate(c.endsAt, locale)}
                    {c.prizes.length ? ` · ${c.prizes.map((p) => `#${p.rank} ${p.label}`).join(", ")}` : ""}
                  </span>
                </span>
                <span className="of-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="of-btn of-btn-sm"
                    onClick={() =>
                      apiFetch<{ data: { standings: Array<{ rank: number; affiliateId: string; displayName: string; value: number }> } }>(`${base}/${c.id}/standings`)
                        .then((r) => setStandings((s) => ({ ...s, [c.id]: r.data.standings })))
                        .catch((err) => notify(errMessage(err, t("contests.failed", undefined, "Couldn't save the contest.")), "error"))
                    }
                  >
                    {t("contests.standings", undefined, "Standings")}
                  </button>
                  {canWrite && (
                    <button
                      type="button"
                      className="of-btn of-btn-sm of-btn-ghost"
                      onClick={() =>
                        apiFetch(`${base}/${c.id}`, { method: "DELETE" })
                          .then(load)
                          .catch((err) => notify(errMessage(err, t("contests.failed", undefined, "Couldn't save the contest.")), "error"))
                      }
                    >
                      {t("contests.delete", undefined, "Delete")}
                    </button>
                  )}
                </span>
              </div>
              {standings[c.id] && (
                <ol style={{ margin: 0, paddingInlineStart: 20, fontSize: 13 }}>
                  {standings[c.id]!.length === 0 && <li style={{ listStyle: "none" }}>{t("contests.noEntries", undefined, "No qualifying sales yet.")}</li>}
                  {standings[c.id]!.slice(0, 20).map((s) => {
                    const prize = c.prizes.find((p) => p.rank === s.rank);
                    return (
                      <li key={s.affiliateId}>
                        {renderPartnerLink(s.affiliateId, s.displayName)} — {formatValue(c.metric, s.value, list.currency, locale)}
                        {prize ? ` · ${t("contests.prize", undefined, "Prize")}: ${prize.label}` : ""}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** Partner portal home: running (and recently ended) contests, the leaderboard and the partner's own place. */
export function PortalContestsCard({ t, apiFetch, locale }: { t: T; apiFetch: ApiFetch; locale?: string }) {
  const [data, setData] = useState<
    Array<
      Contest & {
        currency: string;
        participants: number;
        top: Array<{ rank: number; name: string | null; isYou: boolean; value: number }>;
        you: { rank: number; value: number } | null;
      }
    >
  >([]);
  useEffect(() => {
    apiFetch<{ data: typeof data }>("/portal/api/contests")
      .then((r) => setData(r.data))
      .catch(() => setData([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!data.length) return null;
  return (
    <section className="of-card of-stack" style={{ gap: 12, marginTop: 18 }} aria-labelledby="of-portal-contests-title" data-testid="portal-contests">
      <h2 id="of-portal-contests-title" style={{ margin: 0, fontSize: 16 }}>
        {t("contests.portalTitle", undefined, "Contests")}
      </h2>
      {data.map((c) => (
        <div key={c.id} className="of-stack" style={{ gap: 6 }}>
          <div>
            <strong>{c.title}</strong> <span className="of-badge">{statusLabel(t, c.status)}</span>
            <div className="of-muted" style={{ fontSize: 12.5 }}>
              {metricLabel(t, c.metric)} · {fmtDate(c.startsAt, locale)} – {fmtDate(c.endsAt, locale)}
              {c.prizes.length ? ` · ${c.prizes.map((p) => `#${p.rank} ${p.label}`).join(", ")}` : ""}
            </div>
            {c.description && <p style={{ margin: "4px 0 0", fontSize: 13, whiteSpace: "pre-wrap" }}>{c.description}</p>}
          </div>
          {c.status !== "scheduled" && (
            <p style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>
              {c.you
                ? t("contests.yourPlace", { rank: c.you.rank, total: c.participants, value: formatValue(c.metric, c.you.value, c.currency, locale) }, "You're #{{rank}} of {{total}} ({{value}}).")
                : t("contests.notYet", undefined, "You're not on the board yet: your next sale counts.")}
            </p>
          )}
          {c.top.length > 0 && (
            <ol style={{ margin: 0, paddingInlineStart: 20, fontSize: 13 }}>
              {c.top.map((r) => (
                <li key={r.rank} style={r.isYou ? { fontWeight: 700 } : undefined}>
                  {r.isYou ? t("contests.you", undefined, "You") : (r.name ?? t("contests.anonymous", { rank: r.rank }, "Partner #{{rank}}"))} — {formatValue(c.metric, r.value, c.currency, locale)}
                </li>
              ))}
            </ol>
          )}
        </div>
      ))}
    </section>
  );
}
