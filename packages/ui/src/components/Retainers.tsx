import React, { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

interface Retainer {
  id: string;
  amountMinor: number;
  currency: string;
  intervalMonths: number;
  totalPayments: number;
  paymentsMade: number;
  nextDueAt: number | null;
  status: "active" | "ended" | "canceled";
  memo: string;
}

const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");
const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

const digitsFor = (currency: string) => {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
};
const money = (minor: number, currency: string, locale?: string) => {
  try {
    return new Intl.NumberFormat(locale || undefined, { style: "currency", currency }).format(minor / 10 ** digitsFor(currency));
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
};
const day = (ms: number, locale?: string) => {
  try {
    return new Intl.DateTimeFormat(locale || undefined, { dateStyle: "medium" }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
};

function describe(t: T, r: Retainer, locale?: string): string {
  const every =
    r.intervalMonths === 1
      ? t("retainers.everyMonth", { amount: money(r.amountMinor, r.currency, locale) }, "{{amount}} a month")
      : t("retainers.everyNMonths", { amount: money(r.amountMinor, r.currency, locale), months: r.intervalMonths }, "{{amount}} every {{months}} months");
  const progress = t("retainers.progress", { made: r.paymentsMade, total: r.totalPayments }, "{{made}} of {{total}} paid");
  const next =
    r.status === "active" && r.nextDueAt
      ? t("retainers.next", { date: day(r.nextDueAt, locale) }, "next on {{date}}")
      : r.status === "canceled"
        ? t("retainers.canceled", undefined, "canceled")
        : t("retainers.ended", undefined, "finished");
  return `${every} · ${progress} · ${next}`;
}

/** Console, partner's Payouts tab: set up and cancel retainers (needs payout rights). */
export function PartnerRetainersPanel({
  t,
  apiFetch,
  affiliateId,
  currency,
  canPay,
  partnerActive,
  notify,
  locale,
}: {
  t: T;
  apiFetch: ApiFetch;
  affiliateId: string;
  currency: string;
  canPay: boolean;
  partnerActive: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  locale?: string;
}) {
  const [rows, setRows] = useState<Retainer[] | null>(null);
  const [form, setForm] = useState<{ amount: string; payments: string; interval: string; memo: string; start: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/v1/affiliates/${encodeURIComponent(affiliateId)}/retainers`;
  const load = () =>
    apiFetch<{ data: Retainer[] }>(base)
      .then((r) => setRows(r.data))
      .catch(() => setRows([]));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [affiliateId]);
  if (!rows) return null;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="of-card of-stack" style={{ gap: 8 }} data-testid="partner-retainers">
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <strong style={{ fontSize: 14 }}>{t("retainers.title", undefined, "Retainers")}</strong>
        {canPay && partnerActive && !form && (
          <button type="button" className="of-btn of-btn-sm" onClick={() => setForm({ amount: "", payments: "3", interval: "1", memo: "", start: today })}>
            {t("retainers.new", undefined, "Add retainer")}
          </button>
        )}
      </div>
      <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
        {t(
          "retainers.intro",
          undefined,
          "A fixed payment on a schedule, for example for ongoing content. Each payment is added to the partner's earnings and paid out like any commission. It pauses while the partner is paused and stops if they leave.",
        )}
      </p>
      {form && (
        <form
          className="of-stack"
          style={{ gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) return;
            const amountMinor = Math.round(Number(form.amount.replace(",", ".")) * 10 ** digitsFor(currency));
            const startAt = form.start === today ? undefined : new Date(`${form.start}T00:00:00`).getTime();
            setBusy(true);
            apiFetch(base, {
              method: "POST",
              body: JSON.stringify({ amountMinor, payments: Number(form.payments), intervalMonths: Number(form.interval), memo: form.memo, startAt }),
            })
              .then(async () => {
                notify(t("retainers.created", undefined, "Retainer set up. The partner sees it in their portal."));
                setForm(null);
                await load();
              })
              .catch((err) => notify(errMessage(err, t("retainers.failed", undefined, "Couldn't save the retainer.")), "error"))
              .finally(() => setBusy(false));
          }}
        >
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <label className="of-stack" style={{ gap: 4 }}>
              <span style={{ fontSize: 12.5 }}>{t("retainers.fieldAmount", { currency }, "Amount per payment ({{currency}})")}</span>
              <input className="of-input" inputMode="decimal" required style={{ width: 140 }} value={form.amount} onChange={(e) => setForm({ ...form, amount: valueOf(e) })} />
            </label>
            <label className="of-stack" style={{ gap: 4 }}>
              <span style={{ fontSize: 12.5 }}>{t("retainers.fieldPayments", undefined, "Number of payments")}</span>
              <input className="of-input" type="number" min={1} max={36} required style={{ width: 110 }} value={form.payments} onChange={(e) => setForm({ ...form, payments: valueOf(e) })} />
            </label>
            <label className="of-stack" style={{ gap: 4 }}>
              <span style={{ fontSize: 12.5 }}>{t("retainers.fieldInterval", undefined, "Every (months)")}</span>
              <input className="of-input" type="number" min={1} max={12} required style={{ width: 100 }} value={form.interval} onChange={(e) => setForm({ ...form, interval: valueOf(e) })} />
            </label>
            <label className="of-stack" style={{ gap: 4 }}>
              <span style={{ fontSize: 12.5 }}>{t("retainers.fieldStart", undefined, "First payment")}</span>
              <input className="of-input" type="date" min={today} required value={form.start} onChange={(e) => setForm({ ...form, start: valueOf(e) })} />
            </label>
          </div>
          <label className="of-stack" style={{ gap: 4 }}>
            <span style={{ fontSize: 12.5 }}>{t("retainers.fieldMemo", undefined, "What it's for (the partner sees this)")}</span>
            <input className="of-input" maxLength={200} required value={form.memo} onChange={(e) => setForm({ ...form, memo: valueOf(e) })} />
          </label>
          <div className="of-row" style={{ gap: 8 }}>
            <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={busy || !form.amount || form.memo.trim().length < 3}>
              {t("retainers.save", undefined, "Set up retainer")}
            </button>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setForm(null)}>
              {t("retainers.cancelForm", undefined, "Cancel")}
            </button>
          </div>
        </form>
      )}
      {rows.length === 0 && !form && (
        <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
          {t("retainers.empty", undefined, "No retainers.")}
        </p>
      )}
      {rows.map((r) => (
        <div key={r.id} className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 13 }}>
          <span>
            <strong>{r.memo}</strong> — {describe(t, r, locale)}
          </span>
          {canPay && r.status === "active" && (
            <button
              type="button"
              className="of-btn of-btn-sm of-btn-ghost"
              onClick={() =>
                apiFetch(`${base}/${r.id}/cancel`, { method: "POST", body: "{}" })
                  .then(async () => {
                    notify(t("retainers.canceledToast", undefined, "Retainer canceled. Payments already made stay with the partner."));
                    await load();
                  })
                  .catch((err) => notify(errMessage(err, t("retainers.failed", undefined, "Couldn't save the retainer.")), "error"))
              }
            >
              {t("retainers.cancel", undefined, "Cancel retainer")}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Partner portal: the partner's retainers (hidden when there are none). */
export function PortalRetainersCard({ t, apiFetch, locale }: { t: T; apiFetch: ApiFetch; locale?: string }) {
  const [rows, setRows] = useState<Retainer[]>([]);
  useEffect(() => {
    apiFetch<{ data: Retainer[] }>("/portal/api/retainers")
      .then((r) => setRows(r.data))
      .catch(() => setRows([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!rows.length) return null;
  return (
    <section className="of-card of-stack" style={{ gap: 8, marginTop: 18 }} aria-labelledby="of-portal-retainers-title" data-testid="portal-retainers">
      <h2 id="of-portal-retainers-title" style={{ margin: 0, fontSize: 16 }}>
        {t("retainers.portalTitle", undefined, "Retainers")}
      </h2>
      {rows.map((r) => (
        <p key={r.id} style={{ margin: 0, fontSize: 13.5 }}>
          <strong>{r.memo}</strong> — {describe(t, r, locale)}
        </p>
      ))}
    </section>
  );
}
