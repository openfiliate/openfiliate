import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import {
  isScheduledPayoutDue,
  emailNetworkErrorCode,
  emailProviderErrorCode,
  formatEmailFromHeader,
  partnerSenderName,
  buildOpenFiliateOpenApiSpec,
  CORE_LOCALE_CONFIG,
  createId,
  DATA_PLANE_ENCRYPTED_COLUMNS,
  sweepEncryptedColumns,
  configureDataEncryption,
  decryptField,
  escapeHtml,
  evaluateConversionFraud,
  extractLocaleFromPath,
  generateBrandThemeTokens,
  getLocaleDirection,
  isSafePublicHttpUrl,
  localizePathname,
  normalizeCouponCode,
  normalizeLocale,
  brandAppFile,
  brandHeadHtml,
  OPENFILIATE_WEB_MANIFEST,
  type PortalAppBrand,
  readProgramBranding,
  parseCustomI18nOverridesJson,
  renderDocGuideMarkdown,
  renderHreflangHeadHtml,
  renderLlmsFullTxt,
  renderLlmsTxt,
  renderOpenFiliateMarkSvg,
  renderOpenFiliateWordmarkSvg,
  renderOssDocGuideMarkdown,
  renderOssLlmsFullTxt,
  renderOssLlmsTxt,
  renderPartnerApprovedEmail,
  resolveDocGuideSlug,
  resolveOssDocGuideSlug,
  resolveRequestLocale,
  resolveVerifiedSigningSecret,
  sanitizeCustomCssSafe,
  signPayloadToken,
  signWebhookHeader,
  type CustomI18nOverrides,
  type OpenFiliatePorts,
  type SupportedLocaleCode,
  type TenantContext,
  isProviderWebhookPath,
  isScannerPath,
  overSharedLimit,
  RefusedRequests,
  tooManyRequestsResponse,
  type SharedRequestLimiters,
} from "@openfiliate/core";
import {
  runRetainerPayments,
  processPlatformImportQueueEvent,
  resumePlatformImports,
  createOpenFiliateApp,
  executeMerchantByokBatch,
  isSafeOutboundWebhookUrl,
  markTrustedInternalRequest,
  OpenFiliateService,
  insertDefaultReferralLink,
  partnerDefaultSlug,
  SCHEDULED_PAYOUT_ACTOR_ID,
  recordWorkflowRunFinish,
  recordWorkflowRunStart,
  recordWorkflowRunStep,
  resolvePortalProgramRef,
  runIdempotentWorkflowStart,
  type OpenFiliateQueueEvent,
} from "@openfiliate/api-engine";
import { applyDataPlaneSchema, refreshFxRates, resumeLedgerIntents, type AffiliateRow, type ProgramRow } from "@openfiliate/db";
import {
  CouponCoordinatorDO,
  LiveStreamDO,
  ProgramLedgerDO,
} from "@openfiliate/durable-objects";
import { renderCreatorPortalHtml, renderMerchantConsoleHtml } from "@openfiliate/ui/ssr";

export { CouponCoordinatorDO, ProgramLedgerDO, LiveStreamDO };

const refusedRequests = new RefusedRequests();

export interface SelfHostEnv extends SharedRequestLimiters {
  DB: D1Database;
  ASSETS?: Fetcher;
  ASSETS_R2?: R2Bucket;
  CACHE_KV?: KVNamespace;
  EVENTS_QUEUE?: Queue<OpenFiliateQueueEvent>;
  COUPON_DO: DurableObjectNamespace<CouponCoordinatorDO>;
  LEDGER_DO: DurableObjectNamespace<ProgramLedgerDO>;
  LIVE_DO: DurableObjectNamespace<LiveStreamDO>;
  MATURATION_WF?: Workflow;
  PAYOUT_WF?: Workflow;
  PARTNER_WF?: Workflow;
  WEBHOOK_WF?: Workflow;
  BRAND_NAME?: string;
  SIGNING_SECRET?: string;
  /** Master key for stored secrets (32+ random bytes, base64). Recommended; without it a key is derived from SIGNING_SECRET. */
  DATA_ENCRYPTION_KEY?: string;
  /** The previous DATA_ENCRYPTION_KEY while rotating (values are re-encrypted by the hourly sweep). */
  DATA_ENCRYPTION_KEY_PREVIOUS?: string;
  /** "1" only under local `cf dev` (see cloudflare.config.ts). Never set in production. */
  OF_LOCAL_DEV?: string;
  OF_PUBLIC_ORIGIN?: string;
  /** Extra origins the console may connect to (space or comma separated https/wss origins). */
  OF_CSP_CONNECT_SRC?: string;
  /** "1"/"true" adds `preload` to Strict-Transport-Security. Off by default: preloading is hard to undo. */
  OF_HSTS_PRELOAD?: string;
  RESEND_API_KEY?: string;
  EMAIL_API_BASE?: string;
  EMAIL_FROM?: string;
  STRIPE_API_BASE?: string;
  WISE_API_BASE?: string;
  PAYPAL_API_BASE?: string;
}

/**
 * 1. CommissionMaturationWorkflow (Multi-Step OSS): scan -> fraud guard -> DO maturation -> VIP auto-tier -> audit!
 */
export class CommissionMaturationWorkflow extends WorkflowEntrypoint<SelfHostEnv, { programId?: string }> {
  override async run(event: WorkflowEvent<{ programId?: string }>, step: WorkflowStep) {
    await applyDataPlaneSchema(this.env.DB);
    const runId = createId("wfr");
    await recordWorkflowRunStart(this.env.DB, {
      runId,
      orgId: "org_default",
      programId: event.payload?.programId ?? null,
      workflowName: "CommissionMaturationWorkflow",
      cfInstanceId: event.instanceId,
      payload: event.payload ?? {},
    });

    try {
      const t0 = Date.now();
      const programs = await step.do("list-active-programs", async () => {
        if (event.payload?.programId) return [{ id: event.payload.programId }];
        // Paused and archived programs too: sales made before still become payable.
        const res = await this.env.DB.prepare("SELECT id FROM programs WHERE org_id = 'org_default' AND status != 'draft'").all<{ id: string }>();
        return res.results;
      });
      await recordWorkflowRunStep(this.env.DB, runId, {
        name: "list-active-programs",
        status: "completed",
        startedAt: t0,
        completedAt: Date.now(),
        summary: { programCount: programs.length },
      });

      const summary: Array<{ programId: string; maturedCount: number; totalMaturedMinor: number; tierUpgrades: number }> = [];
      for (const p of programs) {
        const t1 = Date.now();
        const res = await step.do(`mature-and-tier-${p.id}`, async () => {
          const ports = createSingleTenantPorts(this.env);
          const service = new OpenFiliateService(this.env, ports);
          const matured = await service.maturePendingCommissions(this.env.DB, "org_default", p.id, Date.now());
          const upgrades = await service.evaluateVipTierUpgrades(
            this.env.DB,
            { orgId: "org_default", cellId: "self_host", envMode: "live", planTier: "self_hosted", billingStatus: "active" },
            p.id,
          );
          return { ...matured, tierUpgrades: upgrades.length };
        });
        await recordWorkflowRunStep(this.env.DB, runId, {
          name: `mature-and-tier-${p.id}`,
          status: "completed",
          startedAt: t1,
          completedAt: Date.now(),
          summary: res,
        });
        summary.push({ programId: p.id, ...res });
      }
      const output = { runId, maturedAt: Date.now(), summary };
      await recordWorkflowRunFinish(this.env.DB, runId, "completed", output);
      return output;
    } catch (err) {
      await recordWorkflowRunFinish(this.env.DB, runId, "failed", undefined, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }
}

/**
 * 2. PayoutExportWorkflow (Multi-Step OSS): DO trial balance audit -> summarize payees -> export reconciliation statement to R2!
 */
export class PayoutExportWorkflow extends WorkflowEntrypoint<
  SelfHostEnv,
  { programId: string; batchId?: string; orgId?: string; envMode?: "live" | "test" }
> {
  override async run(
    event: WorkflowEvent<{ programId: string; batchId?: string; orgId?: string; envMode?: "live" | "test" }>,
    step: WorkflowStep,
  ) {
    await applyDataPlaneSchema(this.env.DB);
    const runId = createId("wfr");
    const orgId = event.payload.orgId ?? "org_default";
    const envMode = event.payload.envMode ?? "live";
    await recordWorkflowRunStart(this.env.DB, {
      runId,
      orgId,
      programId: event.payload.programId,
      workflowName: "PayoutExportWorkflow",
      cfInstanceId: event.instanceId,
      payload: event.payload,
    });

    try {
      const t0 = Date.now();
      const snapshot = await step.do("verify-program-ledger", async () => {
        const doName = envMode === "test" ? `${orgId}:${event.payload.programId}:test` : `${orgId}:${event.payload.programId}`;
        const stub = this.env.LEDGER_DO.getByName(doName);
        return stub.auditLedgerIntegrity();
      });
      await recordWorkflowRunStep(this.env.DB, runId, {
        name: "verify-program-ledger",
        status: "completed",
        startedAt: t0,
        completedAt: Date.now(),
        summary: { balanced: snapshot.balanced, txCount: snapshot.transactionCount },
      });

      const t1 = Date.now();
      const payees = await step.do("collect-payable-affiliates", async () => {
        const res = await this.env.DB.prepare(
          `SELECT b.affiliate_id, b.payable_minor, b.currency, a.email, a.display_name
           FROM affiliate_balances_projection b
           JOIN affiliates a ON a.id = b.affiliate_id
           WHERE b.org_id = ? AND b.program_id = ? AND b.env_mode = ? AND b.payable_minor > 0`,
        )
          .bind(orgId, event.payload.programId, envMode)
          .all<{ affiliate_id: string; payable_minor: number; currency: string; email: string; display_name: string }>();
        return res.results;
      });
      await recordWorkflowRunStep(this.env.DB, runId, {
        name: "collect-payable-affiliates",
        status: "completed",
        startedAt: t1,
        completedAt: Date.now(),
        summary: { payableAffiliates: payees.length },
      });

      const t2 = Date.now();
      const artifactKey = await step.do("persist-reconciliation-report", async () => {
        const key = `exports/reconciliation/${event.payload.programId}-${Date.now()}.json`;
        if (this.env.ASSETS_R2) {
          await this.env.ASSETS_R2.put(
            key,
            JSON.stringify({ programId: event.payload.programId, batchId: event.payload.batchId ?? null, snapshot, payees, generatedAt: Date.now() }, null, 2),
          );
        }
        return key;
      });
      await recordWorkflowRunStep(this.env.DB, runId, {
        name: "persist-reconciliation-report",
        status: "completed",
        startedAt: t2,
        completedAt: Date.now(),
        summary: { artifactKey },
      });

      const output = { runId, programId: event.payload.programId, balanced: snapshot.balanced, payableCount: payees.length, artifactKey };
      await recordWorkflowRunFinish(this.env.DB, runId, "completed", output);
      return output;
    } catch (err) {
      await recordWorkflowRunFinish(this.env.DB, runId, "failed", undefined, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }
}

/**
 * 3. PartnerLifecycleWorkflow (OSS): auto-coupon -> short-link -> welcome email -> outbound webhook!
 */
export class PartnerLifecycleWorkflow extends WorkflowEntrypoint<
  SelfHostEnv,
  { programId: string; affiliateId: string; portalOrigin?: string }
> {
  override async run(
    event: WorkflowEvent<{ programId: string; affiliateId: string; portalOrigin?: string }>,
    step: WorkflowStep,
  ) {
    await applyDataPlaneSchema(this.env.DB);
    const runId = createId("wfr");
    const { programId, affiliateId, portalOrigin } = event.payload;
    await recordWorkflowRunStart(this.env.DB, {
      runId,
      orgId: "org_default",
      programId,
      workflowName: "PartnerLifecycleWorkflow",
      cfInstanceId: event.instanceId,
      payload: { programId, affiliateId },
    });

    try {
      const t0 = Date.now();
      const loaded = await step.do("load-affiliate", async () => {
        const aff = await this.env.DB.prepare("SELECT * FROM affiliates WHERE id = ? AND program_id = ?")
          .bind(affiliateId, programId)
          .first<AffiliateRow>();
        const prog = await this.env.DB.prepare("SELECT * FROM programs WHERE id = ?").bind(programId).first<ProgramRow>();
        if (!aff || !prog) throw new Error("Affiliate or program not found");
        if (aff.status !== "active") {
          throw new Error(`PartnerLifecycleWorkflow requires active affiliate (current status: ${aff.status})`);
        }
        return { aff, prog };
      });
      await recordWorkflowRunStep(this.env.DB, runId, { name: "load-affiliate", status: "completed", startedAt: t0, completedAt: Date.now() });

      const t1 = Date.now();
      const couponCode = await step.do("auto-issue-coupon-and-link", async () => {
        const ports = createSingleTenantPorts(this.env);
        const service = new OpenFiliateService(this.env, ports);
        const existing = await this.env.DB.prepare("SELECT code FROM coupons WHERE affiliate_id = ? LIMIT 1")
          .bind(affiliateId)
          .first<{ code: string }>();
        let code = existing?.code ?? null;
        if (!code) {
          const created = await service.createAndSyncCoupon(
            this.env.DB,
            { orgId: "org_default", cellId: "self_host", envMode: loaded.aff.env_mode, planTier: "self_hosted", billingStatus: "active" },
            {
              programId,
              affiliateId,
              code: normalizeCouponCode(`${loaded.aff.referral_handle.slice(0, 10)}20`),
              generated: true,
              buyerDiscountLabel: "20% OFF",
            },
          );
          code = created.code;
        }
        if (!(await partnerDefaultSlug(this.env.DB, "org_default", affiliateId))) {
          await insertDefaultReferralLink(this.env.DB, {
            orgId: "org_default",
            programId,
            affiliateId,
            slugBase: loaded.aff.referral_handle,
            destinationUrl: loaded.prog.primary_landing_url,
            now: Date.now(),
          });
        }
        return code;
      });
      await recordWorkflowRunStep(this.env.DB, runId, {
        name: "auto-issue-coupon-and-link",
        status: "completed",
        startedAt: t1,
        completedAt: Date.now(),
        summary: { couponCode },
      });

      const t2 = Date.now();
      await step.do("send-welcome-email", async () => {
        const ports = createSingleTenantPorts(this.env);
        const service = new OpenFiliateService(this.env, ports);
        const portalUrl = await service.partnerPortalUrl("org_default", loaded.prog, { portalOrigin });
        const referralUrl = await service.partnerReferralUrl(this.env.DB, "org_default", loaded.prog, loaded.aff, portalUrl);
        const mail = renderPartnerApprovedEmail(
          {
            brandName: loaded.prog.name,
            portalUrl,
            locale: normalizeLocale(loaded.aff.preferred_locale),
          },
          { displayName: loaded.aff.display_name, referralUrl, couponCode, discountLabel: "20% OFF" },
        );
        await service.dispatchAndLogEmail(this.env.DB, {
          orgId: "org_default",
          programId: loaded.prog.id,
          template: "partner.welcome_approved",
          to: loaded.aff.email,
          fromName: partnerSenderName(loaded.prog.name),
          ...mail,
        });
      });
      await recordWorkflowRunStep(this.env.DB, runId, { name: "send-welcome-email", status: "completed", startedAt: t2, completedAt: Date.now() });

      const output = { runId, affiliateId, couponCode };
      await recordWorkflowRunFinish(this.env.DB, runId, "completed", output);
      return output;
    } catch (err) {
      await recordWorkflowRunFinish(this.env.DB, runId, "failed", undefined, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }
}

/**
 * 4. WebhookDeliveryWorkflow (OSS): signed HMAC delivery with durable exponential backoff retries!
 */
export class WebhookDeliveryWorkflow extends WorkflowEntrypoint<
  SelfHostEnv,
  { endpointId: string; eventType: string; payload: Record<string, unknown> }
> {
  override async run(
    event: WorkflowEvent<{ endpointId: string; eventType: string; payload: Record<string, unknown> }>,
    step: WorkflowStep,
  ) {
    await applyDataPlaneSchema(this.env.DB);
    const runId = createId("wfr");
    const { endpointId, eventType, payload } = event.payload;
    await recordWorkflowRunStart(this.env.DB, {
      runId,
      orgId: "org_default",
      workflowName: "WebhookDeliveryWorkflow",
      cfInstanceId: event.instanceId,
      payload: { endpointId, eventType },
    });
    try {
      const t0 = Date.now();
      const targetEp = await step.do("load-endpoint", async () => {
        const ep = await this.env.DB.prepare("SELECT id, org_id, url, signing_secret_enc FROM webhook_endpoints WHERE id = ?")
          .bind(endpointId)
          .first<{ id: string; org_id: string; url: string; signing_secret_enc: string }>();
        if (!ep) throw new Error("Webhook endpoint not found");
        const urlCheck = isSafeOutboundWebhookUrl(ep.url);
        if (!urlCheck.ok) throw new Error(urlCheck.reason);
        const eventId = createId("evt", Date.now());
        return { url: ep.url, orgId: ep.org_id || "org_default", signingSecretEnc: ep.signing_secret_enc, eventId };
      });
      await recordWorkflowRunStep(this.env.DB, runId, { name: "load-endpoint", status: "completed", startedAt: t0, completedAt: Date.now() });

      const t1 = Date.now();
      let finalBodyStr = JSON.stringify({ id: targetEp.eventId, type: eventType, orgId: targetEp.orgId, createdAt: t1, data: payload });
      let res: { ok: boolean; httpStatus: number; snippet: string; durationMs: number; bodyStr: string };
      try {
        res = await step.do(
          "deliver-with-retries",
          { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" } },
          async () => {
            const st = Date.now();
            const bodyStr = JSON.stringify({
              id: targetEp.eventId,
              type: eventType,
              orgId: targetEp.orgId,
              createdAt: st,
              data: payload,
            });
            // No dev fallback here: background jobs have no request host to prove they run locally.
            // (Local `cf dev` injects a development SIGNING_SECRET through cloudflare.config.ts.)
            const secretKey = resolveVerifiedSigningSecret(this.env.SIGNING_SECRET, { allowDevFallback: this.env.OF_LOCAL_DEV === "1" });
            configureDataEncryption(this.env);
            const plainSecret = await decryptField(targetEp.signingSecretEnc, secretKey, {
              orgId: targetEp.orgId,
              purpose: "webhook_endpoints.signing_secret_enc",
            });
            if (!plainSecret) {
              // Never sign with an empty key: receivers would accept forgeries if they ever did too.
              throw new Error(`Webhook endpoint signing secret could not be decrypted (event ${targetEp.eventId})`);
            }
            const sig = await signWebhookHeader(bodyStr, plainSecret, Math.floor(st / 1000));
            const r = await fetch(targetEp.url, {
              method: "POST",
              redirect: "manual",
              signal: AbortSignal.timeout(10_000),
              headers: {
                "Content-Type": "application/json",
                "OpenFiliate-Signature": sig,
                "X-OpenFiliate-Signature": sig,
                "X-OpenFiliate-Event": eventType,
                "X-OpenFiliate-Delivery": targetEp.eventId,
              },
              body: bodyStr,
            });
            let snippet = "";
            if (r.body) {
              const reader = r.body.getReader();
              const chunks: Uint8Array[] = [];
              let readBytes = 0;
              try {
                while (readBytes < 2048) {
                  const { done, value } = await reader.read();
                  if (done || !value) break;
                  const slice = value.subarray(0, Math.min(value.byteLength, 2048 - readBytes));
                  chunks.push(slice);
                  readBytes += slice.byteLength;
                  if (slice.byteLength < value.byteLength) break;
                }
              } catch {} finally {
                await reader.cancel().catch(() => {});
              }
              const merged = new Uint8Array(readBytes);
              let off = 0;
              for (const ch of chunks) {
                merged.set(ch, off);
                off += ch.byteLength;
              }
              snippet = new TextDecoder().decode(merged).slice(0, 300);
            }
            if (r.status === 429 || r.status >= 500) {
              throw new Error(`HTTP ${r.status}: ${snippet}`);
            }
            return { ok: r.ok, httpStatus: r.status, snippet, durationMs: Date.now() - st, bodyStr };
          },
        );
        finalBodyStr = res.bodyStr;
      } catch (retryErr) {
        res = {
          ok: false,
          httpStatus: 0,
          snippet: retryErr instanceof Error ? retryErr.message.slice(0, 300) : "Exhausted durable retries",
          durationMs: Date.now() - t1,
          bodyStr: finalBodyStr,
        };
      }
      await recordWorkflowRunStep(this.env.DB, runId, {
        name: "deliver-with-retries",
        status: "completed",
        startedAt: t1,
        completedAt: Date.now(),
        summary: { httpStatus: res.httpStatus, ok: res.ok },
      });

      const deliveryId = createId("whd");
      await this.env.DB.prepare(
        `INSERT INTO webhook_deliveries (id, org_id, endpoint_id, event_id, event_type, payload_json, attempt_number, http_status, response_snippet, duration_ms, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      )
        .bind(deliveryId, targetEp.orgId, endpointId, targetEp.eventId, eventType, finalBodyStr, res.httpStatus, res.snippet, res.durationMs, res.ok ? "delivered" : "failed_permanent", Date.now())
        .run();

      const output = { runId, deliveryId, ok: res.ok, httpStatus: res.httpStatus };
      await recordWorkflowRunFinish(this.env.DB, runId, "completed", output);
      return output;
    } catch (err) {
      await recordWorkflowRunFinish(this.env.DB, runId, "failed", undefined, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }
}

export function createSingleTenantPorts(env: SelfHostEnv): OpenFiliatePorts {
  return {
    tenant: {
      async resolveFromRequest(request: Request): Promise<TenantContext> {
        const envHdr = request.headers.get("X-OpenFiliate-Env")?.toLowerCase();
        const auth = request.headers.get("Authorization") ?? "";
        const envMode = envHdr === "test" || auth.includes("_test_") ? "test" : "live";
        return {
          orgId: "org_default",
          cellId: "self_host",
          envMode,
          planTier: "self_hosted",
          billingStatus: "active",
        };
      },
      getDataDb(): D1Database {
        return env.DB;
      },
    },
    domains: {
      async provisionHostname(input) {
        return {
          hostname: input.hostname,
          cfCustomHostnameId: null,
          status: "active",
          sslStatus: "active_worker_custom_domain",
          cnameTarget: "Configure as Worker Custom Domain in your own Cloudflare Zone",
        };
      },
      async checkStatus(_id, hostname) {
        return { hostname, cfCustomHostnameId: null, status: "active", sslStatus: "active", cnameTarget: "" };
      },
      async deleteHostname() {},
    },
    email: {
      async send(message) {
        const stripCrlf = (s: string) => s.replace(/[\r\n\u0000]+/g, " ").trim();
        const fromAddr = stripCrlf(message.fromAddress ?? env.EMAIL_FROM ?? "partners@openfiliate.local");
        // Quoted per RFC 5322, so a name like "Acme, Inc." stays one mailbox.
        const fromFormatted = formatEmailFromHeader(message.fromName, fromAddr);
        const safeTo = stripCrlf(message.to);
        const safeSubject = stripCrlf(message.subject);
        if (env.RESEND_API_KEY || env.EMAIL_API_BASE) {
          const base = (env.EMAIL_API_BASE ?? "https://api.resend.com").replace(/\/$/, "");
          if (!isSafePublicHttpUrl(base, { allowLocalhost: true }).ok) {
            return { delivered: false, messageId: createId("evt"), errorCode: "provider_base_unsafe" };
          }
          try {
            const res = await fetch(`${base}/emails`, {
              method: "POST",
              redirect: "manual",
              signal: AbortSignal.timeout(10_000),
              headers: {
                "Content-Type": "application/json",
                ...(env.RESEND_API_KEY ? { Authorization: `Bearer ${env.RESEND_API_KEY}` } : {}),
              },
              body: JSON.stringify({
                from: fromFormatted,
                to: [safeTo],
                subject: safeSubject,
                html: message.html,
                text: message.text,
                // One-click unsubscribe (List-Unsubscribe / List-Unsubscribe-Post) and other headers
                // the engine set, with line breaks removed.
                ...(message.headers
                  ? {
                      headers: Object.fromEntries(
                        Object.entries(message.headers).map(([k, v]) => [stripCrlf(k), stripCrlf(v)]),
                      ),
                    }
                  : {}),
              }),
            });
            const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
            return {
              delivered: res.ok,
              messageId: data.id ?? createId("evt"),
              ...(res.ok ? {} : { errorCode: emailProviderErrorCode("resend", res.status, data) }),
            };
          } catch (err) {
            return { delivered: false, messageId: createId("evt"), errorCode: emailNetworkErrorCode(err) };
          }
        }
        console.log(
          JSON.stringify({
            message: "self_host_transactional_email",
            template: message.template,
            from: fromFormatted,
            to: safeTo,
            subject: safeSubject,
          }),
        );
        return { delivered: true, messageId: createId("evt") };
      },
    },
    telemetry: {
      async recordClick(point) {
        const dayUtc = new Date().toISOString().slice(0, 10);
        await env.DB.prepare(
          `INSERT INTO click_daily_rollups (org_id, program_id, env_mode, day_utc, affiliate_id, clicks_total, unique_visitors, bot_filtered)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT(org_id, program_id, env_mode, day_utc, affiliate_id) DO UPDATE SET
             clicks_total = clicks_total + 1,
             unique_visitors = unique_visitors + excluded.unique_visitors,
             bot_filtered = bot_filtered + excluded.bot_filtered`,
        )
          .bind(
            point.orgId,
            point.programId,
            point.envMode,
            dayUtc,
            point.affiliateId,
            point.isUniqueVisitor ? 1 : 0,
            point.eventType === "bot_filtered" ? 1 : 0,
          )
          .run();
      },
    },
    payouts: {
      mode: "self_managed_api",
      async dispatchBatch({ orgId, programId, batchId, items, requireVerifiedTaxForm }) {
        const res = await executeMerchantByokBatch({
          requireVerifiedTaxForm,
          db: env.DB,
          signingSecret: resolveVerifiedSigningSecret(env.SIGNING_SECRET, { allowDevFallback: env.OF_LOCAL_DEV === "1" }),
          orgId,
          programId,
          batchId,
          items,
          stripeApiBase: env.STRIPE_API_BASE,
          wiseApiBase: env.WISE_API_BASE,
          paypalApiBase: env.PAYPAL_API_BASE,
        });
        if (env.ASSETS_R2 && res.exportCsv) {
          await env.ASSETS_R2.put(`exports/payouts/${batchId}.csv`, res.exportCsv);
        }
        return {
          exportCsv: res.exportCsv,
          results: res.results,
        };
      },
    },
    fraud: {
      async evaluate(input) {
        return evaluateConversionFraud(input);
      },
    },
    quota: {
      async check() {
        // Open-source self-host NEVER imposes artificial feature limits!
        return { allowed: true };
      },
    },
  };
}

function isOssLocalizableWebSurfacePath(p: string): boolean {
  if (p.startsWith("/portal/api/")) return false;
  return (
    p === "/" ||
    p === "/app" ||
    p.startsWith("/app/") ||
    p === "/docs" ||
    p.startsWith("/docs/") ||
    p === "/auth/login" ||
    p === "/auth/signup" ||
    p === "/portal" ||
    p.startsWith("/portal/") ||
    p === "/join"
  );
}

function isTruthyFlag(v: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test((v ?? "").trim());
}

/** Extra `connect-src` origins from configuration; anything that isn't a bare https/wss origin is ignored. */
function selfHostConnectSrcOrigins(env: Pick<SelfHostEnv, "OF_PUBLIC_ORIGIN" | "OF_CSP_CONNECT_SRC">): string[] {
  const out = new Set<string>();
  for (const raw of [env.OF_PUBLIC_ORIGIN ?? "", ...(env.OF_CSP_CONNECT_SRC ?? "").split(/[\s,]+/)]) {
    const v = raw.trim().replace(/\/+$/, "");
    if (!v) continue;
    try {
      const u = new URL(v);
      if ((u.protocol === "https:" || u.protocol === "wss:") && u.origin === v && !/[;'"\s]/.test(v)) out.add(u.origin);
    } catch {
      // ignore malformed entries
    }
  }
  return [...out];
}

async function serveSpaFromAssets(
  env: SelfHostEnv,
  request: Request,
  boot: {
    initialSurface: string;
    /** Partner portal of a program: its icon, color and name in the tab and on the home screen. */
    app?: { brand: PortalAppBrand; query: string } | null;
    brandName: string;
    primaryColorHex?: string;
    customCss?: string;
    defaultLocale?: string | null;
    i18nOverrides?: CustomI18nOverrides | null;
  },
  fallbackHtml: (activeLocale: SupportedLocaleCode) => string,
): Promise<Response> {
  const resolvedLocale = resolveRequestLocale(request, boot.defaultLocale);
  const activeLocale = resolvedLocale.locale;
  const dir = getLocaleDirection(activeLocale);
  const reqUrl = new URL(request.url);
  const seoHeadHtml = renderHreflangHeadHtml(reqUrl.origin, reqUrl.pathname, activeLocale);
  const reqHostLower = reqUrl.hostname.toLowerCase();
  const isLocalViteDev = (reqHostLower === "localhost" || reqHostLower === "127.0.0.1") && !request.headers.has("CF-Ray");
  const nonceBytes = crypto.getRandomValues(new Uint8Array(16));
  let nonceBin = "";
  for (const b of nonceBytes) nonceBin += String.fromCharCode(b);
  const cspNonce = btoa(nonceBin);
  const viteDevHashDirective = isLocalViteDev ? " 'sha256-Z2/iFzh9VMlVkEOar1f/oSHWwQk3ve1qk/C2WdsC4Xk='" : "";
  const devConnectSrc = isLocalViteDev ? " http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*" : "";
  // The console only talks to this origin, Cloudflare (bot check, analytics beacon) and origins the
  // operator lists (OF_PUBLIC_ORIGIN, OF_CSP_CONNECT_SRC = space/comma separated https/wss origins).
  const configuredConnectSrc = selfHostConnectSrcOrigins(env).map((o) => ` ${o}`).join("");
  const cspPolicy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${cspNonce}'${viteDevHashDirective} https://challenges.cloudflare.com https://static.cloudflareinsights.com`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' https: data: blob:",
    `connect-src 'self' https://challenges.cloudflare.com https://cloudflareinsights.com${configuredConnectSrc}${devConnectSrc}`,
    "frame-src 'self' https://challenges.cloudflare.com https://js.stripe.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https:",
    "frame-ancestors 'self'",
  ].join("; ");
  const baseHeaders: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Language": activeLocale,
    "Content-Security-Policy": cspPolicy,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "SAMEORIGIN",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    // `preload` asks browsers to hard-code HTTPS for the whole domain (hard to undo): opt-in only.
    ...(reqUrl.protocol === "https:"
      ? { "Strict-Transport-Security": `max-age=63072000; includeSubDomains${isTruthyFlag(env.OF_HSTS_PRELOAD) ? "; preload" : ""}` }
      : {}),
    ...(resolvedLocale.fromQueryParam
      ? {
          "Set-Cookie": `${CORE_LOCALE_CONFIG.cookieName}=${encodeURIComponent(activeLocale)}; Path=/; SameSite=Lax; Max-Age=31536000${reqUrl.protocol === "https:" ? "; Secure" : ""}`,
        }
      : {}),
  };
  if (env.ASSETS) {
    try {
      const assetReq = new Request(new URL("/index.html", request.url), { method: "GET" });
      const res = await env.ASSETS.fetch(assetReq);
      if (res.ok) {
        const raw = await res.text();
        const theme = generateBrandThemeTokens(boot.primaryColorHex ?? "#5b6f00");
        const bootJson = JSON.stringify({
          mode: "oss_self_host",
          initialSurface: boot.initialSurface,
          brandName: boot.brandName,
          primaryColorHex: theme.primaryHex,
          onPrimaryHex: theme.onPrimaryHex,
          hidePoweredBy: false,
          customCss: boot.customCss ?? "",
          orgId: "org_default",
          locale: activeLocale,
          dir,
          defaultLocale: normalizeLocale(boot.defaultLocale),
          i18nOverrides: boot.i18nOverrides ?? {},
        }).replace(/</g, "\\u003c");
        const safeTitle = escapeHtml(boot.brandName);
        const transformedRaw = isLocalViteDev
          ? raw.replace(/<script(\s+type=["']module["'])(?![^>]*\bsrc=)/gi, `<script nonce="${cspNonce}"$1`)
          : raw;
        const html = transformedRaw
          .replace('<html lang="en">', () => `<html lang="${activeLocale}" dir="${dir}">`)
          .replace(
            "<!--__OF_BOOT__-->",
            () =>
              `<script id="of-boot-json" type="application/json">${bootJson}</script><script nonce="${cspNonce}">window.__OF_BOOT__=${bootJson};</script>${seoHeadHtml}`,
          )
          .replace(
            /<title>[^<]*<\/title>/i,
            () => `<title>${safeTitle}</title>`,
          );
        return new Response(boot.app ? brandHeadHtml(html, boot.app.brand, boot.app.query) : html, {
          status: 200,
          headers: baseHeaders,
        });
      }
    } catch {
      // Fall through cleanly if ASSETS binding is unavailable in isolated unit tests
    }
  }
  const fbRaw = fallbackHtml(activeLocale)
    .replace(/<html(\s+lang="[^"]*")?(\s+dir="[^"]*")?>/i, `<html lang="${activeLocale}" dir="${dir}">`)
    .replace(/<script(?![^>]*\bnonce=)(?![^>]*type="application\/json")/gi, `<script nonce="${cspNonce}"`);
  const fb = seoHeadHtml ? fbRaw.replace("</head>", `${seoHeadHtml}</head>`) : fbRaw;
  return new Response(boot.app ? brandHeadHtml(fb, boot.app.brand, boot.app.query) : fb, {
    status: 200,
    headers: baseHeaders,
  });
}

/** Exported for tests that enumerate every registered route (tests/r41-access-matrix.test.ts). */
export function buildApp(env: SelfHostEnv) {
  const app = createOpenFiliateApp({
    getBindings: () => env,
    getPorts: () => createSingleTenantPorts(env),
    autoInitSchema: true,
  });

  const brand = env.BRAND_NAME ?? "OpenFiliate Self-Hosted";

  const DEFAULT_COLOR = "#5b6f00";
  const programApp = (row: { id: string; name: string; branding_json: string }): { brand: PortalAppBrand; query: string } => {
    const branding = readProgramBranding(row.branding_json);
    return {
      brand: { name: row.name, primaryColorHex: branding.primaryColor ?? DEFAULT_COLOR, logoUrl: branding.logoUrl },
      query: `?program=${encodeURIComponent(row.id)}`,
    };
  };
  /** `?program=` on the manifest or an icon: that program's, as its portal page links them. */
  const programAppFile = async (rawUrl: string): Promise<Response | null> => {
    const url = new URL(rawUrl);
    const id = url.searchParams.get("program");
    if (!id) return null;
    await applyDataPlaneSchema(env.DB);
    const row = await env.DB.prepare("SELECT id, name, branding_json FROM programs WHERE id = ? LIMIT 1").bind(id).first<{ id: string; name: string; branding_json: string }>();
    if (!row) return null;
    const app = programApp(row);
    return brandAppFile(url.pathname, app.brand, app.query);
  };

  const serveOssPortalSurface = async (rawReq: Request) => {
    await applyDataPlaneSchema(env.DB);
    const url = new URL(rawReq.url);
    const progParam = url.searchParams.get("programId") || url.searchParams.get("program") || "";
    // `?program=` carries the program ID; an old link's slug resolves only inside the default workspace.
    const progRef = progParam ? await resolvePortalProgramRef(env.DB, progParam, { orgId: "org_default", hasScopedOrg: false }).catch(() => null) : null;
    const pRow = progParam
      ? progRef
        ? await env.DB.prepare("SELECT id, name, branding_json FROM programs WHERE id = ? LIMIT 1")
            .bind(progRef.id)
            .first<{ id: string; name: string; branding_json: string }>()
            .catch(() => null)
        : null
      : await env.DB.prepare("SELECT id, name, branding_json FROM programs WHERE org_id = 'org_default' AND status = 'active' ORDER BY updated_at DESC LIMIT 1")
          .first<{ id: string; name: string; branding_json: string }>()
          .catch(() => null);
    const gRow = pRow?.id
      ? await env.DB.prepare("SELECT custom_css, default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ?")
          .bind(pRow.id)
          .first<{ custom_css?: string | null; default_locale?: string | null; i18n_overrides_json?: string | null }>()
          .catch(() => null)
      : null;
    const app = pRow ? programApp(pRow) : null;
    return serveSpaFromAssets(
      env,
      rawReq,
      {
        initialSurface: "portal",
        brandName: pRow?.name ? partnerSenderName(pRow.name) : partnerSenderName(brand),
        app,
        primaryColorHex: app?.brand.primaryColorHex ?? DEFAULT_COLOR,
        customCss: sanitizeCustomCssSafe(gRow?.custom_css ?? ""),
        defaultLocale: gRow?.default_locale ?? null,
        i18nOverrides: parseCustomI18nOverridesJson(gRow?.i18n_overrides_json),
      },
      (loc) => renderCreatorPortalHtml({ mode: "oss_self_host", apiBaseUrl: "", brandName: partnerSenderName(brand), locale: loc }),
    );
  };

  // Machine-readable OpenAPI 3.1 & LLM Markdown endpoints on Self-Host (`/openapi.json`, `/docs/llms.txt`, `/docs/llms-full.txt`, `/docs/*.md`)
  const serveOssOpenApi = (c: { req: { url: string } }) => {
    const reqOrigin = new URL(c.req.url).origin;
    return new Response(
      JSON.stringify(
        buildOpenFiliateOpenApiSpec({
          mode: "oss_self_host",
          apiOrigin: reqOrigin,
          trackingOrigin: reqOrigin,
          docsOrigin: `${reqOrigin}/docs`,
        })),
      {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" },
      },
    );
  };
  app.get("/favicon.svg", async (c) =>
    (await programAppFile(c.req.url)) ??
    new Response(renderOpenFiliateMarkSvg({ variant: "adaptive-favicon" }), {
      status: 200,
      headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" },
    }),
  );
  app.get("/mark.svg", () =>
    new Response(renderOpenFiliateMarkSvg({ variant: "badge", title: "OpenFiliate" }), {
      status: 200,
      headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" },
    }),
  );
  app.get("/logo.svg", () =>
    new Response(renderOpenFiliateWordmarkSvg({ theme: "light" }), {
      status: 200,
      headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" },
    }),
  );
  app.get("/logo-dark.svg", () =>
    new Response(renderOpenFiliateWordmarkSvg({ theme: "dark" }), {
      status: 200,
      headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" },
    }),
  );
  app.get("/site.webmanifest", async (c) =>
    (await programAppFile(c.req.url)) ??
    new Response(JSON.stringify(OPENFILIATE_WEB_MANIFEST, null, 2), {
      status: 200,
      headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" },
    }),
  );
  app.get("/openapi.json", serveOssOpenApi);
  app.get("/docs/openapi.json", serveOssOpenApi);
  app.get("/docs/llms.txt", (c) => {
    const reqOrigin = new URL(c.req.url).origin;
    return new Response(
      renderLlmsTxt({
        docsOrigin: `${reqOrigin}/docs`,
        apiOrigin: reqOrigin,
        trackingOrigin: reqOrigin,
        shortOrigin: `${reqOrigin}/r`,
      }),
      { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Access-Control-Allow-Origin": "*" } },
    );
  });
  app.get("/docs/llms-full.txt", (c) => {
    const reqOrigin = new URL(c.req.url).origin;
    return new Response(
      renderLlmsFullTxt({
        docsOrigin: `${reqOrigin}/docs`,
        apiOrigin: reqOrigin,
        trackingOrigin: reqOrigin,
        shortOrigin: `${reqOrigin}/r`,
      }),
      { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Access-Control-Allow-Origin": "*" } },
    );
  });
  app.get("/docs/oss/llms.txt", (c) => {
    const reqOrigin = new URL(c.req.url).origin;
    return new Response(
      renderOssLlmsTxt({
        docsOrigin: `${reqOrigin}/docs`,
        apiOrigin: reqOrigin,
        trackingOrigin: reqOrigin,
        shortOrigin: `${reqOrigin}/r`,
      }),
      { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Access-Control-Allow-Origin": "*" } },
    );
  });
  app.get("/docs/oss/llms-full.txt", (c) => {
    const reqOrigin = new URL(c.req.url).origin;
    return new Response(
      renderOssLlmsFullTxt({
        docsOrigin: `${reqOrigin}/docs`,
        apiOrigin: reqOrigin,
        trackingOrigin: reqOrigin,
        shortOrigin: `${reqOrigin}/r`,
      }),
      { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Access-Control-Allow-Origin": "*" } },
    );
  });
  app.get("/docs/oss/:mdFile", async (c, next) => {
    const param = c.req.param("mdFile");
    if (!param.endsWith(".md")) return next();
    const rawSlug = param.slice(0, -3);
    const resolved = rawSlug.toLowerCase() === "index" ? "oss-quickstart" : resolveOssDocGuideSlug(rawSlug);
    if (!resolved) return next();
    const reqOrigin = new URL(c.req.url).origin;
    return new Response(
      renderOssDocGuideMarkdown(resolved, {
        docsOrigin: `${reqOrigin}/docs`,
        apiOrigin: reqOrigin,
        trackingOrigin: reqOrigin,
        shortOrigin: `${reqOrigin}/r`,
      }),
      { status: 200, headers: { "Content-Type": "text/markdown; charset=utf-8", "Access-Control-Allow-Origin": "*" } },
    );
  });
  app.get("/docs/:mdFile", async (c, next) => {
    const param = c.req.param("mdFile");
    if (!param.endsWith(".md")) return next();
    const rawSlug = param.slice(0, -3);
    const resolvedOss = resolveOssDocGuideSlug(rawSlug);
    const resolvedCloud = resolveDocGuideSlug(rawSlug);
    const reqOrigin = new URL(c.req.url).origin;
    const interp = {
      docsOrigin: `${reqOrigin}/docs`,
      apiOrigin: reqOrigin,
      trackingOrigin: reqOrigin,
      shortOrigin: `${reqOrigin}/r`,
    };
    if (resolvedCloud || rawSlug.toLowerCase() === "index") {
      return new Response(renderDocGuideMarkdown(resolvedCloud ?? "quickstart", interp), {
        status: 200,
        headers: { "Content-Type": "text/markdown; charset=utf-8", "Access-Control-Allow-Origin": "*" },
      });
    }
    if (resolvedOss) {
      return new Response(renderOssDocGuideMarkdown(resolvedOss, interp), {
        status: 200,
        headers: { "Content-Type": "text/markdown; charset=utf-8", "Access-Control-Allow-Origin": "*" },
      });
    }
    return next();
  });

  // `as-needed` Locale Path Prefix Middleware (`/en/...` -> 301 `/...`; `/{locale}/...` -> localized SPA surface)
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    const pathLoc = extractLocaleFromPath(c.req.path);
    if (!pathLoc.locale || !isOssLocalizableWebSurfacePath(pathLoc.strippedPath)) {
      return next();
    }
    const reqUrl = new URL(c.req.url);
    if (pathLoc.needsCanonicalRedirect) {
      const canonicalDest = `${localizePathname(pathLoc.strippedPath, pathLoc.locale)}${reqUrl.search}`;
      return new Response(null, {
        status: 301,
        headers: {
          Location: canonicalDest,
          ...(pathLoc.isDefaultLocalePrefix
            ? {
                "Set-Cookie": `${CORE_LOCALE_CONFIG.cookieName}=en; Path=/; SameSite=Lax; Max-Age=31536000${reqUrl.protocol === "https:" ? "; Secure" : ""}`,
              }
            : {}),
        },
      });
    }
    const stripped = pathLoc.strippedPath;
    if (stripped === "/docs/llms.txt") {
      return new Response(
        renderLlmsTxt(
          { docsOrigin: `${reqUrl.origin}/docs`, apiOrigin: reqUrl.origin, trackingOrigin: reqUrl.origin, shortOrigin: `${reqUrl.origin}/r` },
          pathLoc.locale,
        ),
        { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Language": pathLoc.locale, "Access-Control-Allow-Origin": "*" } },
      );
    }
    if (stripped === "/docs/llms-full.txt") {
      return new Response(
        renderLlmsFullTxt(
          { docsOrigin: `${reqUrl.origin}/docs`, apiOrigin: reqUrl.origin, trackingOrigin: reqUrl.origin, shortOrigin: `${reqUrl.origin}/r` },
          pathLoc.locale,
        ),
        { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Language": pathLoc.locale, "Access-Control-Allow-Origin": "*" } },
      );
    }
    if (stripped.startsWith("/docs/") && stripped.endsWith(".md")) {
      const mdSlug = stripped.slice(6, -3);
      const resolvedMd = mdSlug.toLowerCase() === "index" ? "quickstart" : resolveDocGuideSlug(mdSlug);
      if (resolvedMd) {
        return new Response(
          renderDocGuideMarkdown(
            resolvedMd,
            { docsOrigin: `${reqUrl.origin}/docs`, apiOrigin: reqUrl.origin, trackingOrigin: reqUrl.origin, shortOrigin: `${reqUrl.origin}/r` },
            pathLoc.locale,
          ),
          { status: 200, headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Language": pathLoc.locale, "Access-Control-Allow-Origin": "*" } },
        );
      }
    }
    if (stripped === "/portal" || stripped.startsWith("/portal/") || stripped === "/join") {
      return serveOssPortalSurface(c.req.raw);
    }
    return serveSpaFromAssets(
      env,
      c.req.raw,
      {
        initialSurface: stripped.startsWith("/docs") ? "docs" : stripped.startsWith("/auth") ? "auth" : "console",
        brandName: brand,
      },
      (loc) => renderMerchantConsoleHtml({ mode: "oss_self_host", apiBaseUrl: "", brandName: brand, locale: loc }),
    );
  });

  for (const path of ["/", "/app", "/app/*", "/docs", "/docs/*", "/auth/login", "/auth/signup"]) {
    app.get(path, (c) =>
      serveSpaFromAssets(
        env,
        c.req.raw,
        {
          initialSurface: path.startsWith("/docs") ? "docs" : path.startsWith("/auth") ? "auth" : "console",
          brandName: brand,
        },
        (loc) => renderMerchantConsoleHtml({ mode: "oss_self_host", apiBaseUrl: "", brandName: brand, locale: loc }),
      ),
    );
  }

  for (const path of ["/portal", "/portal/join", "/portal/:tab", "/join"]) {
    app.get(path, async (c, next) => {
      if (c.req.path.startsWith("/portal/api/")) return next();
      return serveOssPortalSurface(c.req.raw);
    });
  }

  // Trigger real Cloudflare Workflow (`CommissionMaturationWorkflow`) & check instance status!
  app.post("/v1/workflows/mature", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { programId?: string };
    if (body.programId) {
      const progCheck = await env.DB.prepare("SELECT id FROM programs WHERE id = ? AND org_id = 'org_default'").bind(body.programId).first<{ id: string }>();
      if (!progCheck) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    }
    if (env.MATURATION_WF) {
      const instance = await env.MATURATION_WF.create({ params: { programId: body.programId } });
      return c.json({ workflow: "CommissionMaturationWorkflow", instanceId: instance.id, status: await instance.status() }, 202);
    }
    return c.json({ error: { code: "workflow_unbound", message: "MATURATION_WF not bound" } }, 503);
  });

  app.get("/v1/workflows/mature/:instanceId", async (c) => {
    if (!env.MATURATION_WF) return c.json({ error: { code: "workflow_unbound", message: "This Workflow binding is not configured on this instance" } }, 503);
    const instanceId = c.req.param("instanceId");
    const runRow = await env.DB.prepare("SELECT org_id FROM workflow_runs WHERE cf_instance_id = ? LIMIT 1")
      .bind(instanceId)
      .first<{ org_id: string }>()
      .catch(() => null);
    if (runRow && runRow.org_id !== "org_default") {
      return c.json({ error: { code: "not_found", message: "Workflow instance not found" } }, 404);
    }
    const instance = await env.MATURATION_WF.get(instanceId);
    return c.json({ instanceId: instance.id, status: await instance.status() });
  });

  app.post("/v1/workflows/payout-export", async (c) => {
    const body = (await c.req.json()) as { programId: string; batchId?: string };
    if (!body.programId) return c.json({ error: { code: "missing_program_id" } }, 400);
    const progCheck = await env.DB.prepare("SELECT id FROM programs WHERE id = ? AND org_id = 'org_default'").bind(body.programId).first<{ id: string }>();
    if (!progCheck) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    if (!env.PAYOUT_WF) return c.json({ error: { code: "workflow_unbound", message: "This Workflow binding is not configured on this instance" } }, 503);
    const payoutWf = env.PAYOUT_WF;
    // A retried request with the same Idempotency-Key returns the first run instead of starting another.
    const result = await runIdempotentWorkflowStart(env.DB, {
      orgId: "org_default",
      route: "/v1/workflows/payout-export",
      idempotencyKey: c.req.header("Idempotency-Key"),
      body: { programId: body.programId, batchId: body.batchId ?? null },
      start: async () => {
        // With a key the instance id is fixed, so a retry after a failed status read or timeout picks up
        // the first run instead of starting another.
        const instanceId = await idempotentWorkflowInstanceId("payout-export", "org_default", "/v1/workflows/payout-export", c.req.header("Idempotency-Key"));
        const params = { programId: body.programId, batchId: body.batchId };
        let instance: Awaited<ReturnType<typeof payoutWf.create>>;
        try {
          instance = instanceId ? await payoutWf.create({ id: instanceId, params }) : await payoutWf.create({ params });
        } catch (err) {
          if (!instanceId) throw err;
          instance = await payoutWf.get(instanceId).catch(() => {
            throw err;
          });
        }
        const status = await instance.status().catch(() => ({ status: "unknown" }));
        return { status: 202, body: { workflow: "PayoutExportWorkflow", instanceId: instance.id, status } };
      },
    });
    if (result.replayed) c.header("Idempotent-Replayed", "true");
    return c.json(result.body, result.status as 202);
  });

  app.get("/v1/workflows/payout-export/:instanceId", async (c) => {
    if (!env.PAYOUT_WF) return c.json({ error: { code: "workflow_unbound", message: "This Workflow binding is not configured on this instance" } }, 503);
    const instanceId = c.req.param("instanceId");
    const runRow = await env.DB.prepare("SELECT org_id FROM workflow_runs WHERE cf_instance_id = ? LIMIT 1")
      .bind(instanceId)
      .first<{ org_id: string }>()
      .catch(() => null);
    if (runRow && runRow.org_id !== "org_default") {
      return c.json({ error: { code: "not_found", message: "Workflow instance not found" } }, 404);
    }
    const instance = await env.PAYOUT_WF.get(instanceId);
    return c.json({ instanceId: instance.id, status: await instance.status() });
  });

  app.post("/v1/workflows/partner-lifecycle", async (c) => {
    const body = (await c.req.json()) as { programId: string; affiliateId: string };
    if (!body.programId || !body.affiliateId) return c.json({ error: { code: "missing_params" } }, 400);
    const affCheck = await env.DB.prepare("SELECT id, status FROM affiliates WHERE id = ? AND org_id = 'org_default' AND program_id = ?")
      .bind(body.affiliateId, body.programId)
      .first<{ id: string; status: string }>();
    if (!affCheck) return c.json({ error: { code: "affiliate_not_found", message: "Partner not found in program" } }, 404);
    if (affCheck.status !== "active") {
      return c.json({ error: { code: "affiliate_inactive", message: "Partner must be active before triggering onboarding workflow" } }, 400);
    }
    if (!env.PARTNER_WF) return c.json({ error: { code: "workflow_unbound", message: "This Workflow binding is not configured on this instance" } }, 503);
    const instance = await env.PARTNER_WF.create({
      params: { programId: body.programId, affiliateId: body.affiliateId, portalOrigin: new URL(c.req.url).origin },
    });
    return c.json({ workflow: "PartnerLifecycleWorkflow", instanceId: instance.id, status: await instance.status() }, 202);
  });

  app.post("/v1/workflows/webhook-delivery", async (c) => {
    const body = (await c.req.json()) as { endpointId: string; eventType: string; payload?: Record<string, unknown> };
    if (!body.endpointId) return c.json({ error: { code: "missing_endpoint_id" } }, 400);
    const epCheck = await env.DB.prepare("SELECT id FROM webhook_endpoints WHERE id = ? AND org_id = 'org_default'")
      .bind(body.endpointId)
      .first<{ id: string }>();
    if (!epCheck) return c.json({ error: { code: "endpoint_not_found", message: "Webhook endpoint not found" } }, 404);
    if (!env.WEBHOOK_WF) return c.json({ error: { code: "workflow_unbound", message: "This Workflow binding is not configured on this instance" } }, 503);
    const instance = await env.WEBHOOK_WF.create({
      params: { endpointId: body.endpointId, eventType: body.eventType ?? "webhook.test", payload: body.payload ?? {} },
    });
    return c.json({ workflow: "WebhookDeliveryWorkflow", instanceId: instance.id, status: await instance.status() }, 202);
  });

  return app;
}

const ALLOWED_INGRESS_OF_HEADERS = new Set([
  "x-openfiliate-env",
  "x-openfiliate-key",
  "x-openfiliate-publishable-key",
  "x-openfiliate-locale",
  "x-openfiliate-invite",
  "x-openfiliate-customer-signature",
  "x-openfiliate-timestamp",
  "x-openfiliate-delivery",
]);


/** Fixed workflow instance id for an Idempotency-Key, so a retried start finds the first run instead of creating another. */
async function idempotentWorkflowInstanceId(prefix: string, orgId: string, route: string, key: string | undefined): Promise<string | undefined> {
  const k = typeof key === "string" ? key.trim() : "";
  if (!k) return undefined;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${orgId}\n${route}\n${k}`));
  return `${prefix}-${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40)}`;
}

export default {
  async fetch(request: Request, env: SelfHostEnv, ctx: ExecutionContext): Promise<Response> {
    const reqUrl = new URL(request.url);
    // Before the database: paths only a scanner asks for, and the limits per address. Signed provider webhooks are
    // left out of the limits, since a provider sends many from the same few addresses.
    const pausedSec = refusedRequests.pausedFor(request, reqUrl.pathname);
    if (pausedSec > 0) return tooManyRequestsResponse({ scope: "refused_requests", retryAfterSeconds: pausedSec });
    const over = isProviderWebhookPath(reqUrl.pathname) ? null : await overSharedLimit(env, request);
    if (over) return tooManyRequestsResponse({ scope: `network_${over.kind}`, retryAfterSeconds: 60 });
    if (isScannerPath(reqUrl.pathname)) {
      ctx.waitUntil(refusedRequests.note(env, request, "scan"));
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404, headers: { "X-Content-Type-Options": "nosniff" } });
    }
    if (
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      request.method !== "OPTIONS" &&
      (reqUrl.pathname === "/api/auth/organization" || reqUrl.pathname.startsWith("/api/auth/organization/"))
    ) {
      return Response.json(
        {
          error: {
            code: "organization_mutation_disabled",
            message: "Multi-organization mutations are disabled on single-workspace instances.",
          },
        },
        { status: 403 },
      );
    }

    // Strip all untrusted internal/privileged `X-OpenFiliate-*` headers on external HTTP ingress
    let cleanReq = request;
    const headersToStrip: string[] = [];
    request.headers.forEach((_val, key) => {
      const lower = key.toLowerCase();
      if (lower.startsWith("x-openfiliate-") && !ALLOWED_INGRESS_OF_HEADERS.has(lower)) {
        headersToStrip.push(key);
      }
    });
    if (headersToStrip.length > 0) {
      const hdrs = new Headers(request.headers);
      for (const k of headersToStrip) hdrs.delete(k);
      cleanReq = new Request(request, { headers: hdrs });
    }
    const app = buildApp(env);
    const res = await app.fetch(cleanReq, env, ctx);
    if (res.status === 401 && reqUrl.pathname.startsWith("/v1/")) ctx.waitUntil(refusedRequests.note(env, request, "key"));
    return res;
  },

  async queue(batch: MessageBatch<OpenFiliateQueueEvent>, env: SelfHostEnv): Promise<void> {
    await applyDataPlaneSchema(env.DB);
    const ports = createSingleTenantPorts(env);
    const service = new OpenFiliateService(env, ports);
    for (const msg of batch.messages) {
      try {
        const evt = msg.body;
        // Imports from another platform's API run one resumable step per message.
        if (
          await processPlatformImportQueueEvent(
            {
              db: env.DB,
              service,
              signingSecret: resolveVerifiedSigningSecret(env.SIGNING_SECRET, { allowDevFallback: env.OF_LOCAL_DEV === "1" }),
              queue: env.EVENTS_QUEUE,
            },
            evt,
          )
        ) {
          msg.ack();
          continue;
        }
        await service.writeAuditLog(
          env.DB,
          evt.orgId,
          "system_workflow",
          "events_queue_consumer",
          `queue.processed.${evt.eventType}`,
          "event",
          evt.eventId,
          { programId: evt.programId, envMode: evt.envMode },
        );
        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },

  async scheduled(_controller: ScheduledController, env: SelfHostEnv, ctx: ExecutionContext): Promise<void> {
    const work = (async () => {
      await applyDataPlaneSchema(env.DB);
      const now = Date.now();
      const utcDate = new Date(now);
      const ports = createSingleTenantPorts(env);
      const service = new OpenFiliateService(env, ports);
      // Paused and archived programs too: they earn nothing new, but what their partners already earned still
      // matures and is paid on the schedule they were told.
      const programs = await env.DB.prepare(
        "SELECT id FROM programs WHERE org_id = 'org_default' AND status != 'draft'",
      ).all<{ id: string }>();
      const app = buildApp(env);
      await service.pruneApiRequestLogs(env.DB, now).catch((err) => console.error("[scheduled] request log clean-up failed:", err instanceof Error ? err.message : err));
      await refreshFxRates(env.DB, { now }).catch((err) => console.error("[scheduled] exchange rates failed:", err instanceof Error ? err.message : err));
      // Pending-application digest to the merchant (once a day) and optional auto-expiry.
      await service
        .runApplicationReviewSweep(env.DB, {
          now,
          reviewOrigin: /^https:\/\/[^/\s]+$/i.test(env.OF_PUBLIC_ORIGIN?.trim().replace(/\/+$/, "") ?? "")
            ? env.OF_PUBLIC_ORIGIN!.trim().replace(/\/+$/, "")
            : undefined,
        })
        .catch((err) => console.error("[scheduled] application sweep failed:", err instanceof Error ? err.message : err));
      await service
        .runPartnerOnboardingSweep(env.DB, {
          now,
          portalOrigin: /^https:\/\/[^/\s]+$/i.test(env.OF_PUBLIC_ORIGIN?.trim().replace(/\/+$/, "") ?? "")
            ? env.OF_PUBLIC_ORIGIN!.trim().replace(/\/+$/, "")
            : undefined,
        })
        .catch((err) => console.error("[scheduled] onboarding emails failed:", err instanceof Error ? err.message : err));
      // Trademark-bidding monitoring (only with SERPAPI_API_KEY; at most once a day per program).
      await service
        .runTrademarkSweep(env.DB, { now })
        .catch((err) => console.error("[scheduled] trademark monitoring failed:", err instanceof Error ? err.message : err));
      // Retainer instalments that are due (idempotent; safe if runs overlap).
      await runRetainerPayments(env.DB, service, now).catch((err) =>
        console.error("[scheduled] retainer payments failed:", err instanceof Error ? err.message : err),
      );
      // Imports from another platform: resume stalled jobs, stop overdue ones, never keep a finished job's key.
      try {
        await resumePlatformImports({
          db: env.DB,
          service,
          signingSecret: resolveVerifiedSigningSecret(env.SIGNING_SECRET, { allowDevFallback: env.OF_LOCAL_DEV === "1" }),
          queue: env.EVENTS_QUEUE,
        });
      } catch (err) {
        console.error("[scheduled] platform imports failed:", err instanceof Error ? err.message : err);
      }
      await service
        .runDataRetentionSweep(env.DB, { now })
        .catch((err) => console.error("[scheduled] retention sweep failed:", err instanceof Error ? err.message : err));
      // Stored secrets still on the old format (v1, a previous DATA_ENCRYPTION_KEY, or unencrypted
      // legacy values) are re-encrypted to v2 a bounded batch at a time.
      try {
        const dataKeyHandle = resolveVerifiedSigningSecret(env.SIGNING_SECRET, {
          allowDevFallback: env.OF_LOCAL_DEV === "1",
        });
        await sweepEncryptedColumns(env.DB, dataKeyHandle, DATA_PLANE_ENCRYPTED_COLUMNS, { label: "data_plane" });
      } catch (err) {
        console.error("[scheduled] re-encryption sweep failed:", err instanceof Error ? err.message : err);
      }

      // Ledger entries an interrupted request left behind, before anything below reads or pays balances.
      await resumeLedgerIntents(env.DB, (orgId, programId, envMode) => service.getLedgerDO(orgId, programId, envMode), now)
        .then((r) => {
          if (r.stale > 0) console.error(JSON.stringify({ message: "ops_alert", kind: "ledger_intents_stuck", ...r }));
        })
        .catch((err) => console.error("[scheduled] ledger repair failed:", err instanceof Error ? err.message : err));

      await service.approveOrdersWithoutCommission(env.DB, now).catch((err) =>
        console.error("[scheduled] approving orders without a commission failed:", err instanceof Error ? err.message : err),
      );

      for (const p of programs.results ?? []) {
        // One program's failure (a bad commission row, a provider outage) must never stop the
        // maturation, reconciliation or scheduled payout of every program after it.
        try {
        await service.maturePendingCommissions(env.DB, "org_default", p.id, now).catch((err) =>
          console.error(`[scheduled] commission maturation failed for program ${p.id}:`, err instanceof Error ? err.message : err),
        );
        // Payouts whose provider webhook never arrived: ask the provider directly.
        await service.reconcileStaleSentPayouts(env.DB, "org_default", p.id, now).catch((err) =>
          console.error(`[scheduled] payout reconciliation failed for program ${p.id}:`, err instanceof Error ? err.message : err),
        );
        // Same effective schedule the console and portal show (shared resolver; "manual" when unsaved).
        const payoutSettings = await service.resolvePayoutSettings(env.DB, "org_default", p.id);
        const shouldRunScheduledBatch = isScheduledPayoutDue(payoutSettings.scheduleFrequency, now, payoutSettings.scheduleDayOfMonth);
        if (shouldRunScheduledBatch) {
          const dayStart = Date.UTC(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate());
          // Only a batch this scheduler created counts as "already ran": a merchant's manual run or a
          // partner's instant withdrawal earlier the same day must not skip the scheduled run.
          const alreadyRanToday = await env.DB.prepare(
            "SELECT id FROM payout_batches WHERE org_id = 'org_default' AND program_id = ? AND created_at >= ? AND created_by_user_id = ? LIMIT 1",
          )
            .bind(p.id, dayStart, SCHEDULED_PAYOUT_ACTOR_ID)
            .first<{ id: string }>();
          if (!alreadyRanToday) {
            const internalReq = new Request("http://localhost/v1/payout-batches", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ programId: p.id }),
            });
            markTrustedInternalRequest(internalReq, {
              actorType: "merchant_user",
              actorId: SCHEDULED_PAYOUT_ACTOR_ID,
              orgId: "org_default",
              role: "owner",
              scopes: ["*"],
            });
            const cronRes = await Promise.resolve(app.fetch(internalReq, env, ctx)).catch(() => null);
            if (cronRes && !cronRes.ok && cronRes.status !== 400) {
              console.error(`[scheduled] payout-batches returned HTTP ${cronRes.status} for program ${p.id}`);
            }
          }
        }
        } catch (err) {
          console.error(`[scheduled] program ${p.id} skipped this run:`, err instanceof Error ? err.message : err);
        }
      }
      await service.retryDueWebhooks(env.DB, now).catch((err) => console.error("[scheduled] webhook retries failed:", err instanceof Error ? err.message : err));
      // Stripe promotion codes whose active state differs from their code's (missed or failed changes).
      await service.reconcileStripePromotionCodeStates(env.DB, { now }).catch((err) =>
        console.error("[scheduled] Stripe promotion codes failed:", err instanceof Error ? err.message : err),
      );

      // Hourly housekeeping: purge expired unredeemed SafeLinks (D1 + CouponCoordinatorDO) and expired rate-limit / JTI / idempotency rows
      const expiredSafeLinks = (
        await env.DB.prepare(
          "SELECT id, program_id, COALESCE(env_mode, 'live') as env_mode, code FROM coupons WHERE org_id = 'org_default' AND is_safelink = 1 AND redeemed_count = 0 AND expires_at IS NOT NULL AND expires_at < ? LIMIT 200",
        )
          .bind(now - 3_600_000)
          .all<{ id: string; program_id: string; env_mode: "live" | "test"; code: string }>()
          .catch(() => ({ results: [] as Array<{ id: string; program_id: string; env_mode: "live" | "test"; code: string }> }))
      ).results;
      if (expiredSafeLinks.length > 0) {
        const byProgEnv = new Map<string, { programId: string; envMode: "live" | "test"; codes: string[]; ids: string[] }>();
        for (const sl of expiredSafeLinks) {
          const k = `${sl.program_id}:${sl.env_mode}`;
          const grp = byProgEnv.get(k) ?? { programId: sl.program_id, envMode: sl.env_mode, codes: [], ids: [] };
          grp.codes.push(sl.code);
          grp.ids.push(sl.id);
          byProgEnv.set(k, grp);
        }
        for (const grp of byProgEnv.values()) {
          await service.getCouponDO("org_default", grp.programId, grp.envMode).purgeExpiredUnredeemedQuotas(grp.codes).catch(() => {});
          // One value however many codes there are: D1 takes at most 100 per statement.
          await env.DB.prepare("DELETE FROM coupons WHERE id IN (SELECT value FROM json_each(?)) AND redeemed_count = 0").bind(JSON.stringify(grp.ids)).run().catch(() => {});
        }
      }
      await env.DB.batch([
        env.DB.prepare("DELETE FROM auth_rate_limits WHERE attempted_at < ?").bind(now - 25 * 3_600_000), // the longest limit looks back 24 hours
        env.DB.prepare("DELETE FROM portal_sso_jti_consumed WHERE expires_at < ?").bind(now),
        env.DB.prepare("DELETE FROM operation_idempotency WHERE expires_at < ?").bind(now),
      ]).catch(() => {});
    })();
    ctx.waitUntil(work);
  },
} satisfies ExportedHandler<SelfHostEnv, OpenFiliateQueueEvent>;
