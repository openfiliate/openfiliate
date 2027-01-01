import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusBadge, useActionLock } from "@openfiliate/ui";
import { CheckCircle2, Copy, Plug, RefreshCw, Trash2 } from "lucide-react";
import { apiFetch } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import type { ProgramItem } from "./OverviewAndPrograms";

/**
 * "Connect any payment provider" — no code. The merchant picks their provider (or "Other"), pastes our
 * receiving address and their provider's signing secret into the provider's webhook settings, sends a
 * test webhook, reviews the mapping we suggest from it with a live preview, and switches it on.
 */

type Scheme =
  | { kind: "standard_webhooks" }
  | { kind: "hmac"; header: string; algorithm: "sha256" | "sha1" | "sha512"; encoding: "hex" | "base64"; prefix?: string }
  | { kind: "stripe_style"; header: string }
  | { kind: "shared_secret_header"; header: string }
  | { kind: "none" };
type Meaning = "sale" | "renewal" | "refund" | "chargeback" | "chargeback_won" | "cancel" | "payment_failed" | "ignore";
type Mapping = {
  eventType: string;
  eventMap: Record<string, Meaning>;
  eventId?: string;
  orderId: string;
  customerId?: string;
  email?: string;
  amount: string;
  amountUnit: "minor" | "major";
  refundAmount?: string;
  refundOrderId?: string;
  currency?: string;
  defaultCurrency?: string;
  clickId?: string;
  couponCode?: string;
  referralHandle?: string;
  testFlag?: string;
  testWhenFalse?: boolean;
};
type Preset = { id: string; name: string; docsUrl: string | null; signature: Scheme; checkoutHint: string; metadataKey: string };
type Source = {
  id: string;
  name: string;
  preset: string;
  envMode: "live" | "test";
  status: "awaiting_sample" | "active" | "paused";
  ingestUrl: string;
  hasSecret: boolean;
  signature: Scheme;
  mapping: Mapping | null;
  lastEventAt: number | null;
};
type Delivery = {
  id: string;
  receivedAt: number;
  signatureOk: boolean;
  eventName: string | null;
  outcome: string;
  detail: string | null;
  canReplay: boolean;
};
type Preview =
  | { valid: true; ignored: true; eventName: string }
  | { valid: false; field: string; message: string }
  | { valid: true; ignored?: false; kind: string; amountMinor: number | null; currency: string | null; orderId: string | null; clickId: string | null; couponCode: string | null; referralHandle: string | null; email: string | null };

const FIELD_ROWS: Array<{ key: keyof Mapping; required?: boolean }> = [
  { key: "eventType", required: true },
  { key: "orderId", required: true },
  { key: "amount", required: true },
  { key: "currency" },
  { key: "customerId" },
  { key: "email" },
  { key: "clickId" },
  { key: "couponCode" },
  { key: "referralHandle" },
  { key: "refundAmount" },
  { key: "refundOrderId" },
];
const MEANINGS: Meaning[] = ["sale", "renewal", "refund", "chargeback", "chargeback_won", "cancel", "payment_failed", "ignore"];

export function WebhookSourcesCard({
  program,
  envMode,
  canWrite,
  notify,
  copy,
}: {
  program: ProgramItem;
  envMode: "live" | "test";
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  copy: (text: string, successMsg: string) => unknown;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const [creating, setCreating] = useState(false);
  const [presetId, setPresetId] = useState("creem");
  const [secret, setSecret] = useState("");
  const [otherScheme, setOtherScheme] = useState<"hmac_hex" | "hmac_b64" | "standard_webhooks" | "stripe_style" | "none">("hmac_hex");
  const [otherHeader, setOtherHeader] = useState("X-Signature");

  const presets = useQuery({
    queryKey: ["webhook-source-presets"],
    queryFn: () => apiFetch<{ data: Preset[] }>("/v1/webhook-sources/presets"),
    staleTime: 3600_000,
  });
  const sources = useQuery({
    queryKey: ["webhook-sources", program.id],
    queryFn: () => apiFetch<{ data: Source[] }>(`/v1/webhook-sources?programId=${encodeURIComponent(program.id)}`),
  });
  const list = (sources.data?.data ?? []).filter((s) => s.envMode === envMode);
  const preset = presets.data?.data.find((p) => p.id === presetId);

  const schemeForOther = (): Scheme => {
    const header = otherHeader.trim() || "X-Signature";
    if (otherScheme === "standard_webhooks") return { kind: "standard_webhooks" };
    if (otherScheme === "stripe_style") return { kind: "stripe_style", header };
    if (otherScheme === "none") return { kind: "none" };
    return { kind: "hmac", header, algorithm: "sha256", encoding: otherScheme === "hmac_b64" ? "base64" : "hex" };
  };

  const create = () =>
    void runLocked("webhook-source-create", async () => {
      try {
        await apiFetch("/v1/webhook-sources", {
          method: "POST",
          body: JSON.stringify({
            programId: program.id,
            preset: presetId,
            envMode,
            ...(secret.trim() ? { secret: secret.trim() } : {}),
            ...(presetId === "other" ? { signature: schemeForOther() } : {}),
          }),
        });
        setSecret("");
        setCreating(false);
        await qc.invalidateQueries({ queryKey: ["webhook-sources", program.id] });
        notify(t("webhookSource.created", undefined, "Source created. Paste its address into your provider's webhook settings."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("webhookSource.createFailed", undefined, "Couldn't create the source."), "error");
      }
    });

  const needsSecret = presetId === "other" ? otherScheme !== "none" : preset?.signature.kind !== "none";

  return (
    <div id="webhook-sources" className="of-card of-stack" data-integration-card="webhook-sources" style={{ gap: 10 }}>
      <div>
        <h3 className="of-card-title" style={{ margin: 0 }}>
          <Plug size={16} aria-hidden="true" /> {t("webhookSource.title", undefined, "Connect any payment provider (no code)")}
        </h3>
        <p className="of-muted" style={{ margin: "4px 0 0", fontSize: 12.5 }}>
          {t(
            "webhookSource.intro",
            undefined,
            "Use Creem, Razorpay, Dodo or any provider that sends webhooks? Paste one address into its webhook settings, send a test, and we'll map its fields for you.",
          )}
        </p>
      </div>

      {list.map((s) => (
        <SourcePanel key={s.id} source={s} preset={presets.data?.data.find((p) => p.id === s.preset)} canWrite={canWrite} notify={notify} copy={copy} programId={program.id} />
      ))}

      {canWrite && !creating && (
        <div>
          <button type="button" className="of-btn of-btn-primary of-btn-sm" onClick={() => setCreating(true)}>
            <Plug size={11} aria-hidden="true" />{" "}
            {list.length ? t("webhookSource.addAnother", undefined, "Add another provider") : t("webhookSource.start", undefined, "Connect a provider")}
          </button>
        </div>
      )}

      {creating && (
        <div className="of-stack" style={{ gap: 8, padding: 10, border: "1px solid var(--border)", borderRadius: 10 }}>
          <strong style={{ fontSize: 12.5 }}>{t("webhookSource.step1", undefined, "1. Which provider takes your payments?")}</strong>
          <div className="of-row" role="radiogroup" aria-label={t("webhookSource.step1", undefined, "1. Which provider takes your payments?")} style={{ gap: 6, flexWrap: "wrap" }}>
            {(presets.data?.data ?? []).map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={presetId === p.id}
                className={`of-btn of-btn-sm ${presetId === p.id ? "of-btn-primary" : ""}`}
                onClick={() => setPresetId(p.id)}
              >
                {p.id === "other" ? t("webhookSource.other", undefined, "Other provider") : p.name}
              </button>
            ))}
          </div>
          {presetId === "other" && (
            <div className="of-stack" style={{ gap: 6 }}>
              <label style={{ fontSize: 12 }}>
                {t("webhookSource.howSigned", undefined, "How does your provider sign webhooks? (see its webhook docs)")}
                <select className="of-input" value={otherScheme} onChange={(e) => setOtherScheme(e.target.value as typeof otherScheme)} style={{ display: "block", marginTop: 4 }}>
                  <option value="hmac_hex">{t("webhookSource.schemeHmacHex", undefined, "HMAC-SHA256 of the body, hex, in a header")}</option>
                  <option value="hmac_b64">{t("webhookSource.schemeHmacB64", undefined, "HMAC-SHA256 of the body, base64, in a header")}</option>
                  <option value="standard_webhooks">{t("webhookSource.schemeStd", undefined, "Standard Webhooks (webhook-signature header)")}</option>
                  <option value="stripe_style">{t("webhookSource.schemeStripe", undefined, "t=…,v1=… header (Stripe style)")}</option>
                  <option value="none">{t("webhookSource.schemeNone", undefined, "It doesn't sign them (each credit then needs your approval)")}</option>
                </select>
              </label>
              {(otherScheme === "hmac_hex" || otherScheme === "hmac_b64" || otherScheme === "stripe_style") && (
                <label style={{ fontSize: 12 }}>
                  {t("webhookSource.headerName", undefined, "Signature header name")}
                  <input className="of-input" value={otherHeader} onChange={(e) => setOtherHeader(e.target.value)} style={{ display: "block", marginTop: 4 }} />
                </label>
              )}
            </div>
          )}
          {needsSecret && (
            <label style={{ fontSize: 12 }}>
              {t("webhookSource.secretLabel", undefined, "Your provider's webhook signing secret (you can add it later)")}
              <input
                className="of-input of-mono"
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                style={{ display: "block", marginTop: 4 }}
              />
            </label>
          )}
          <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
            {envMode === "test"
              ? t("webhookSource.testModeNote", undefined, "You're in test mode: sales from this source are test sales and never paid out.")
              : t("webhookSource.liveModeNote", undefined, "Live mode: switch the console to test mode first if you want to try it with test payments.")}
          </p>
          <div className="of-row" style={{ gap: 8 }}>
            <button type="button" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("webhook-source-create")} onClick={create}>
              {t("webhookSource.create", undefined, "Create receiving address")}
            </button>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setCreating(false)}>
              {t("common.cancel", undefined, "Cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SourcePanel({
  source,
  preset,
  canWrite,
  notify,
  copy,
  programId,
}: {
  source: Source;
  preset?: Preset;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  copy: (text: string, successMsg: string) => unknown;
  programId: string;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const [secret, setSecret] = useState("");
  const [draft, setDraft] = useState<Mapping | null>(source.mapping);
  const [preview, setPreview] = useState<Preview | null>(null);
  const waiting = source.status === "awaiting_sample";

  const deliveries = useQuery({
    queryKey: ["webhook-source-deliveries", source.id],
    enabled: canWrite,
    queryFn: () => apiFetch<{ data: Delivery[] }>(`/v1/webhook-sources/${source.id}/deliveries?limit=20`),
    refetchInterval: (q) => (waiting && !(q.state.data?.data ?? []).some((d) => d.outcome === "captured") ? 4000 : false),
  });
  const captured = (deliveries.data?.data ?? []).find((d) => d.outcome === "captured" || d.outcome === "not_valid");
  const suggestion = useQuery({
    queryKey: ["webhook-source-suggestion", source.id, captured?.id],
    enabled: canWrite && Boolean(captured) && !draft,
    queryFn: () => apiFetch<{ data: { suggestion: Mapping; eventsSeen: string[] } }>(`/v1/webhook-sources/${source.id}/suggestion`),
  });
  useEffect(() => {
    if (!draft && suggestion.data?.data.suggestion) setDraft(suggestion.data.data.suggestion);
  }, [draft, suggestion.data]);

  // Live preview of the draft against the captured delivery.
  const draftKey = useMemo(() => JSON.stringify(draft), [draft]);
  useEffect(() => {
    if (!draft || !captured) return;
    const h = setTimeout(() => {
      apiFetch<{ data: Preview }>(`/v1/webhook-sources/${source.id}/preview`, { method: "POST", body: JSON.stringify({ mapping: draft }) })
        .then((r) => setPreview(r.data))
        .catch((err) => setPreview({ valid: false, field: "mapping", message: err instanceof Error ? err.message : String(err) }));
    }, 400);
    return () => clearTimeout(h);
  }, [draftKey, captured?.id, source.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (body: Record<string, unknown>, okMsg: string) =>
    void runLocked(`webhook-source-${source.id}`, async () => {
      try {
        await apiFetch(`/v1/webhook-sources/${source.id}`, { method: "PATCH", body: JSON.stringify(body) });
        await qc.invalidateQueries({ queryKey: ["webhook-sources", programId] });
        notify(okMsg);
      } catch (err) {
        notify(err instanceof Error ? err.message : t("webhookSource.saveFailed", undefined, "Couldn't save."), "error");
      }
    });

  const replay = (id: string) =>
    void runLocked(`webhook-source-replay-${id}`, async () => {
      try {
        const r = await apiFetch<{ data: { outcome: string } }>(`/v1/webhook-sources/${source.id}/replay`, {
          method: "POST",
          body: JSON.stringify({ deliveryId: id }),
        });
        await qc.invalidateQueries({ queryKey: ["webhook-source-deliveries", source.id] });
        notify(t("webhookSource.replayed", { outcome: outcomeLabel(t, r.data.outcome) }, "Replayed: {{outcome}}"));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("webhookSource.replayFailed", undefined, "Couldn't replay."), "error");
      }
    });

  const remove = () => {
    if (!window.confirm(t("webhookSource.deleteConfirm", undefined, "Delete this source? Its address stops working right away."))) return;
    void runLocked(`webhook-source-${source.id}`, async () => {
      try {
        await apiFetch(`/v1/webhook-sources/${source.id}`, { method: "DELETE" });
        await qc.invalidateQueries({ queryKey: ["webhook-sources", programId] });
        notify(t("webhookSource.deleted", undefined, "Source deleted."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("webhookSource.deleteFailed", undefined, "Couldn't delete the source. Try again."), "error");
      }
    });
  };

  const eventNames = useMemo(() => {
    const names = new Set<string>([...Object.keys(draft?.eventMap ?? {}), ...(suggestion.data?.data.eventsSeen ?? [])]);
    return [...names];
  }, [draft, suggestion.data]);

  return (
    <div className="of-stack" style={{ gap: 8, padding: 10, border: "1px solid var(--border)", borderRadius: 10 }}>
      <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13 }}>{source.name}</strong>
        <div className="of-row" style={{ gap: 6 }}>
          <StatusBadge status={source.status === "awaiting_sample" ? "pending" : source.status} />
          {canWrite && (
            <button type="button" className="of-btn of-btn-sm" aria-label={t("webhookSource.delete", undefined, "Delete source")} onClick={remove}>
              <Trash2 size={11} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Step 2: connect */}
      <div className="of-stack" style={{ gap: 4 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>
          {t("webhookSource.step2", { provider: source.name }, "2. In {{provider}}, add a webhook endpoint with this address")}
        </span>
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>{source.ingestUrl}</code>
          <button type="button" className="of-btn of-btn-sm" onClick={() => void copy(source.ingestUrl, t("webhookSource.urlCopied", undefined, "Address copied."))}>
            <Copy size={11} aria-hidden="true" /> {t("common.copy", undefined, "Copy")}
          </button>
        </div>
        <span className="of-muted" style={{ fontSize: 12 }}>
          {t("webhookSource.eventsHint", undefined, "Turn on its payment, renewal and refund events.")}
          {preset?.docsUrl ? (
            <>
              {" "}
              <a href={preset.docsUrl} target="_blank" rel="noreferrer noopener">
                {t("webhookSource.providerDocs", undefined, "Provider's webhook docs")}
              </a>
            </>
          ) : null}
        </span>
        {source.signature.kind !== "none" && canWrite && (
          <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <input
              className="of-input of-mono"
              type="password"
              autoComplete="off"
              aria-label={t("webhookSource.secretLabelShort", undefined, "Provider signing secret")}
              placeholder={
                source.hasSecret
                  ? t("webhookSource.secretSaved", undefined, "Signing secret saved · paste to replace")
                  : t("webhookSource.secretMissing", undefined, "Paste your provider's signing secret")
              }
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              style={{ minWidth: 240 }}
            />
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={!secret.trim() || isLocked(`webhook-source-${source.id}`)}
              onClick={() => {
                patch({ secret: secret.trim() }, t("webhookSource.secretStored", undefined, "Signing secret saved."));
                setSecret("");
              }}
            >
              {t("common.save", undefined, "Save")}
            </button>
          </div>
        )}
        {source.signature.kind === "none" && (
          <span style={{ fontSize: 12, color: "var(--warn)" }}>
            {t("webhookSource.unsignedWarn", undefined, "This provider doesn't sign its webhooks, so each credit waits for your approval under Orders → Needs review.")}
          </span>
        )}
      </div>

      {/* Step 3: referral at checkout */}
      <details>
        <summary style={{ cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
          {t("webhookSource.step3", undefined, "3. Pass the partner's referral into checkout")}
        </summary>
        <div className="of-stack" style={{ gap: 6, marginTop: 6 }}>
          <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>{preset?.checkoutHint}</p>
          <pre className="of-code" style={{ margin: 0, fontSize: 11.5 }}>
            {`<!-- Hosted checkout link: of.js appends metadata[of_click_id] -->
<a href="https://your-checkout-link" data-of-checkout>Buy</a>

// Or when your server creates the checkout:
const clickId = OpenFiliate.getClickId(); // in the browser, send it to your server
// metadata: { ${preset?.metadataKey ?? "of_click_id"}: clickId }`}
          </pre>
          <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
            {t("webhookSource.codesToo", undefined, "Partner promo codes work too: if the provider's webhook includes the discount code, map it below.")}
          </p>
        </div>
      </details>

      {/* Step 4: first delivery */}
      {!captured && waiting && (
        <div className="of-row" role="status" style={{ gap: 8, fontSize: 12.5 }}>
          <RefreshCw size={12} className="of-spin" aria-hidden="true" />
          {t("webhookSource.waiting", { provider: source.name }, "4. Waiting for a webhook. Send a test event from {{provider}} (or make a test purchase).")}
        </div>
      )}

      {/* Step 5: review mapping */}
      {draft && (captured || source.status !== "awaiting_sample") && canWrite && (
        <div className="of-stack" style={{ gap: 6 }}>
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>
            {source.status === "awaiting_sample"
              ? t("webhookSource.step5", undefined, "5. Check where each value is in your provider's webhook")
              : t("webhookSource.mappingTitle", undefined, "Field mapping")}
          </span>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(140px, 190px) minmax(0, 1fr) auto", gap: "6px 8px", alignItems: "center" }}>
            {FIELD_ROWS.map((row) => (
              <label key={row.key} style={{ display: "contents", fontSize: 12 }}>
                <span style={{ fontSize: 12 }}>
                  {fieldLabel(t, row.key)}
                  {row.required ? " *" : ""}
                </span>
                <input
                  className="of-input of-mono"
                  style={{ fontSize: 12, width: "100%" }}
                  value={String(draft[row.key] ?? "")}
                  placeholder={
                    row.required
                      ? t("webhookSource.pathPlaceholder", undefined, "e.g. object.order.id")
                      : t("webhookSource.notInWebhook", undefined, "Not in this webhook (optional)")
                  }
                  // Emptied on purpose: saved as empty, so the provider's usual path isn't filled in again.
                  onChange={(e) => setDraft({ ...draft, [row.key]: e.target.value } as Mapping)}
                />
                {row.key === "amount" && (
                  <select
                    className="of-input"
                    style={{ width: "auto" }}
                    aria-label={t("webhookSource.amountUnit", undefined, "Amount unit")}
                    value={draft.amountUnit}
                    onChange={(e) => setDraft({ ...draft, amountUnit: e.target.value as "minor" | "major" })}
                  >
                    <option value="minor">{t("webhookSource.unitMinor", undefined, "in cents (4900)")}</option>
                    <option value="major">{t("webhookSource.unitMajor", undefined, "in units (49.00)")}</option>
                  </select>
                )}
                {row.key === "currency" && (
                  <input
                    className="of-input"
                    style={{ width: 90 }}
                    maxLength={3}
                    aria-label={t("webhookSource.defaultCurrency", undefined, "Default currency")}
                    placeholder={t("webhookSource.defaultCurrencyPh", undefined, "or USD")}
                    value={draft.defaultCurrency ?? ""}
                    onChange={(e) => setDraft({ ...draft, defaultCurrency: e.target.value.toUpperCase() || undefined })}
                  />
                )}
                {row.key !== "amount" && row.key !== "currency" && <span />}
              </label>
            ))}
          </div>
          <span className="of-muted" style={{ fontSize: 12 }}>
            {t("webhookSource.pathAlternatives", undefined, "If a value is in different places in different events, list them with | between: the first one found is used.")}
          </span>
          <span style={{ fontSize: 12, fontWeight: 600 }}>{t("webhookSource.eventsTitle", undefined, "What each event means")}</span>
          {eventNames.map((name) => (
            <label key={name} className="of-row" style={{ gap: 8, fontSize: 12, flexWrap: "wrap" }}>
              <code className="of-mono" style={{ minWidth: 200 }}>{name}</code>
              <select
                className="of-input"
                style={{ width: "auto" }}
                value={draft.eventMap[name] ?? "ignore"}
                onChange={(e) => setDraft({ ...draft, eventMap: { ...draft.eventMap, [name]: e.target.value as Meaning } })}
              >
                {MEANINGS.map((m) => (
                  <option key={m} value={m}>{meaningLabel(t, m)}</option>
                ))}
              </select>
            </label>
          ))}

          {preview && <PreviewLine preview={preview} />}

          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              disabled={isLocked(`webhook-source-${source.id}`) || (preview !== null && !preview.valid)}
              onClick={() =>
                patch(
                  { mapping: draft, status: "active" },
                  source.status === "active"
                    ? t("webhookSource.mappingSaved", undefined, "Mapping saved.")
                    : t("webhookSource.activated", undefined, "Switched on. New webhooks are credited to partners."),
                )
              }
            >
              <CheckCircle2 size={11} aria-hidden="true" />{" "}
              {source.status === "active" ? t("webhookSource.saveMapping", undefined, "Save mapping") : t("webhookSource.activate", undefined, "Switch on")}
            </button>
            {source.status === "active" && (
              <button type="button" className="of-btn of-btn-sm" onClick={() => patch({ status: "paused" }, t("webhookSource.paused", undefined, "Paused."))}>
                {t("webhookSource.pause", undefined, "Pause")}
              </button>
            )}
            {source.status === "paused" && (
              <button type="button" className="of-btn of-btn-sm" onClick={() => patch({ status: "active" }, t("webhookSource.resumed", undefined, "Switched on again."))}>
                {t("webhookSource.resume", undefined, "Switch on again")}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Delivery log */}
      {canWrite && (deliveries.data?.data ?? []).length > 0 && (
        <details>
          <summary style={{ cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
            {t("webhookSource.log", undefined, "Recent webhooks")}
          </summary>
          <table className="of-table" style={{ fontSize: 12, marginTop: 6 }}>
            <tbody>
              {(deliveries.data?.data ?? []).map((d) => (
                <tr key={d.id}>
                  <td>{new Date(d.receivedAt).toLocaleString()}</td>
                  <td><code className="of-mono">{d.eventName ?? "—"}</code></td>
                  <td>
                    <span className={`of-badge ${d.outcome === "credited" ? "of-badge-ok" : d.outcome === "invalid_signature" || d.outcome === "not_valid" || d.outcome === "refused" ? "of-badge-err" : ""}`}>
                      {outcomeLabel(t, d.outcome)}
                    </span>
                    {d.detail ? <span className="of-muted"> · {d.detail}</span> : null}
                  </td>
                  <td>
                    {d.canReplay && source.status === "active" && (
                      <button type="button" className="of-btn of-btn-sm" disabled={isLocked(`webhook-source-replay-${d.id}`)} onClick={() => replay(d.id)}>
                        {t("webhookSource.replay", undefined, "Process again")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

function PreviewLine({ preview }: { preview: Preview }) {
  const { t } = useI18n();
  if (!preview.valid) {
    return (
      <div role="alert" style={{ fontSize: 12, color: "var(--err)" }}>
        {t("webhookSource.previewError", { field: preview.field, message: preview.message }, "Not ready: {{field}}: {{message}}")}
      </div>
    );
  }
  if (preview.ignored) {
    return (
      <div role="status" className="of-muted" style={{ fontSize: 12 }}>
        {t("webhookSource.previewIgnored", { event: preview.eventName }, "The sample is a “{{event}}” event, which is set to be ignored. Pick what it means above.")}
      </div>
    );
  }
  const amount = preview.amountMinor != null && preview.currency ? formatMoney(preview.amountMinor, preview.currency) : "—";
  const via = preview.clickId
    ? t("webhookSource.viaClick", undefined, "partner link")
    : preview.couponCode
      ? t("webhookSource.viaCode", { code: preview.couponCode }, "code {{code}}")
      : preview.referralHandle
        ? `@${preview.referralHandle}`
        : t("webhookSource.viaNone", undefined, "no referral in this sample (only referred buyers are credited)");
  return (
    <div role="status" style={{ fontSize: 12, padding: 8, borderRadius: 8, background: "var(--brand-tint)" }}>
      {t(
        "webhookSource.previewOk",
        { kind: preview.kind === "payment_succeeded" ? t("webhookSource.kindSale", undefined, "Sale") : preview.kind === "refund_or_dispute" ? t("webhookSource.kindRefund", undefined, "Refund") : preview.kind === "dispute_won" ? t("webhookSource.kindDisputeWon", undefined, "Dispute won") : preview.kind === "payment_failed" ? t("billingEvents.kFailed", undefined, "Payment failed") : t("webhookSource.kindCancel", undefined, "Cancellation"), amount, order: preview.orderId ?? "—", via },
        "Sample reads as: {{kind}} · {{amount}} · order {{order}} · {{via}}",
      )}
    </div>
  );
}

type T = ReturnType<typeof useI18n>["t"];
function fieldLabel(t: T, key: keyof Mapping): string {
  const labels: Record<string, string> = {
    eventType: t("webhookSource.fEventType", undefined, "Event name"),
    orderId: t("webhookSource.fOrderId", undefined, "Order / payment id"),
    amount: t("webhookSource.fAmount", undefined, "Amount paid"),
    currency: t("webhookSource.fCurrency", undefined, "Currency"),
    customerId: t("webhookSource.fCustomerId", undefined, "Customer id"),
    email: t("webhookSource.fEmail", undefined, "Customer email"),
    clickId: t("webhookSource.fClickId", undefined, "Referral click id (of_click_id)"),
    couponCode: t("webhookSource.fCoupon", undefined, "Discount code"),
    referralHandle: t("webhookSource.fHandle", undefined, "Partner handle"),
    refundAmount: t("webhookSource.fRefundAmount", undefined, "Amount refunded"),
    refundOrderId: t("webhookSource.fRefundOrderId", undefined, "Refund: id of the original order"),
  };
  return labels[key] ?? key;
}
function meaningLabel(t: T, m: Meaning): string {
  return {
    sale: t("webhookSource.mSale", undefined, "Payment (credit the partner)"),
    renewal: t("webhookSource.mRenewal", undefined, "Renewal only"),
    refund: t("webhookSource.mRefund", undefined, "Refund (take the commission back)"),
    chargeback: t("webhookSource.mChargeback", undefined, "Chargeback / dispute"),
    chargeback_won: t("webhookSource.mChargebackWon", undefined, "Dispute won (give the commission back)"),
    cancel: t("webhookSource.mCancel", undefined, "Subscription cancelled"),
    payment_failed: t("webhookSource.mPaymentFailed", undefined, "Renewal payment failed"),
    ignore: t("webhookSource.mIgnore", undefined, "Ignore"),
  }[m];
}
function outcomeLabel(t: T, o: string): string {
  return (
    {
      captured: t("webhookSource.oCaptured", undefined, "Received (sample)"),
      credited: t("webhookSource.oCredited", undefined, "Credited"),
      not_credited: t("webhookSource.oNotCredited", undefined, "No referral"),
      refused: t("billingEvents.oRefused", undefined, "Not recorded"),
      duplicate: t("webhookSource.oDuplicate", undefined, "Already recorded"),
      ignored: t("webhookSource.oIgnored", undefined, "Ignored"),
      applied: t("billingEvents.oApplied", undefined, "Processed"),
      no_match: t("billingEvents.oNoMatch", undefined, "No partner sale to change"),
      needs_review: t("webhookSource.oNeedsReview", undefined, "Check it yourself"),
      not_valid: t("webhookSource.oNotValid", undefined, "Couldn't read"),
      invalid_signature: t("webhookSource.oBadSig", undefined, "Signature failed"),
      invalid_json: t("webhookSource.oBadJson", undefined, "Not JSON"),
    } as Record<string, string>
  )[o] ?? o;
}
