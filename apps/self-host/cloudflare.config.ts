import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig(({ mode }) => {
  const isProd = mode === "production";
  const workerName = isProd ? "openfiliate-selfhost" : "openfiliate-selfhost-dev";
  return {
    worker: {
      name: workerName,
      entrypoint: "./src/index.ts",
      compatibilityDate: "2026-12-05",
      compatibilityFlags: ["nodejs_compat"],
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: [
          "/*",
          "!/assets/*",
          "!/src/*",
          "!/@vite/*",
          "!/@react-refresh",
          "!/@id/*",
          "!/@fs/*",
          "!/node_modules/*",
        ],
      },
      observability: {
        enabled: true,
        logs: { enabled: true, headSamplingRate: 1 },
        traces: { enabled: true, headSamplingRate: mode === "production" ? 0.25 : 1 },
      },
      exports: {
        CouponCoordinatorDO: exports.durableObject({ storage: "sqlite" }),
        ProgramLedgerDO: exports.durableObject({ storage: "sqlite" }),
        LiveStreamDO: exports.durableObject({ storage: "sqlite" }),
        CommissionMaturationWorkflow: exports.workflow({ name: `${workerName}-maturation` }),
        PayoutExportWorkflow: exports.workflow({ name: `${workerName}-payout-export` }),
        PartnerLifecycleWorkflow: exports.workflow({ name: `${workerName}-partner-lifecycle` }),
        WebhookDeliveryWorkflow: exports.workflow({ name: `${workerName}-webhook-delivery` }),
      },
      triggers: [
        triggers.scheduled({ schedule: "0 * * * *" }),
        triggers.queue({ name: `${workerName}-events` }),
      ],
      env: {
        ASSETS: bindings.assets(),
        DB: bindings.d1({ name: "openfiliate-db" }),
        // Workers AI: optional advisory scoring of partner applications (only when a program sets criteria).
        AI: bindings.ai(),
        ASSETS_R2: bindings.r2({ name: "openfiliate-assets" }),
        // Requests per minute from one address, shared by every instance. Same numbers as SHARED_REQUEST_LIMITS.
        RL_SIGN_IN: bindings.rateLimit({ namespace: "7201", simple: { limit: 20, period: 60 } }),
        RL_CHANGE: bindings.rateLimit({ namespace: "7202", simple: { limit: 600, period: 60 } }),
        RL_TRACKING: bindings.rateLimit({ namespace: "7203", simple: { limit: 3000, period: 60 } }),
        RL_READ: bindings.rateLimit({ namespace: "7204", simple: { limit: 1500, period: 60 } }),
        RL_REFUSED: bindings.rateLimit({ namespace: "7205", simple: { limit: 30, period: 60 } }),
        CACHE_KV: bindings.kv(),
        EVENTS_QUEUE: bindings.queue({ name: `${workerName}-events` }),
        COUPON_DO: bindings.durableObject({
          worker: workerName,
          exportName: "CouponCoordinatorDO",
        }),
        LEDGER_DO: bindings.durableObject({
          worker: workerName,
          exportName: "ProgramLedgerDO",
        }),
        LIVE_DO: bindings.durableObject({
          worker: workerName,
          exportName: "LiveStreamDO",
        }),
        MATURATION_WF: bindings.workflow({
          name: `${workerName}-maturation`,
          worker: workerName,
          exportName: "CommissionMaturationWorkflow",
        }),
        PAYOUT_WF: bindings.workflow({
          name: `${workerName}-payout-export`,
          worker: workerName,
          exportName: "PayoutExportWorkflow",
        }),
        PARTNER_WF: bindings.workflow({
          name: `${workerName}-partner-lifecycle`,
          worker: workerName,
          exportName: "PartnerLifecycleWorkflow",
        }),
        WEBHOOK_WF: bindings.workflow({
          name: `${workerName}-webhook-delivery`,
          worker: workerName,
          exportName: "WebhookDeliveryWorkflow",
        }),
        BRAND_NAME: bindings.text("OpenFiliate Self-Hosted"),
        SIGNING_SECRET: isProd ? bindings.secret() : bindings.text("openfiliate-local-dev-secret-change-in-prod"),
        // Only for `cf dev`: lets the built-in development secret above work. Never set in production.
        ...(isProd ? {} : { OF_LOCAL_DEV: bindings.text("1") }),
        // Your public address (for example https://partners.example.com). Scheduled emails, such as the
        // daily reminders about waiting applications and held sales, use it for their buttons.
        ...(process.env.OF_PUBLIC_ORIGIN ? { OF_PUBLIC_ORIGIN: bindings.text(process.env.OF_PUBLIC_ORIGIN) } : {}),
      },
    },
  };
});
