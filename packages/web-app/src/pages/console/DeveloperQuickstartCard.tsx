import React from "react";
import { Bot, Code2, Copy, ExternalLink, Terminal } from "lucide-react";
import { buildAgentSetupPrompt } from "@openfiliate/ui";
import { useI18n } from "../../lib/i18n";
import { useCopyText, type ConsoleNotify } from "./ConsoleShared";

const MCP_SERVER_NAME = "openfiliate";

/**
 * MCP client setup for a self-hosted instance. Self-hosting has no OAuth sign-in server, so clients
 * send a secret key; the snippets read it from the OPENFILIATE_SECRET_KEY environment variable
 * instead of embedding it.
 */
export function buildSelfHostMcpSetup(mcpUrl: string) {
  return {
    claudeCode: `claude mcp add --transport http ${MCP_SERVER_NAME} ${mcpUrl} --header "Authorization: Bearer $OPENFILIATE_SECRET_KEY"`,
    json: JSON.stringify(
      { mcpServers: { [MCP_SERVER_NAME]: { url: mcpUrl, headers: { Authorization: "Bearer ${OPENFILIATE_SECRET_KEY}" } } } },
      null,
      2,
    ),
  };
}

export function buildSelfHostCliLogin(origin: string) {
  // Self-hosted instances sign in with a secret key read from stdin (no OAuth server).
  return `npx @openfiliate/cli@latest login --url ${origin} --api-key -`;
}

function CopyRow({ value, label, copy }: { value: string; label: string; copy: (text: string) => Promise<boolean> }) {
  const { t } = useI18n();
  return (
    <div className="ofs-secret" style={{ alignItems: "flex-start" }}>
      <code className="of-mono" style={{ wordBreak: "break-all", whiteSpace: "pre-wrap" }}>
        {value}
      </code>
      <button type="button" className="of-btn of-btn-sm" aria-label={t("devQuickstart.copyAria", { item: label }, "Copy {{item}}")} onClick={() => void copy(value)}>
        <Copy size={11} aria-hidden /> {t("devQuickstart.copy", undefined, "Copy")}
      </button>
    </div>
  );
}

/** Settings → Developers: endpoints, CLI, MCP setup and a first API call for this instance. */
export function DeveloperQuickstartCard({ envMode, notify }: { envMode: string; notify: ConsoleNotify }) {
  const { t } = useI18n();
  const copyText = useCopyText(notify);
  const copy = (text: string) => copyText(text, t("devQuickstart.copied", undefined, "Copied."));
  const origin = (typeof window !== "undefined" ? window.location.origin : "").replace(/\/+$/, "");
  const apiBase = `${origin}/v1`;
  const mcpUrl = `${origin}/v1/mcp`;
  const mcp = buildSelfHostMcpSetup(mcpUrl);
  const isTest = envMode === "test";
  const whoamiCurl = `curl ${apiBase}/whoami \\\n  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY"`;

  return (
    <section className="of-card of-stack" style={{ gap: 12 }} data-testid="developer-quickstart" aria-labelledby="of-dev-quickstart-title">
      <h3 className="of-card-title" id="of-dev-quickstart-title" style={{ margin: 0 }}>
        <Code2 size={16} aria-hidden /> {t("devQuickstart.title", undefined, "Developer quickstart")}
      </h3>
      <p className="ofs-desc">{t("devQuickstart.desc", undefined, "Everything you need to connect your code, the CLI or an AI coding agent to this instance.")}</p>
      <p className="ofs-desc" role="note" data-testid="developer-quickstart-mode">
        {isTest
          ? t("devQuickstart.modeTest", undefined, "Test mode: keys, data and webhooks here are for testing only. Nobody is charged or paid.")
          : t("devQuickstart.modeLive", undefined, "Live mode. To try things safely first, switch to Test in the top bar; test keys start with of_sk_test_.")}
      </p>

      <div className="of-stack" style={{ gap: 6 }}>
        <span className="of-label">{t("devQuickstart.apiBase", undefined, "API base URL")}</span>
        <CopyRow value={apiBase} label={t("devQuickstart.apiBase", undefined, "API base URL")} copy={copy} />
        <span className="of-label">{t("devQuickstart.mcpUrl", undefined, "MCP server")}</span>
        <CopyRow value={mcpUrl} label={t("devQuickstart.mcpUrl", undefined, "MCP server")} copy={copy} />
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <a className="of-btn of-btn-sm" href={`${origin}/openapi.json`} target="_blank" rel="noreferrer">
            <ExternalLink size={11} aria-hidden /> {t("devQuickstart.openapi", undefined, "OpenAPI spec")}
          </a>
          <a className="of-btn of-btn-sm" href="https://docs.openfiliate.com/api-reference" target="_blank" rel="noreferrer">
            <ExternalLink size={11} aria-hidden /> {t("devQuickstart.docsLink", undefined, "API reference")}
          </a>
        </div>
      </div>

      <div className="of-stack" style={{ gap: 6 }}>
        <h4 style={{ margin: 0, fontSize: 13 }}>
          <Terminal size={13} aria-hidden /> {t("devQuickstart.cliTitle", undefined, "Command line")}
        </h4>
        <CopyRow value={buildSelfHostCliLogin(origin)} label={t("devQuickstart.cliTitle", undefined, "Command line")} copy={copy} />
      </div>

      <div className="of-stack" style={{ gap: 6 }}>
        <h4 style={{ margin: 0, fontSize: 13 }}>
          <Bot size={13} aria-hidden /> {t("devQuickstart.promptTitle", undefined, "Set up with your AI agent")}
        </h4>
        <p className="ofs-desc" style={{ margin: 0 }}>
          {t("devQuickstart.promptDesc", undefined, "Paste this prompt into your coding agent. It adds tracking to your project and records a test order.")}
        </p>
        <CopyRow value={buildAgentSetupPrompt("code", { apiOrigin: origin })} label={t("devQuickstart.promptTitle", undefined, "Set up with your AI agent")} copy={copy} />
      </div>

      <div className="of-stack" style={{ gap: 6 }}>
        <h4 style={{ margin: 0, fontSize: 13 }}>
          <Bot size={13} aria-hidden /> {t("devQuickstart.agentsTitle", undefined, "AI coding agents (MCP)")}
        </h4>
        <p className="ofs-desc" style={{ margin: 0 }}>
          {t("devQuickstart.agentsDescKey", undefined, "Create a secret key below and set it as OPENFILIATE_SECRET_KEY where your agent runs, then add the server:")}
        </p>
        <span className="of-label">{t("devQuickstart.claudeCode", undefined, "Claude Code")}</span>
        <CopyRow value={mcp.claudeCode} label={t("devQuickstart.claudeCode", undefined, "Claude Code")} copy={copy} />
        <details className="ofs-advanced">
          <summary>{t("devQuickstart.otherClients", undefined, "Other clients (JSON)")}</summary>
          <CopyRow value={mcp.json} label={t("devQuickstart.otherClients", undefined, "Other clients (JSON)")} copy={copy} />
        </details>
      </div>

      <div className="of-stack" style={{ gap: 6 }}>
        <h4 style={{ margin: 0, fontSize: 13 }}>{t("devQuickstart.serverTitle", undefined, "Call the API from your server")}</h4>
        <p className="ofs-desc" style={{ margin: 0 }}>
          {t(
            "devQuickstart.serverDesc",
            undefined,
            "Create a secret key below, store it as OPENFILIATE_SECRET_KEY on your server (never in browser code), then check it works:",
          )}
        </p>
        <CopyRow value={whoamiCurl} label={t("devQuickstart.serverTitle", undefined, "Call the API from your server")} copy={copy} />
      </div>
    </section>
  );
}
