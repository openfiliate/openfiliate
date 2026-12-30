import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  Code2,
  Copy,
  Database,
  ExternalLink,
  FileCode2,
  FileText,
  Globe,
  Layers,
  Play,
  Plug,
  Scale,
  Search,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Tag,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  Webhook,
  X,
} from "lucide-react";
import {
  AI_SETUP_BILLING_OPTIONS,
  AI_SETUP_STACK_PRESETS,
  buildAgentFastSetupPrompt,
  buildOssSelfHostAgentPrompt,
  getAiSetupStackPreset,
  getDocCategories,
  getDocGuideById,
  getDocsUiLabels,
  getLocalizedDocsCatalog,
  getLocalizedOssDocsCatalog,
  getOssDocCategories,
  getOssDocGuideById,
  getOssEditionUiLabels,
  interpolateDocTokens,
  docTableRowAnchors,
  OSS_DEPLOY_WORKFLOW_PRESETS,
  PLAYGROUND_ENDPOINT_PRESETS,
  renderDocGuideMarkdown,
  renderOssDocGuideMarkdown,
  searchDocCatalog,
  searchOssDocCatalog,
  type AiSetupBillingId,
  type AiSetupStackId,
  type DocCallout,
  type DocGuideEntry,
  type DocGuideId,
  type DocInterpolationContext,
  type DocsEdition,
  type DocsUiLabels,
  type OssDeployWorkflowPresetId,
  type OssDocGuideId,
  type OssEditionUiLabels,
  type PlaygroundEndpointPreset,
} from "@openfiliate/core";

export interface DocsHubViewProps {
  mode: "cloud_saas" | "oss_self_host";
  edition?: DocsEdition;
  onSelectEdition?: (edition: DocsEdition) => void;
  activeGuideId: DocGuideId | OssDocGuideId | string;
  onSelectGuide: (guideId: any, sectionHash?: string, targetEdition?: DocsEdition) => void;
  locale?: string | null;
  titleLabel?: string;
  heroHeading?: string;
  heroBody?: string;
  brandHref?: string;
  brandElement?: React.ReactNode;
  headerActions?: React.ReactNode;
  defaultTrackingOrigin?: string;
  defaultApiOrigin?: string;
  defaultShortOrigin?: string;
  defaultDocsOrigin?: string;
  rawDocsPrefix?: string;
}

const GUIDE_ICONS: Record<string, React.ComponentType<{ size?: number }>> = {
  quickstart: BookOpen,
  architecture: Layers,
  web: Code2,
  "itp-middleware": ShieldCheck,
  "web-coupons": Tag,
  mobile: Smartphone,
  billing: Webhook,
  shopify: ShoppingBag,
  "ecommerce-mor": Globe,
  "ledger-payouts": Database,
  "tax-compliance": Scale,
  domains: Globe,
  extensions: Plug,
  ai: Bot,
  webhooks: Webhook,
  "api-reference": FileCode2,
  migration: Terminal,
  "oss-quickstart": Terminal,
  "oss-edition-comparison": Scale,
  "oss-architecture": Layers,
  "oss-cloudflare-deploy": Globe,
  "oss-env-security": ShieldCheck,
  "oss-webhooks-sdks": Webhook,
  "oss-ledger-byok-payouts": Database,
  "oss-mcp-ai": Bot,
  "oss-backups-upgrades": FileCode2,
  "oss-local-dev-testing": Code2,
  "oss-contributing-security": ShieldCheck,
  "oss-cloud-migration": Sparkles,
};

/**
 * Safely renders inline `code` and **bold** spans without `dangerouslySetInnerHTML`.
 */
function renderInlineFormatted(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g);
  return parts.map((part, idx) => {
    const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(part);
    if (link) {
      return (
        <a key={idx} href={link[2]} style={{ color: "var(--brand, #5b6f00)", textDecoration: "underline" }}>
          {link[1]}
        </a>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code
          key={idx}
          dir="ltr"
          style={{
            background: "rgba(91, 111, 0, 0.10)",
            border: "1px solid rgba(91, 111, 0, 0.18)",
            borderRadius: 6,
            padding: "1px 6px",
            fontSize: "0.88em",
            fontFamily: "var(--font-mono, ui-monospace, monospace)",
            unicodeBidi: "embed",
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return <strong key={idx}>{renderInlineFormatted(part.slice(2, -2))}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function readTargetValue(e: { target: unknown }): string {
  return (e.target as { value?: string } | null)?.value ?? "";
}

interface DocsBrowserGlobals {
  location?: { hash: string };
  document?: { getElementById: (id: string) => { scrollIntoView: (opts?: { block?: string }) => void } | null };
  window?: {
    addEventListener: (type: string, fn: (ev: unknown) => void) => void;
    removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  };
  localStorage?: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
  };
  navigator?: {
    clipboard?: {
      writeText: (t: string) => Promise<void>;
    };
  };
}

function getDocsBrowserGlobals(): DocsBrowserGlobals {
  return globalThis as unknown as DocsBrowserGlobals;
}

function calloutPalette(kind: DocCallout["kind"], ui: DocsUiLabels) {
  switch (kind) {
    case "tip":
      return { bg: "var(--ok-bg, #f2f6e1)", border: "var(--ok-border, rgba(91,111,0,0.28))", accent: "var(--ok, #3f6212)", badge: ui.calloutBestPractice };
    case "warning":
      return { bg: "var(--warn-bg, #fef5d4)", border: "var(--warn-border, rgba(237,146,18,0.34))", accent: "var(--warn, #92400e)", badge: ui.calloutImportant };
    case "security":
      return { bg: "var(--surface-elevated, #ffffff)", border: "rgba(41,41,41,0.26)", accent: "var(--text, #292929)", badge: ui.calloutSecurity };
    default:
      return { bg: "var(--info-bg, #eaf4fe)", border: "rgba(29,78,216,0.24)", accent: "var(--info, #1d4ed8)", badge: ui.calloutArchitecture };
  }
}

function InteractiveAiSetupPromptCard({
  ctx,
  ui,
  copiedKey,
  onCopy,
}: {
  ctx: DocInterpolationContext;
  ui: DocsUiLabels;
  copiedKey: string | null;
  onCopy: (key: string, val: string) => void;
}) {
  const [stackId, setStackId] = useState<AiSetupStackId>("nextjs-typescript");
  const [billingId, setBillingId] = useState<AiSetupBillingId>("stripe");
  const stackPreset = getAiSetupStackPreset(stackId);
  const promptText = useMemo(
    () => buildAgentFastSetupPrompt({ stackId, billingId, ctx }),
    [stackId, billingId, ctx],
  );
  const docsOrigin = (ctx.docsOrigin || "https://docs.openfiliate.com").replace(/\/+$/, "");
  const skillsCmd = `npx skills add ${docsOrigin}`;
  const encodedPrompt = encodeURIComponent(promptText.slice(0, 3600));

  return (
    <section
      className="of-card of-card-white"
      data-testid="docs-ai-setup-prompt-card"
      style={{
        border: "1px solid rgba(91, 111, 0, 0.32)",
        background: "linear-gradient(180deg, rgba(242, 246, 225, 0.55) 0%, #ffffff 100%)",
        padding: "18px 20px",
      }}
    >
      <div className="of-row" style={{ justifyContent: "space-between", marginBottom: 8, gap: 10 }}>
        <div className="of-row" style={{ gap: 8 }}>
          <Bot size={17} style={{ color: "var(--brand, #5b6f00)" }} />
          <strong style={{ fontSize: 16.5 }}>{ui.aiSetupTitle}</strong>
          <span className="of-badge of-badge-ok" style={{ fontSize: 10.5 }}>
            12 Stacks · Agent Skills v0.2
          </span>
        </div>
        <div className="of-row" style={{ gap: 6 }}>
          <button
            type="button"
            className="of-btn of-btn-sm"
            onClick={() => onCopy("ai-skills-cmd", skillsCmd)}
          >
            <Terminal size={12} />
            {copiedKey === "ai-skills-cmd" ? ui.copiedBtn : ui.aiSetupSkillsCmdBtn}
          </button>
          <button
            type="button"
            className="of-btn of-btn-primary of-btn-sm"
            data-testid="docs-copy-ai-setup-prompt"
            onClick={() => onCopy("ai-setup-prompt", promptText)}
          >
            {copiedKey === "ai-setup-prompt" ? <Check size={13} /> : <Copy size={13} />}
            {copiedKey === "ai-setup-prompt" ? ui.aiSetupCopiedBtn : ui.aiSetupCopyBtn}
          </button>
        </div>
      </div>

      <p className="of-muted" style={{ margin: "0 0 14px", fontSize: 13.5, lineHeight: 1.55 }}>
        {ui.aiSetupSubtitle}
      </p>

      <div className="of-grid-2" style={{ gap: 12, marginBottom: 12 }}>
        <label className="of-field">
          <span className="of-label">{ui.aiSetupStackLabel}</span>
          <select
            className="of-select"
            data-testid="docs-ai-stack-select"
            value={stackId}
            onChange={(e) => {
              const next = readTargetValue(e) as AiSetupStackId;
              setStackId(next);
              setBillingId(getAiSetupStackPreset(next).defaultBilling);
            }}
          >
            {AI_SETUP_STACK_PRESETS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} — {s.sdkPackage}
              </option>
            ))}
          </select>
        </label>

        <label className="of-field">
          <span className="of-label">{ui.aiSetupBillingLabel}</span>
          <select
            className="of-select"
            data-testid="docs-ai-billing-select"
            value={billingId}
            onChange={(e) => setBillingId(readTargetValue(e) as AiSetupBillingId)}
          >
            {AI_SETUP_BILLING_OPTIONS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div
        className="of-row"
        dir="ltr"
        style={{
          justifyContent: "space-between",
          background: "#191918",
          color: "#d1e043",
          padding: "8px 12px",
          borderRadius: "12px 12px 0 0",
          fontSize: 12,
          fontFamily: "var(--font-mono, monospace)",
        }}
      >
        <span>$ {stackPreset.installCommand}</span>
        <div className="of-row" style={{ gap: 8 }}>
          <a
            href={`https://claude.ai/new?q=${encodedPrompt}`}
            target="_blank"
            rel="noreferrer"
            style={{ color: "#fcfcf8", fontSize: 11.5, textDecoration: "underline" }}
          >
            Claude ↗
          </a>
          <a
            href={`https://chatgpt.com/?q=${encodedPrompt}`}
            target="_blank"
            rel="noreferrer"
            style={{ color: "#fcfcf8", fontSize: 11.5, textDecoration: "underline" }}
          >
            ChatGPT ↗
          </a>
        </div>
      </div>
      <pre
        className="of-code"
        dir="ltr"
        style={{
          margin: 0,
          borderRadius: "0 0 12px 12px",
          maxHeight: 210,
          overflowY: "auto",
          fontSize: 12,
          lineHeight: 1.5,
        }}
      >
        {promptText}
      </pre>
    </section>
  );
}

function InteractiveNetBasisWidget({ title }: { title: string }) {
  const [grossDollars, setGrossDollars] = useState(100);
  const [taxPct, setTaxPct] = useState(8);
  const [storeFeePct, setStoreFeePct] = useState<0 | 15 | 30>(15);
  const [commPct, setCommPct] = useState(20);
  const [priority, setPriority] = useState<"coupon_wins" | "click_wins" | "split_50_50">("coupon_wins");

  const grossMinor = grossDollars * 100;
  const taxMinor = Math.round((grossMinor * taxPct) / 100);
  const preTaxMinor = Math.max(0, grossMinor - taxMinor);
  const storeFeeMinor = Math.round((preTaxMinor * storeFeePct) / 100);
  const netBasisMinor = Math.max(0, preTaxMinor - storeFeeMinor);
  const totalCommissionMinor = Math.round((netBasisMinor * commPct) / 100);
  const grossCommissionMinor = Math.round((grossMinor * commPct) / 100);
  const marginSavedMinor = Math.max(0, grossCommissionMinor - totalCommissionMinor);

  const splitCloserMinor = Math.floor(totalCommissionMinor / 2);
  const splitDiscoveryMinor = totalCommissionMinor - splitCloserMinor;
  const discoveryMinor =
    priority === "click_wins"
      ? totalCommissionMinor
      : priority === "split_50_50"
        ? splitDiscoveryMinor
        : 0;
  const closerMinor =
    priority === "coupon_wins"
      ? totalCommissionMinor
      : priority === "split_50_50"
        ? splitCloserMinor
        : 0;

  const fmtUsd = (minor: number) => `$${(minor / 100).toFixed(2)}`;

  return (
    <section
      className="of-card of-card-white"
      data-testid="docs-net-basis-simulator"
      style={{ border: "1px solid var(--border-strong, #d5d5d2)", marginTop: 8 }}
    >
      <div className="of-card-header" style={{ marginBottom: 12 }}>
        <h3 className="of-card-title" style={{ fontSize: 19 }}>
          <Sparkles size={16} /> {title}
        </h3>
        <span className="of-badge of-badge-ok">Penny-Exact Minor Units</span>
      </div>
      <div className="of-grid-3" style={{ gap: 14, marginBottom: 16 }}>
        <label className="of-field">
          <span className="of-label">Gross Order: ${grossDollars}</span>
          <input
            type="range"
            min={10}
            max={500}
            step={5}
            value={grossDollars}
            onChange={(e) => setGrossDollars(Number(readTargetValue(e)))}
          />
        </label>
        <label className="of-field">
          <span className="of-label">Sales Tax / VAT: {taxPct}%</span>
          <input
            type="range"
            min={0}
            max={25}
            step={1}
            value={taxPct}
            onChange={(e) => setTaxPct(Number(readTargetValue(e)))}
          />
        </label>
        <label className="of-field">
          <span className="of-label">Commission Rate: {commPct}%</span>
          <input
            type="range"
            min={5}
            max={50}
            step={5}
            value={commPct}
            onChange={(e) => setCommPct(Number(readTargetValue(e)))}
          />
        </label>
      </div>
      <div className="of-row" style={{ justifyContent: "space-between", marginBottom: 14 }}>
        <div className="of-row" style={{ gap: 6 }}>
          <span className="of-label" style={{ marginInlineEnd: 4 }}>Store Fee:</span>
          {([0, 15, 30] as const).map((fee) => (
            <button
              key={fee}
              type="button"
              className={`of-btn of-btn-sm ${storeFeePct === fee ? "of-btn-primary" : ""}`}
              onClick={() => setStoreFeePct(fee)}
            >
              {fee === 0 ? "Web (0%)" : `App Store (${fee}%)`}
            </button>
          ))}
        </div>
        <div className="of-row" style={{ gap: 6 }}>
          <span className="of-label" style={{ marginInlineEnd: 4 }}>Priority:</span>
          {(["coupon_wins", "click_wins", "split_50_50"] as const).map((p) => (
            <button
              key={p}
              type="button"
              className={`of-btn of-btn-sm ${priority === p ? "of-btn-dark" : ""}`}
              onClick={() => setPriority(p)}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      <div className="of-grid-4" style={{ gap: 10 }}>
        <div className="of-card" style={{ padding: "12px 14px" }}>
          <div className="of-kpi-label">Net Commissionable Basis</div>
          <div className="of-kpi-val" style={{ fontSize: 24 }}>{fmtUsd(netBasisMinor)}</div>
          <div className="of-kpi-sub">{netBasisMinor} minor units</div>
        </div>
        <div className="of-card" style={{ padding: "12px 14px" }}>
          <div className="of-kpi-label">Link Creator (A)</div>
          <div className="of-kpi-val" style={{ fontSize: 24 }}>{fmtUsd(discoveryMinor)}</div>
          <div className="of-kpi-sub">Discovery share</div>
        </div>
        <div className="of-card" style={{ padding: "12px 14px" }}>
          <div className="of-kpi-label">Code Creator (B)</div>
          <div className="of-kpi-val" style={{ fontSize: 24 }}>{fmtUsd(closerMinor)}</div>
          <div className="of-kpi-sub">Checkout code share</div>
        </div>
        <div className="of-card" style={{ padding: "12px 14px", background: "var(--ok-bg, #f2f6e1)" }}>
          <div className="of-kpi-label">Margin Saved vs. Gross</div>
          <div className="of-kpi-val" style={{ fontSize: 24, color: "var(--ok, #3f6212)" }}>
            +{fmtUsd(marginSavedMinor)}
          </div>
          <div className="of-kpi-sub">DR Expense / CR Pending</div>
        </div>
      </div>
    </section>
  );
}

function InteractiveApiPlayground({
  ctx,
  openapiHref,
  title,
}: {
  ctx: DocInterpolationContext;
  openapiHref: string;
  title: string;
}) {
  const [selectedId, setSelectedId] = useState<string>(PLAYGROUND_ENDPOINT_PRESETS[0]!.id);
  const preset: PlaygroundEndpointPreset =
    PLAYGROUND_ENDPOINT_PRESETS.find((p) => p.id === selectedId) ?? PLAYGROUND_ENDPOINT_PRESETS[0]!;

  const [bodyDraft, setBodyDraft] = useState<string>(() =>
    preset.sampleBody ? JSON.stringify(preset.sampleBody, null, 2) : "",
  );
  const [snippetLang, setSnippetLang] = useState<
    "curl" | "typescript" | "python" | "go" | "php" | "ruby" | "java" | "csharp" | "rust"
  >("curl");
  const [execMode, setExecMode] = useState<"simulate" | "live">("simulate");
  const [responseState, setResponseState] = useState<{
    status: number;
    latencyMs: number;
    body: string;
    simulated: boolean;
  }>(() => ({
    status: preset.simulatedResponse.status,
    latencyMs: 14,
    body: JSON.stringify(preset.simulatedResponse.body, null, 2),
    simulated: true,
  }));
  const [running, setRunning] = useState(false);

  useEffect(() => {
    setBodyDraft(preset.sampleBody ? JSON.stringify(preset.sampleBody, null, 2) : "");
    setResponseState({
      status: preset.simulatedResponse.status,
      latencyMs: 12,
      body: JSON.stringify(preset.simulatedResponse.body, null, 2),
      simulated: true,
    });
  }, [preset.id]);

  const baseOrigin =
    preset.originKind === "tracking"
      ? (ctx.trackingOrigin || "https://t.openfiliate.com").replace(/\/$/, "")
      : (ctx.apiOrigin || "https://app.openfiliate.com").replace(/\/$/, "");
  const fullUrl = `${baseOrigin}${preset.path}`;
  const bearerVal =
    preset.authKind === "publishable"
      ? interpolateDocTokens("{{PUBLISHABLE_KEY}}", ctx)
      : preset.authKind === "secret"
        ? interpolateDocTokens("{{SECRET_KEY}}", ctx)
        : "";

  const generatedSnippet = useMemo(() => {
    if (snippetLang === "typescript") {
      const headersLines = [
        ...(bearerVal ? [`    Authorization: "Bearer ${bearerVal}",`] : []),
        ...(preset.method !== "GET" ? [`    "Content-Type": "application/json",`] : []),
      ].join("\n");
      return `const response = await fetch("${fullUrl}", {
  method: "${preset.method}",
  headers: {
${headersLines}
  },${preset.method !== "GET" && bodyDraft ? `\n  body: JSON.stringify(${bodyDraft.replace(/\n/g, "\n  ")}),` : ""}
});
const data = await response.json();`;
    }
    if (snippetLang === "python") {
      return `import requests

res = requests.${preset.method.toLowerCase()}(
    "${fullUrl}",
    headers={${bearerVal ? `"Authorization": "Bearer ${bearerVal}", ` : ""}"Content-Type": "application/json"},${
      preset.method !== "GET" && bodyDraft ? `\n    data='''${bodyDraft}''',` : ""
    }
)
print(res.status_code, res.json())`;
    }
    if (snippetLang === "go") {
      return `req, _ := http.NewRequest("${preset.method}", "${fullUrl}", ${
        preset.method !== "GET" && bodyDraft ? `strings.NewReader(\`${bodyDraft}\`)` : "nil"
      })
${bearerVal ? `req.Header.Set("Authorization", "Bearer ${bearerVal}")\n` : ""}req.Header.Set("Content-Type", "application/json")
resp, err := http.DefaultClient.Do(req)`;
    }
    if (snippetLang === "php") {
      return `<?php
$ch = curl_init("${fullUrl}");
curl_setopt_array($ch, [
    CURLOPT_CUSTOMREQUEST => "${preset.method}",
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [${bearerVal ? `"Authorization: Bearer ${bearerVal}", ` : ""}"Content-Type: application/json"],${
      preset.method !== "GET" && bodyDraft ? `\n    CURLOPT_POSTFIELDS => '${bodyDraft.replace(/'/g, "\\'")}',` : ""
    }
]);
$response = curl_exec($ch);`;
    }
    if (snippetLang === "ruby") {
      return `uri = URI("${fullUrl}")
req = Net::HTTP::${preset.method === "GET" ? "Get" : "Post"}.new(uri)
${bearerVal ? `req["Authorization"] = "Bearer ${bearerVal}"\n` : ""}req["Content-Type"] = "application/json"${
        preset.method !== "GET" && bodyDraft ? `\nreq.body = <<~JSON\n${bodyDraft}\nJSON` : ""
      }
res = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == "https") { |h| h.request(req) }`;
    }
    if (snippetLang === "java") {
      return `var req = HttpRequest.newBuilder(URI.create("${fullUrl}"))
    ${bearerVal ? `.header("Authorization", "Bearer ${bearerVal}")\n    ` : ""}.header("Content-Type", "application/json")
    .${preset.method === "GET" ? "GET()" : `POST(HttpRequest.BodyPublishers.ofString(${JSON.stringify(bodyDraft)}))`}
    .build();
var res = HttpClient.newHttpClient().send(req, HttpResponse.BodyHandlers.ofString());`;
    }
    if (snippetLang === "csharp") {
      return `using var client = new HttpClient();
${bearerVal ? `client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "${bearerVal}");\n` : ""}var res = await client.${
        preset.method === "GET"
          ? `GetAsync("${fullUrl}")`
          : `PostAsync("${fullUrl}", new StringContent(${JSON.stringify(bodyDraft)}, Encoding.UTF8, "application/json"))`
      };`;
    }
    if (snippetLang === "rust") {
      return `let res = reqwest::Client::new()
    .${preset.method.toLowerCase()}("${fullUrl}")
    ${bearerVal ? `.bearer_auth("${bearerVal}")\n    ` : ""}${
        preset.method !== "GET" && bodyDraft ? `.header("Content-Type", "application/json")\n    .body(r#"${bodyDraft}"#)\n    ` : ""
      }.send()
    .await?;`;
    }
    const authLine = bearerVal ? ` \\\n  -H "Authorization: Bearer ${bearerVal}"` : "";
    const bodyLine =
      preset.method !== "GET" && bodyDraft
        ? ` \\\n  -H "Content-Type: application/json" \\\n  -d '${bodyDraft.replace(/'/g, "'\\''")}'`
        : "";
    return `curl -X ${preset.method} "${fullUrl}"${authLine}${bodyLine}`;
  }, [snippetLang, fullUrl, preset.method, bearerVal, bodyDraft]);

  async function runPlaygroundRequest() {
    if (execMode === "simulate") {
      setResponseState({
        status: preset.simulatedResponse.status,
        latencyMs: 11,
        body: JSON.stringify(preset.simulatedResponse.body, null, 2),
        simulated: true,
      });
      return;
    }
    setRunning(true);
    const t0 = performance.now();
    try {
      const headers: Record<string, string> = {};
      if (bearerVal) headers.Authorization = `Bearer ${bearerVal}`;
      if (preset.method !== "GET") headers["Content-Type"] = "application/json";
      const res = await fetch(fullUrl, {
        method: preset.method,
        headers,
        body: preset.method !== "GET" && bodyDraft ? bodyDraft : undefined,
      });
      const text = await res.text();
      let formatted = text;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // leave plain text
      }
      setResponseState({
        status: res.status,
        latencyMs: Math.max(1, Math.round(performance.now() - t0)),
        body: formatted,
        simulated: false,
      });
    } catch (err) {
      setResponseState({
        status: 0,
        latencyMs: Math.max(1, Math.round(performance.now() - t0)),
        body: JSON.stringify(
          {
            error: {
              code: "network_or_cors_error",
              message: err instanceof Error ? err.message : "Request failed",
            },
          },
          null,
          2,
        ),
        simulated: false,
      });
    } finally {
      setRunning(false);
    }
  }

  return (
    <section
      className="of-card of-card-white"
      data-testid="docs-api-playground"
      style={{ border: "1px solid var(--border-strong, #d5d5d2)", marginTop: 10 }}
    >
      <div className="of-card-header" style={{ marginBottom: 14 }}>
        <div className="of-row" style={{ gap: 8 }}>
          <h3 className="of-card-title" style={{ fontSize: 20 }}>
            <Play size={16} /> {title}
          </h3>
          <span className="of-badge of-badge-brand">OpenAPI 3.1</span>
        </div>
        <div className="of-row" style={{ gap: 8 }}>
          <a href={openapiHref} target="_blank" rel="noreferrer" className="of-btn of-btn-sm">
            <FileCode2 size={13} /> openapi.json <ExternalLink size={12} />
          </a>
        </div>
      </div>

      <div className="of-grid-2" style={{ gap: 14, marginBottom: 14 }}>
        <label className="of-field">
          <span className="of-label">Select Endpoint</span>
          <select
            className="of-select"
            data-testid="docs-playground-endpoint-select"
            value={selectedId}
            onChange={(e) => setSelectedId(readTargetValue(e))}
          >
            {PLAYGROUND_ENDPOINT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                [{p.method}] {p.path} — {p.summary}
              </option>
            ))}
          </select>
        </label>
        <div className="of-field">
          <span className="of-label">Execution Mode &amp; Snippet Language</span>
          <div className="of-row" style={{ gap: 6 }}>
            <button
              type="button"
              className={`of-btn of-btn-sm ${execMode === "simulate" ? "of-btn-primary" : ""}`}
              onClick={() => setExecMode("simulate")}
            >
              Sandbox Preview
            </button>
            <button
              type="button"
              className={`of-btn of-btn-sm ${execMode === "live" ? "of-btn-primary" : ""}`}
              onClick={() => setExecMode("live")}
            >
              Live HTTP Fetch
            </button>
            <span style={{ flex: 1 }} />
            {(
              [
                ["curl", "cURL"],
                ["typescript", "TS"],
                ["python", "Python"],
                ["go", "Go"],
                ["php", "PHP"],
                ["ruby", "Ruby"],
                ["java", "Java"],
                ["csharp", "C#"],
                ["rust", "Rust"],
              ] as const
            ).map(([lang, label]) => (
              <button
                key={lang}
                type="button"
                className={`of-btn of-btn-sm ${snippetLang === lang ? "of-btn-dark" : ""}`}
                onClick={() => setSnippetLang(lang)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {preset.method !== "GET" && (
        <div className="of-field" style={{ marginBottom: 14 }}>
          <div className="of-row" style={{ justifyContent: "space-between" }}>
            <span className="of-label">JSON Request Payload</span>
            {preset.requiredScope && (
              <span className="of-badge">Required Scope: {preset.requiredScope}</span>
            )}
          </div>
          <textarea
            className="of-textarea of-mono"
            rows={6}
            value={bodyDraft}
            onChange={(e) => setBodyDraft(readTargetValue(e))}
            style={{ fontSize: 12, lineHeight: 1.5 }}
          />
        </div>
      )}

      <div className="of-grid-2" style={{ gap: 14 }}>
        <div className="of-stack" style={{ gap: 8 }}>
          <div className="of-row" style={{ justifyContent: "space-between" }}>
            <span className="of-label">Generated Request ({fullUrl})</span>
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              disabled={running}
              onClick={() => void runPlaygroundRequest()}
              data-testid="docs-playground-send-btn"
            >
              <Play size={12} /> {running ? "Sending..." : execMode === "simulate" ? "Run Sandbox Preview" : "Send Live Request"}
            </button>
          </div>
          <pre className="of-code" style={{ maxHeight: 240 }}>{generatedSnippet}</pre>
        </div>

        <div className="of-stack" style={{ gap: 8 }}>
          <div className="of-row" style={{ justifyContent: "space-between" }}>
            <span className="of-label">Response Payload</span>
            <span className={`of-badge ${responseState.status >= 200 && responseState.status < 300 ? "of-badge-ok" : "of-badge-warn"}`}>
              HTTP {responseState.status || "ERR"} · {responseState.latencyMs}ms{" "}
              {responseState.simulated ? "(Sandbox Mock)" : "(Live)"}
            </span>
          </div>
          <pre className="of-code" style={{ maxHeight: 240 }}>{responseState.body}</pre>
        </div>
      </div>
    </section>
  );
}

function InteractiveOssAiSetupPromptCard({
  ctx,
  ui,
  ossUi,
  copiedKey,
  onCopy,
}: {
  ctx: DocInterpolationContext;
  ui: DocsUiLabels;
  ossUi: OssEditionUiLabels;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  const [workflowId, setWorkflowId] = useState<OssDeployWorkflowPresetId>("cli-wrangler");
  const preset =
    OSS_DEPLOY_WORKFLOW_PRESETS.find((p) => p.id === workflowId) ?? OSS_DEPLOY_WORKFLOW_PRESETS[0]!;
  const selfHostOrigin =
    ctx.apiOrigin && !ctx.apiOrigin.includes("app.openfiliate.com")
      ? ctx.apiOrigin
      : "https://affiliates.yourdomain.com";
  const promptText = useMemo(
    () =>
      buildOssSelfHostAgentPrompt({
        workflowId,
        selfHostOrigin,
        docsOrigin: ctx.docsOrigin,
      }),
    [workflowId, selfHostOrigin, ctx.docsOrigin],
  );
  const encodedPrompt = encodeURIComponent(promptText);

  return (
    <section
      className="of-card of-card-white"
      data-testid="docs-oss-ai-setup-prompt-card"
      style={{
        border: "1px solid rgba(91, 111, 0, 0.32)",
        background: "linear-gradient(180deg, rgba(242, 246, 225, 0.55) 0%, #ffffff 100%)",
        padding: "18px 20px",
      }}
    >
      <div className="of-row" style={{ justifyContent: "space-between", marginBottom: 8, gap: 10 }}>
        <div className="of-row" style={{ gap: 8 }}>
          <Terminal size={17} style={{ color: "var(--brand, #5b6f00)" }} />
          <strong style={{ fontSize: 16.5 }}>{ossUi.ossAiPromptTitle}</strong>
          <span className="of-badge of-badge-ok" style={{ fontSize: 10.5 }}>
            Self-Host · Cloudflare Edge
          </span>
        </div>
        <div className="of-row" style={{ gap: 6 }}>
          <button
            type="button"
            className="of-btn of-btn-sm"
            onClick={() => onCopy("oss-cli-cmd", preset.commandHint)}
          >
            <Terminal size={12} />
            {copiedKey === "oss-cli-cmd" ? ui.copiedBtn : "Copy CLI"}
          </button>
          <button
            type="button"
            className="of-btn of-btn-primary of-btn-sm"
            data-testid="docs-copy-oss-ai-prompt"
            onClick={() => onCopy("oss-ai-prompt", promptText)}
          >
            {copiedKey === "oss-ai-prompt" ? <Check size={13} /> : <Copy size={13} />}
            {copiedKey === "oss-ai-prompt" ? ui.aiSetupCopiedBtn : ui.aiSetupCopyBtn}
          </button>
        </div>
      </div>

      <p className="of-muted" style={{ margin: "0 0 14px", fontSize: 13.5, lineHeight: 1.55 }}>
        {ossUi.ossAiPromptSubtitle}
      </p>

      <label className="of-field" style={{ marginBottom: 12 }}>
        <span className="of-label">{ossUi.ossDeployTargetLabel}</span>
        <select
          className="of-select"
          value={workflowId}
          onChange={(e) => setWorkflowId(readTargetValue(e) as OssDeployWorkflowPresetId)}
        >
          {OSS_DEPLOY_WORKFLOW_PRESETS.map((w) => (
            <option key={w.id} value={w.id}>
              {w.label}
            </option>
          ))}
        </select>
      </label>

      <div
        className="of-row"
        dir="ltr"
        style={{
          justifyContent: "space-between",
          background: "#191918",
          color: "#d1e043",
          padding: "8px 12px",
          borderRadius: "12px 12px 0 0",
          fontSize: 12,
          fontFamily: "var(--font-mono, monospace)",
        }}
      >
        <span>$ {preset.commandHint}</span>
        <div className="of-row" style={{ gap: 8 }}>
          <a
            href={`https://claude.ai/new?q=${encodedPrompt}`}
            target="_blank"
            rel="noreferrer"
            style={{ color: "#fcfcf8", fontSize: 11.5, textDecoration: "underline" }}
          >
            Claude ↗
          </a>
          <a
            href={`https://chatgpt.com/?q=${encodedPrompt}`}
            target="_blank"
            rel="noreferrer"
            style={{ color: "#fcfcf8", fontSize: 11.5, textDecoration: "underline" }}
          >
            ChatGPT ↗
          </a>
        </div>
      </div>
      <pre
        className="of-code"
        dir="ltr"
        style={{
          margin: 0,
          borderRadius: "0 0 12px 12px",
          maxHeight: 175,
          overflowY: "auto",
          fontSize: 12,
        }}
      >
        {promptText}
      </pre>
    </section>
  );
}

export function DocsHubView({
  mode,
  edition,
  onSelectEdition,
  activeGuideId,
  onSelectGuide,
  locale = "en",
  titleLabel = "Documentation",
  heroHeading = "Connect web links, mobile creator codes & global payouts.",
  heroBody = "End-to-end developer guides, multi-language SDKs, OpenAPI 3.1 playground, and LLM-ready Markdown specs.",
  brandElement,
  headerActions,
  defaultTrackingOrigin = "https://t.openfiliate.com",
  defaultApiOrigin = "https://app.openfiliate.com",
  defaultShortOrigin = "https://go.openfiliate.com",
  defaultDocsOrigin = "https://docs.openfiliate.com",
  rawDocsPrefix = "",
}: DocsHubViewProps) {
  const [internalEdition, setInternalEdition] = useState<DocsEdition>(
    edition ?? (mode === "oss_self_host" ? "oss" : "cloud"),
  );
  const activeEdition: DocsEdition = edition ?? internalEdition;
  const isOssEdition = activeEdition === "oss";

  function switchEdition(nextEd: DocsEdition) {
    if (nextEd === activeEdition) return;
    if (onSelectEdition) {
      onSelectEdition(nextEd);
    } else {
      setInternalEdition(nextEd);
      onSelectGuide(nextEd === "oss" ? "oss-quickstart" : "quickstart");
    }
  }

  const ui = useMemo(() => getDocsUiLabels(locale), [locale]);
  const ossUi = useMemo(() => getOssEditionUiLabels(locale), [locale]);
  const localizedCategories = useMemo(
    () => (isOssEdition ? getOssDocCategories(locale) : getDocCategories(locale)),
    [isOssEdition, locale],
  );
  const localizedCatalog = useMemo(
    () => (isOssEdition ? getLocalizedOssDocsCatalog(locale) : getLocalizedDocsCatalog(locale)),
    [isOssEdition, locale],
  );
  const [envMode, setEnvMode] = useState<"live" | "test">("live");
  const [customPk, setCustomPk] = useState("");
  const [customTrackingOrigin, setCustomTrackingOrigin] = useState("");
  const [showKeyCustomizer, setShowKeyCustomizer] = useState(false);
  const [showAiPromptDrawer, setShowAiPromptDrawer] = useState(false);
  const [preferredCodeLang, setPreferredCodeLang] = useState<string>(() => {
    const g = getDocsBrowserGlobals();
    if (!g.window || !g.localStorage) return "";
    try {
      return g.localStorage.getItem("of_docs_code_lang") ?? "";
    } catch {
      return "";
    }
  });
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedbackVote, setFeedbackVote] = useState<"up" | "down" | null>(null);

  // Cmd+K / Ctrl+K instant search modal state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchSelectedIdx, setSearchSelectedIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setFeedbackVote(null);
  }, [activeGuideId]);

  // Deep links such as `/errors#invalid_api_key` (the API's `doc_url`): the article renders after the page loads,
  // so scroll to the anchor once it exists.
  useEffect(() => {
    const g = getDocsBrowserGlobals();
    const raw = g.location?.hash?.slice(1);
    if (!raw || !g.document) return;
    let id = raw;
    try {
      id = decodeURIComponent(raw);
    } catch {
      // keep the raw hash
    }
    const t = setTimeout(() => g.document?.getElementById(id)?.scrollIntoView({ block: "start" }), 50);
    return () => clearTimeout(t);
  }, [activeGuideId]);

  useEffect(() => {
    const win = getDocsBrowserGlobals().window;
    if (!win) return;
    const onKeyDown = (rawEv: unknown) => {
      const e = rawEv as { metaKey?: boolean; ctrlKey?: boolean; key?: string; preventDefault?: () => void };
      const key = (e.key ?? "").toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === "k") {
        e.preventDefault?.();
        setSearchOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setSearchOpen(false);
      }
    };
    win.addEventListener("keydown", onKeyDown);
    return () => win.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (searchOpen) {
      setSearchSelectedIdx(0);
      setTimeout(() => (searchInputRef.current as unknown as { focus?: () => void } | null)?.focus?.(), 20);
    }
  }, [searchOpen]);

  const effectiveApiOrigin =
    isOssEdition && mode === "cloud_saas" && defaultApiOrigin === "https://app.openfiliate.com"
      ? "https://affiliates.yourdomain.com"
      : defaultApiOrigin;
  const effectiveTrackingOrigin =
    isOssEdition && mode === "cloud_saas" && defaultTrackingOrigin === "https://t.openfiliate.com"
      ? "https://affiliates.yourdomain.com"
      : defaultTrackingOrigin;

  const interpolationCtx: DocInterpolationContext = useMemo(
    () => ({
      envMode,
      publishableKey: customPk || undefined,
      trackingOrigin: customTrackingOrigin || effectiveTrackingOrigin,
      apiOrigin: effectiveApiOrigin,
      shortOrigin: isOssEdition && mode === "cloud_saas" ? "https://affiliates.yourdomain.com/r" : defaultShortOrigin,
      docsOrigin: defaultDocsOrigin,
      locale,
    }),
    [envMode, customPk, customTrackingOrigin, effectiveTrackingOrigin, effectiveApiOrigin, isOssEdition, mode, defaultShortOrigin, defaultDocsOrigin, locale],
  );

  const cur = useMemo(
    () =>
      isOssEdition
        ? getOssDocGuideById(String(activeGuideId), locale)
        : getDocGuideById(String(activeGuideId), locale),
    [isOssEdition, activeGuideId, locale],
  );
  const isDocsHome = activeGuideId === "quickstart" || activeGuideId === "oss-quickstart";
  const guideIdx = localizedCatalog.findIndex((g) => g.id === cur.id);
  const prevGuide = guideIdx > 0 ? localizedCatalog[guideIdx - 1] : null;
  const nextGuide =
    guideIdx >= 0 && guideIdx < localizedCatalog.length - 1 ? localizedCatalog[guideIdx + 1] : null;

  const searchHits = useMemo(() => {
    const primary = (isOssEdition ? searchOssDocCatalog(searchQuery, 8, locale) : searchDocCatalog(searchQuery, 8, locale)).map((h) => ({
      ...h,
      targetEdition: activeEdition,
    }));
    const secondary = (isOssEdition ? searchDocCatalog(searchQuery, 4, locale) : searchOssDocCatalog(searchQuery, 4, locale)).map((h) => ({
      ...h,
      categoryLabel: `${isOssEdition ? ossUi.editionCloudLabel : ossUi.editionOssLabel} · ${h.categoryLabel}`,
      targetEdition: (isOssEdition ? "cloud" : "oss") as DocsEdition,
    }));
    return [...primary, ...secondary].slice(0, 10);
  }, [searchQuery, isOssEdition, activeEdition, locale, ossUi]);

  const cleanPrefix = rawDocsPrefix.replace(/\/$/, "");
  const locMdPrefix = locale && locale !== "en" ? `/${locale}${cleanPrefix}` : cleanPrefix;
  const ossPathSegment = isOssEdition ? "/oss" : "";
  const llmsTxtHref = `${locMdPrefix}${ossPathSegment}/llms.txt`;
  const llmsFullHref = `${locMdPrefix}${ossPathSegment}/llms-full.txt`;
  const openapiHref = mode === "oss_self_host" ? "/openapi.json" : `${cleanPrefix}/openapi.json`;
  const curMdSlug = "slug" in cur && typeof cur.slug === "string" ? cur.slug : cur.id;
  const currentMdHref = `${locMdPrefix}${ossPathSegment}/${curMdSlug}.md`;
  const pageOrigin = (getDocsBrowserGlobals() as { location?: { origin?: string } }).location?.origin || defaultDocsOrigin;
  const absoluteUrl = (href: string) => {
    try {
      return new URL(href, pageOrigin).toString();
    } catch {
      return href;
    }
  };
  const askAiPrompt = ui.askAiPrompt.replace("{{url}}", absoluteUrl(currentMdHref)).replace("{{index}}", absoluteUrl(llmsTxtHref));
  const effectiveHeroBadge = isOssEdition ? ossUi.ossHeroBadge : titleLabel;
  const effectiveHeroHeading = isOssEdition ? ossUi.ossHeroHeading : heroHeading;
  const effectiveHeroBody = isOssEdition ? ossUi.ossHeroBody : heroBody;

  function triggerCopy(key: string, value: string) {
    const clip = getDocsBrowserGlobals().navigator?.clipboard;
    if (clip) {
      void clip.writeText(value).catch(() => {});
    }
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  }

  function handleSelectCodeTab(labelOrLang: string) {
    setPreferredCodeLang(labelOrLang);
    const ls = getDocsBrowserGlobals().localStorage;
    if (ls) {
      try {
        ls.setItem("of_docs_code_lang", labelOrLang);
      } catch {}
    }
  }

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-warm, var(--bg, #fcfcf8))", color: "var(--text, #292929)" }}>
      {/* Top Floating Pill Navbar */}
      <header className="of-pub-nav">
        <div className="of-pub-nav-inner" style={{ maxWidth: 1380 }}>
          <div className="of-row" style={{ gap: 12 }}>
            {brandElement}
            <span className="of-badge of-badge-brand of-docs-version" style={{ fontSize: 11 }}>
              v1.5 · Docs
            </span>
          </div>

          <div className="of-row of-docs-search" style={{ gap: 8, flex: 1, justifyContent: "center", maxWidth: 420 }}>
            <button
              type="button"
              className="of-btn of-btn-sm"
              data-testid="docs-search-trigger"
              aria-label={ui.searchPlaceholder}
              onClick={() => setSearchOpen(true)}
              style={{
                width: "100%",
                justifyContent: "space-between",
                background: "var(--surface, #f7f7f2)",
                color: "var(--muted, #72726e)",
                paddingInline: "12px 10px",
              }}
            >
              <span className="of-row" style={{ gap: 7, minWidth: 0 }}>
                <Search size={13} aria-hidden="true" />{" "}
                <span className="of-docs-search-label" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {ui.searchPlaceholder}
                </span>
              </span>
              <kbd
                className="of-docs-search-kbd"
                style={{
                  fontSize: 11,
                  padding: "1px 6px",
                  borderRadius: 6,
                  border: "1px solid var(--border, #d5d5d2)",
                  background: "#fff",
                  color: "var(--text-secondary, #4e4d4b)",
                }}
              >
                ⌘K
              </kbd>
            </button>
          </div>

          <div className="of-row of-docs-actions" style={{ gap: 8 }}>
            <button
              type="button"
              className={`of-btn of-btn-sm of-docs-env ${envMode === "test" ? "of-btn-dark" : ""}`}
              data-testid="docs-env-toggle"
              onClick={() => setEnvMode((m) => (m === "live" ? "test" : "live"))}
              title="Switch all code snippets between Live and Sandbox keys"
            >
              {envMode === "live" ? ui.envLive : ui.envSandbox}
            </button>
            {headerActions}
          </div>
        </div>
      </header>

      {/* Main 3-Column Documentation Container */}
      <div className="of-container" style={{ maxWidth: 1380, paddingTop: 34, paddingBottom: 84 }}>
        <div style={{ maxWidth: 820, marginBottom: isDocsHome ? 26 : 16 }}>
          <div className="of-row" style={{ gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
            <span className="of-eyebrow" style={{ marginBottom: 0 }}>{effectiveHeroBadge}</span>
            <div
              style={{
                display: "inline-flex",
                gap: 4,
                padding: 3,
                borderRadius: 999,
                background: "var(--surface-2, #f2f2ec)",
                border: "1px solid var(--border, rgba(71,67,42,0.16))",
              }}
            >
              <button
                type="button"
                onClick={() => switchEdition("cloud")}
                style={{
                  padding: "4px 12px",
                  borderRadius: 999,
                  border: "none",
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: !isOssEdition ? 700 : 500,
                  background: !isOssEdition ? "#ffffff" : "transparent",
                  color: !isOssEdition ? "var(--brand, #5b6f00)" : "var(--muted, #72726e)",
                  boxShadow: !isOssEdition ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                }}
              >
                {ossUi.editionCloudLabel}
              </button>
              <button
                type="button"
                onClick={() => switchEdition("oss")}
                style={{
                  padding: "4px 12px",
                  borderRadius: 999,
                  border: "none",
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: isOssEdition ? 700 : 500,
                  background: isOssEdition ? "#ffffff" : "transparent",
                  color: isOssEdition ? "var(--brand, #5b6f00)" : "var(--muted, #72726e)",
                  boxShadow: isOssEdition ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                }}
              >
                {ossUi.editionOssLabel}
              </button>
            </div>
          </div>
          {/* The big hero only on the docs home; on a guide the guide title is the page heading. */}
          {isDocsHome && (
            <>
              <h1 style={{ fontSize: "clamp(32px, 3.8vw, 48px)", margin: "0 0 8px" }}>{effectiveHeroHeading}</h1>
              <p className="of-muted" style={{ fontSize: 15.5, margin: 0 }}>
                {effectiveHeroBody}
              </p>
            </>
          )}
        </div>

        <div
          className="of-docs-grid"
          style={{
            display: "grid",
            gridTemplateColumns: "256px minmax(0, 1fr) 216px",
            gap: 24,
            alignItems: "start",
          }}
        >
          {/* Left Diataxis Category Sidebar */}
          <aside
            className="of-card of-stack of-docs-sidebar"
            style={{
              gap: 14,
              padding: "14px 12px",
              position: "sticky",
              top: 84,
              maxHeight: "calc(100vh - 104px)",
              overflowY: "auto",
            }}
          >
            {/* Top-Level Cloud vs. Open-Source Edition Switcher */}
            <div
              data-testid="docs-edition-switcher"
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 4,
                padding: 4,
                borderRadius: 12,
                background: "var(--surface-2, #f2f2ec)",
                border: "1px solid var(--border, rgba(71,67,42,0.16))",
              }}
            >
              <button
                type="button"
                data-docs-edition="cloud"
                onClick={() => switchEdition("cloud")}
                title={ossUi.editionCloudLabel}
                style={{
                  padding: "6px 8px",
                  borderRadius: 9,
                  border: "none",
                  cursor: "pointer",
                  fontSize: 11.5,
                  fontWeight: !isOssEdition ? 700 : 600,
                  background: !isOssEdition ? "#ffffff" : "transparent",
                  color: !isOssEdition ? "var(--brand, #5b6f00)" : "var(--muted, #72726e)",
                  boxShadow: !isOssEdition ? "0 1px 3px rgba(0,0,0,0.06)" : "none",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {ossUi.editionCloudLabel.replace(/\s*[(（].*?[)）]\s*/g, "")}
              </button>
              <button
                type="button"
                data-docs-edition="oss"
                onClick={() => switchEdition("oss")}
                title={ossUi.editionOssLabel}
                style={{
                  padding: "6px 8px",
                  borderRadius: 9,
                  border: "none",
                  cursor: "pointer",
                  fontSize: 11.5,
                  fontWeight: isOssEdition ? 700 : 600,
                  background: isOssEdition ? "#ffffff" : "transparent",
                  color: isOssEdition ? "var(--brand, #5b6f00)" : "var(--muted, #72726e)",
                  boxShadow: isOssEdition ? "0 1px 3px rgba(0,0,0,0.06)" : "none",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {ossUi.editionOssLabel.replace(/\s*[(（].*?[)）]\s*/g, "")}
              </button>
            </div>
            {localizedCategories.map((cat) => {
              const items = localizedCatalog.filter((g) => g.category === cat.id);
              return (
                <div key={cat.id} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <div className="of-nav-label" style={{ padding: "4px 10px 3px" }}>
                    {cat.label}
                  </div>
                  {items.map((g) => {
                    const Icon = GUIDE_ICONS[g.id] ?? BookOpen;
                    const isActive = cur.id === g.id;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        data-docs-guide={g.id}
                        className={`of-nav-item ${isActive ? "active" : ""}`}
                        onClick={() => onSelectGuide(g.id)}
                        style={{ padding: "7px 10px", fontSize: 13 }}
                      >
                        <Icon size={14} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {g.shortTitle}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}

            <div
              style={{
                borderTop: "1px dashed var(--border, rgba(71,67,42,0.22))",
                paddingTop: 10,
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div className="of-nav-label" style={{ padding: "2px 10px" }}>
                {ui.aiSpecsHeading}
              </div>
              <a href={llmsTxtHref} target="_blank" rel="noreferrer" className="of-nav-item" style={{ padding: "6px 10px", fontSize: 12.5 }}>
                <Bot size={13} /> llms.txt <ExternalLink size={11} style={{ marginInlineStart: "auto" }} />
              </a>
              <a href={`${cleanPrefix}/.well-known/agent-skills/index.json`.replace(/^\/docs\/\.well-known/, "/.well-known")} target="_blank" rel="noreferrer" className="of-nav-item" style={{ padding: "6px 10px", fontSize: 12.5 }}>
                <Sparkles size={13} /> SKILL.md Index <ExternalLink size={11} style={{ marginInlineStart: "auto" }} />
              </a>
              <a href={llmsFullHref} target="_blank" rel="noreferrer" className="of-nav-item" style={{ padding: "6px 10px", fontSize: 12.5 }}>
                <FileText size={13} /> llms-full.txt <ExternalLink size={11} style={{ marginInlineStart: "auto" }} />
              </a>
              <a href={openapiHref} target="_blank" rel="noreferrer" className="of-nav-item" style={{ padding: "6px 10px", fontSize: 12.5 }}>
                <FileCode2 size={13} /> openapi.json <ExternalLink size={11} style={{ marginInlineStart: "auto" }} />
              </a>
            </div>
          </aside>

          {/* Center Article Window */}
          <main id="main" tabIndex={-1} className="of-macos-window of-stack" style={{ gap: 22 }}>
            {/* Top Window Bar: Traffic Lights + Breadcrumb + AI Copy Markdown */}
            <div className="of-row" style={{ justifyContent: "space-between", gap: 10 }}>
              <div className="of-row" style={{ gap: 10 }}>
                <div className="of-traffic-lights" style={{ marginBottom: 0 }}>
                  <span className="of-traffic-dot red" />
                  <span className="of-traffic-dot yellow" />
                  <span className="of-traffic-dot green" />
                </div>
                <span className="of-muted" style={{ fontSize: 12.5 }}>
                  {cur.categoryLabel} / <strong>{cur.shortTitle}</strong> · {cur.readingMinutes} {ui.minReadSuffix}
                </span>
              </div>

              <div className="of-row" style={{ gap: 6 }}>
                {cur.id !== "quickstart" && cur.id !== "ai" && cur.id !== "oss-quickstart" && cur.id !== "oss-mcp-ai" && (
                  <button
                    type="button"
                    className={`of-btn of-btn-sm ${showAiPromptDrawer ? "of-btn-primary" : ""}`}
                    onClick={() => setShowAiPromptDrawer((v) => !v)}
                  >
                    <Bot size={13} /> {ui.aiSetupButton}
                  </button>
                )}
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  onClick={() => setShowKeyCustomizer((v) => !v)}
                  title="Inject your own publishable key & custom tracking domain into snippets"
                >
                  <SlidersHorizontal size={13} /> {ui.customizeKeys}
                </button>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  data-testid="docs-copy-markdown"
                  onClick={() =>
                    triggerCopy(
                      "page-md",
                      isOssEdition
                        ? renderOssDocGuideMarkdown(cur.id, interpolationCtx, locale)
                        : renderDocGuideMarkdown(cur.id as DocGuideId, interpolationCtx, locale),
                    )
                  }
                >
                  {copiedKey === "page-md" ? <Check size={13} /> : <Copy size={13} />}
                  {copiedKey === "page-md" ? ui.copiedForLlm : ui.copyMarkdown}
                </button>
                <a href={currentMdHref} target="_blank" rel="noreferrer" className="of-btn of-btn-sm">
                  .md <ExternalLink size={11} />
                </a>
                {/* Ask an assistant about this page: it opens with a prompt pointing at the Markdown. */}
                <a href={`https://claude.ai/new?q=${encodeURIComponent(askAiPrompt)}`} target="_blank" rel="noreferrer noopener" className="of-btn of-btn-sm" data-testid="docs-open-claude">
                  {ui.openInClaude} <ExternalLink size={11} />
                </a>
                <a href={`https://chatgpt.com/?hints=search&q=${encodeURIComponent(askAiPrompt)}`} target="_blank" rel="noreferrer noopener" className="of-btn of-btn-sm" data-testid="docs-open-chatgpt">
                  {ui.openInChatGpt} <ExternalLink size={11} />
                </a>
              </div>
            </div>

            {/* Optional Dynamic Key & Domain Snippet Customizer */}
            {showKeyCustomizer && (
              <div
                className="of-card of-card-white"
                style={{ padding: "14px 16px", border: "1px dashed var(--brand, #5b6f00)" }}
              >
                <div className="of-grid-2" style={{ gap: 12 }}>
                  <label className="of-field">
                    <span className="of-label">Your Publishable Key (live-updates all snippets)</span>
                    <input
                      className="of-input of-mono"
                      placeholder="of_pk_live_..."
                      value={customPk}
                      onChange={(e) => setCustomPk(readTargetValue(e))}
                    />
                  </label>
                  <label className="of-field">
                    <span className="of-label">Tracking Origin / Custom CNAME</span>
                    <input
                      className="of-input of-mono"
                      placeholder={defaultTrackingOrigin}
                      value={customTrackingOrigin}
                      onChange={(e) => setCustomTrackingOrigin(readTargetValue(e))}
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Article Header */}
            <header style={{ borderBottom: "1px solid var(--border, rgba(71,67,42,0.16))", paddingBottom: 16 }}>
              {isDocsHome ? (
                <h2 style={{ margin: "0 0 8px", fontSize: "clamp(26px, 3vw, 36px)" }}>{cur.title}</h2>
              ) : (
                <h1 style={{ margin: "0 0 8px", fontSize: "clamp(26px, 3vw, 36px)" }}>{cur.title}</h1>
              )}
              <p style={{ margin: 0, color: "var(--text-secondary, #4e4d4b)", fontSize: 15.5, lineHeight: 1.6 }}>
                {renderInlineFormatted(interpolateDocTokens(cur.summary, interpolationCtx))}
              </p>
            </header>

            {/* 1-Click Stack-Aware / Self-Host DevOps AI Agent Setup Prompt Builder */}
            {isOssEdition
              ? (cur.id === "oss-quickstart" ||
                  cur.id === "oss-cloudflare-deploy" ||
                  cur.id === "oss-mcp-ai" ||
                  showAiPromptDrawer) && (
                  <InteractiveOssAiSetupPromptCard
                    ctx={interpolationCtx}
                    ui={ui}
                    ossUi={ossUi}
                    copiedKey={copiedKey}
                    onCopy={triggerCopy}
                  />
                )
              : (cur.id === "quickstart" || cur.id === "ai" || showAiPromptDrawer) && (
                  <InteractiveAiSetupPromptCard
                    ctx={interpolationCtx}
                    ui={ui}
                    copiedKey={copiedKey}
                    onCopy={triggerCopy}
                  />
                )}

            {/* Callout Banners */}
            {cur.callouts?.map((c, idx) => {
              const pal = calloutPalette(c.kind, ui);
              return (
                <div
                  key={idx}
                  style={{
                    background: pal.bg,
                    border: `1px solid ${pal.border}`,
                    borderRadius: 16,
                    padding: "14px 18px",
                  }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: "0.04em",
                      color: pal.accent,
                      marginBottom: 4,
                    }}
                  >
                    {pal.badge} · {c.title}
                  </div>
                  <div style={{ fontSize: 13.8, lineHeight: 1.6, color: "var(--text, #292929)" }}>
                    {renderInlineFormatted(interpolateDocTokens(c.body, interpolationCtx))}
                  </div>
                </div>
              );
            })}

            {/* Rich Guide Sections */}
            {cur.sections.map((sec) => {
              const tabs = sec.codeTabs ?? [];
              const matchedTabIdx = tabs.findIndex(
                (t) => t.label === preferredCodeLang || t.lang === preferredCodeLang,
              );
              const activeTabIdx = matchedTabIdx >= 0 ? matchedTabIdx : 0;
              const activeCodeTab = tabs[activeTabIdx];

              return (
                <section key={sec.id} id={sec.id} className="of-stack" style={{ gap: 12, scrollMarginTop: 96 }}>
                  {/* Guide title is H2 on the docs home (under the hero H1) and H1 elsewhere: keep sections one level below. */}
                  {isDocsHome ? (
                    <h3 style={{ margin: "4px 0 0", fontSize: 22 }}>{sec.heading}</h3>
                  ) : (
                    <h2 style={{ margin: "4px 0 0", fontSize: 22 }}>{sec.heading}</h2>
                  )}

                  {sec.paragraphs.map((p, idx) => (
                    <p
                      key={idx}
                      style={{
                        margin: 0,
                        color: "var(--text-secondary, #4e4d4b)",
                        fontSize: 14.8,
                        lineHeight: 1.68,
                      }}
                    >
                      {renderInlineFormatted(interpolateDocTokens(p, interpolationCtx))}
                    </p>
                  ))}

                  {sec.steps && sec.steps.length > 0 && (
                    <ol
                      style={{
                        margin: 0,
                        paddingInlineStart: 22,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        color: "var(--text, #292929)",
                        fontSize: 14.5,
                        lineHeight: 1.6,
                      }}
                    >
                      {sec.steps.map((st, idx) => (
                        <li key={idx}>{renderInlineFormatted(interpolateDocTokens(st, interpolationCtx))}</li>
                      ))}
                    </ol>
                  )}

                  {sec.bullets && sec.bullets.length > 0 && (
                    <ul
                      style={{
                        margin: 0,
                        paddingInlineStart: 20,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        color: "var(--text, #292929)",
                        fontSize: 14.5,
                        lineHeight: 1.6,
                      }}
                    >
                      {sec.bullets.map((b, idx) => (
                        <li key={idx}>{renderInlineFormatted(interpolateDocTokens(b, interpolationCtx))}</li>
                      ))}
                    </ul>
                  )}

                  {sec.table && (
                    <div className="of-table-wrap">
                      <table className="of-table">
                        <thead>
                          <tr>
                            {sec.table.headers.map((h, i) => (
                              <th key={i}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {sec.table.rows.map((row, rIdx) => {
                            // Error-code rows are link targets (`/errors#invalid_api_key`): the row takes the first
                            // code as its id and each further code in the cell gets its own anchor.
                            const anchors = docTableRowAnchors(sec.table!, row);
                            return (
                              <tr key={rIdx} id={anchors[0]} style={anchors.length ? { scrollMarginTop: 96 } : undefined}>
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx}>
                                    {cIdx === sec.table!.anchorColumn &&
                                      anchors.slice(1).map((a) => <span key={a} id={a} style={{ scrollMarginTop: 96 }} />)}
                                    {renderInlineFormatted(interpolateDocTokens(cell, interpolationCtx))}
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {activeCodeTab && (
                    <div
                      style={{
                        borderRadius: 16,
                        overflow: "hidden",
                        border: "1px solid #363635",
                        background: "#212120",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "8px 12px",
                          background: "#191918",
                          borderBottom: "1px solid #323230",
                          flexWrap: "wrap",
                        }}
                      >
                        <div className="of-row" style={{ gap: 4 }}>
                          {tabs.map((tab, tIdx) => {
                            const selected = tIdx === activeTabIdx;
                            return (
                              <button
                                key={tab.label}
                                type="button"
                                onClick={() => handleSelectCodeTab(tab.label)}
                                style={{
                                  padding: "4px 10px",
                                  borderRadius: 999,
                                  border: "none",
                                  cursor: "pointer",
                                  fontSize: 12,
                                  fontWeight: selected ? 600 : 500,
                                  background: selected ? "#d1e043" : "transparent",
                                  color: selected ? "#212120" : "#b8b8b2",
                                }}
                              >
                                {tab.label}
                              </button>
                            );
                          })}
                        </div>
                        <div className="of-row" style={{ gap: 8 }}>
                          {activeCodeTab.filename && (
                            <span style={{ fontSize: 11.5, color: "#8e8e88", fontFamily: "var(--font-mono)" }}>
                              {activeCodeTab.filename}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              triggerCopy(
                                `${sec.id}-${activeTabIdx}`,
                                interpolateDocTokens(activeCodeTab.code, interpolationCtx),
                              )
                            }
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                              padding: "4px 10px",
                              borderRadius: 999,
                              border: "1px solid #454543",
                              background: "#2a2a28",
                              color: "#fcfcf8",
                              fontSize: 11.5,
                              cursor: "pointer",
                            }}
                          >
                            {copiedKey === `${sec.id}-${activeTabIdx}` ? <Check size={12} /> : <Copy size={12} />}
                            {copiedKey === `${sec.id}-${activeTabIdx}` ? ui.copiedBtn : ui.copyBtn}
                          </button>
                        </div>
                      </div>
                      <pre
                        className="of-code"
                        style={{
                          border: "none",
                          borderRadius: 0,
                          margin: 0,
                        }}
                      >
                        {interpolateDocTokens(activeCodeTab.code, interpolationCtx)}
                      </pre>
                    </div>
                  )}
                </section>
              );
            })}

            {/* Embedded Interactive Net-Basis Calculator on Attribution / Mobile / Ledger guides */}
            {(cur.id === "architecture" || cur.id === "mobile" || cur.id === "ledger-payouts") && (
              <InteractiveNetBasisWidget title={ui.simulatorTitle} />
            )}

            {/* Embedded Interactive OpenAPI 3.1 Playground on API Reference & Quickstart */}
            {(cur.id === "api-reference" || cur.id === "quickstart") && (
              <InteractiveApiPlayground ctx={interpolationCtx} openapiHref={openapiHref} title={ui.playgroundTitle} />
            )}

            {/* Previous / Next Guide Pagination + Feedback */}
            <footer
              style={{
                borderTop: "1px dashed var(--border, rgba(71,67,42,0.24))",
                paddingTop: 20,
                marginTop: 8,
                display: "flex",
                flexDirection: "column",
                gap: 16,
              }}
            >
              <div className="of-row" style={{ justifyContent: "space-between", gap: 12 }}>
                <span className="of-muted" style={{ fontSize: 13 }}>
                  {ui.helpfulQuestion}
                </span>
                <div className="of-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className={`of-btn of-btn-sm ${feedbackVote === "up" ? "of-btn-primary" : ""}`}
                    onClick={() => setFeedbackVote("up")}
                  >
                    <ThumbsUp size={13} /> {ui.yes}
                  </button>
                  <button
                    type="button"
                    className={`of-btn of-btn-sm ${feedbackVote === "down" ? "of-btn-dark" : ""}`}
                    onClick={() => setFeedbackVote("down")}
                  >
                    <ThumbsDown size={13} /> {ui.needsDetail}
                  </button>
                  {feedbackVote && (
                    <span className="of-badge of-badge-ok">{ui.thanksFeedback}</span>
                  )}
                </div>
              </div>

              <div className="of-grid-2" style={{ gap: 12 }}>
                {prevGuide ? (
                  <button
                    type="button"
                    className="of-card of-card-white"
                    onClick={() => onSelectGuide(prevGuide.id)}
                    style={{ textAlign: "start", cursor: "pointer", padding: "14px 18px" }}
                  >
                    <div className="of-muted" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 5 }}>
                      <ArrowLeft size={12} className="of-rtl-flip" /> {ui.previous}
                    </div>
                    <div style={{ fontWeight: 600, marginTop: 4 }}>{prevGuide.title}</div>
                  </button>
                ) : (
                  <div />
                )}
                {nextGuide ? (
                  <button
                    type="button"
                    className="of-card of-card-white"
                    onClick={() => onSelectGuide(nextGuide.id)}
                    style={{ textAlign: "end", cursor: "pointer", padding: "14px 18px" }}
                  >
                    <div
                      className="of-muted"
                      style={{ fontSize: 12, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 5 }}
                    >
                      {ui.next} <ArrowRight size={12} className="of-rtl-flip" />
                    </div>
                    <div style={{ fontWeight: 600, marginTop: 4 }}>{nextGuide.title}</div>
                  </button>
                ) : (
                  <div />
                )}
              </div>
            </footer>
          </main>

          {/* Right Sticky "On This Page" TOC */}
          <aside
            className="of-docs-toc of-card of-stack"
            style={{
              gap: 8,
              padding: "14px 14px",
              position: "sticky",
              top: 84,
            }}
          >
            <div className="of-nav-label" style={{ padding: 0 }}>
              {ui.onThisPage}
            </div>
            {cur.sections.map((sec) => (
              <a
                key={sec.id}
                href={`#${sec.id}`}
                style={{
                  fontSize: 12.5,
                  color: "var(--text-secondary, #4e4d4b)",
                  lineHeight: 1.4,
                  padding: "3px 0",
                }}
              >
                {sec.heading}
              </a>
            ))}
            {(cur.id === "architecture" || cur.id === "mobile" || cur.id === "ledger-payouts") && (
              <span className="of-badge of-badge-ok" style={{ marginTop: 4 }}>
                + Net-Basis Simulator
              </span>
            )}
            {(cur.id === "api-reference" || cur.id === "quickstart") && (
              <span className="of-badge of-badge-brand" style={{ marginTop: 4 }}>
                + Live API Playground
              </span>
            )}
          </aside>
        </div>
      </div>

      {/* Responsive CSS rule for <1120px right-TOC collapse and <768px mobile single-column layout */}
      <style>{`
        @media (max-width: 1120px) {
          .of-docs-grid {
            grid-template-columns: 240px minmax(0, 1fr) !important;
          }
          .of-docs-toc {
            display: none !important;
          }
        }
        @media (max-width: 768px) {
          .of-docs-grid {
            grid-template-columns: minmax(0, 1fr) !important;
            gap: 16px !important;
          }
          .of-docs-sidebar {
            position: static !important;
            max-height: none !important;
            overflow-y: visible !important;
          }
        }
      `}</style>

      {/* Instant Cmd+K / Ctrl+K Full-Text Search Modal */}
      {searchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Search OpenFiliate Documentation"
          data-testid="docs-search-modal"
          onClick={() => setSearchOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            background: "rgba(25, 25, 24, 0.48)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "center",
            padding: "80px 16px 24px",
          }}
        >
          <div
            className="of-card of-card-white"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 640,
              padding: 16,
              borderRadius: 22,
              boxShadow: "0 24px 64px rgba(0,0,0,0.24)",
            }}
          >
            <div className="of-row" style={{ gap: 10, borderBottom: "1px solid var(--border)", paddingBottom: 12 }}>
              <Search size={17} />
              <input
                ref={searchInputRef}
                className="of-input"
                placeholder={ui.searchModalPlaceholder}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(readTargetValue(e));
                  setSearchSelectedIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSearchSelectedIdx((i) => Math.min(searchHits.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSearchSelectedIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && searchHits[searchSelectedIdx]) {
                    e.preventDefault();
                    const hit = searchHits[searchSelectedIdx]!;
                    if (hit.targetEdition !== activeEdition && !edition) {
                      setInternalEdition(hit.targetEdition);
                    }
                    onSelectGuide(hit.guideId, hit.sectionId, hit.targetEdition);
                    setSearchOpen(false);
                  }
                }}
                style={{ border: "none", boxShadow: "none", padding: "4px 2px", fontSize: 15 }}
              />
              <button type="button" className="of-btn of-btn-sm" onClick={() => setSearchOpen(false)}>
                <X size={14} /> Esc
              </button>
            </div>

            <div
              style={{
                maxHeight: 380,
                overflowY: "auto",
                marginTop: 10,
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              {searchHits.length === 0 ? (
                <div className="of-muted" style={{ padding: "24px 8px", textAlign: "center" }}>
                  {ui.noSearchResultsPrefix} &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                searchHits.map((hit, idx) => (
                  <button
                    key={`${hit.guideId}-${hit.sectionId ?? "root"}-${idx}`}
                    type="button"
                    onClick={() => {
                      if (hit.targetEdition !== activeEdition && !edition) {
                        setInternalEdition(hit.targetEdition);
                      }
                      onSelectGuide(hit.guideId, hit.sectionId, hit.targetEdition);
                      setSearchOpen(false);
                    }}
                    style={{
                      textAlign: "start",
                      padding: "10px 12px",
                      borderRadius: 12,
                      border: "1px solid transparent",
                      background: idx === searchSelectedIdx ? "var(--brand-tint, #f2f6e1)" : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <div className="of-row" style={{ justifyContent: "space-between", gap: 8 }}>
                      <strong style={{ fontSize: 13.8 }}>
                        {hit.guideTitle}
                        {hit.sectionHeading ? ` — ${hit.sectionHeading}` : ""}
                      </strong>
                      <span className="of-badge" style={{ fontSize: 10.5 }}>
                        {hit.categoryLabel}
                      </span>
                    </div>
                    <div className="of-muted" style={{ fontSize: 12.5, marginTop: 3 }}>
                      {hit.snippet}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
