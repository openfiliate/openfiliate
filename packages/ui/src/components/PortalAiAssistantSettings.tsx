import React, { useEffect, useState } from "react";
import { copyToClipboard } from "./clipboard.js";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
type AssistantConnection = { id: string; name?: string; write: boolean; createdAt: number; lastUsedAt: number | null };

const SERVER_NAME = "openfiliate-partner";

/**
 * One-click install links for the partner MCP server. `token` (self-hosted installs) is sent as a
 * header; without it the assistant signs in with OAuth when it first connects.
 */
export function buildPartnerMcpInstallTargets(mcpUrl: string, token?: string | null) {
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  const cursorJson = JSON.stringify({ url: mcpUrl, ...(headers ? { headers } : {}) });
  const cursorConfig = typeof btoa === "function" ? btoa(cursorJson) : "";
  return {
    cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${encodeURIComponent(cursorConfig)}`,
    vscode: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER_NAME, type: "http", url: mcpUrl, ...(headers ? { headers } : {}) }))}`,
    claudeCode: token
      ? `claude mcp add --transport http ${SERVER_NAME} ${mcpUrl} --header "Authorization: Bearer ${token}"`
      : `claude mcp add --transport http ${SERVER_NAME} ${mcpUrl}`,
  };
}

/**
 * Partner portal: "Connect your AI assistant". Shows the partner MCP server URL with one-click
 * Cursor / VS Code installs and the Claude Code command. `signIn: "oauth"` (OpenFiliate Cloud): the
 * assistant signs in with the partner's account. `signIn: "token"` (self-hosted): the partner creates
 * a 30-day token (read-only or read & write) that is put into the install links.
 */
export function PortalAiAssistantSettings({
  t,
  apiFetch,
  notify,
  mcpUrl,
  signIn,
  formatDate,
}: {
  t: T;
  apiFetch: ApiFetch;
  notify: (msg: string, kind?: "info" | "error") => void;
  mcpUrl: string;
  signIn: "oauth" | "token";
  formatDate: (ms: number) => string;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [access, setAccess] = useState<"read" | "write">("write");
  const [busy, setBusy] = useState(false);
  const [connections, setConnections] = useState<AssistantConnection[] | null>(null);
  const needsToken = signIn === "token";
  const targets = buildPartnerMcpInstallTargets(mcpUrl, needsToken ? token : null);
  const ready = !needsToken || Boolean(token);

  // Connected assistants: self-hosted tokens (`/portal/api/mcp-tokens`), or on Cloud the partner's
  // OAuth grants for this MCP server (`/control/oauth/grants`). Never the token values.
  const loadConnections = async () => {
    try {
      if (needsToken) {
        const res = await apiFetch<{ data: Array<{ id: string; access: "read" | "write"; createdAt: number; lastUsedAt: number | null }> }>("/portal/api/mcp-tokens");
        setConnections(res.data.map((r) => ({ id: r.id, write: r.access === "write", createdAt: r.createdAt, lastUsedAt: r.lastUsedAt })));
      } else {
        const res = await apiFetch<{
          data: Array<{
            id: string;
            client_id: string;
            client_name?: string | null;
            scopes_json: string;
            resource?: string | null;
            created_at: number;
            last_used_at: number | null;
          }>;
        }>("/control/oauth/grants?audience=creator");
        setConnections(
          res.data
            .filter((g) => typeof g.resource === "string" && g.resource.endsWith("/portal/mcp"))
            .map((g) => ({
              id: g.id,
              name: g.client_name || g.client_id,
              write: /portal:write|creator:write|"\*"/.test(g.scopes_json || ""),
              createdAt: g.created_at,
              lastUsedAt: g.last_used_at,
            })),
        );
      }
    } catch {
      setConnections(null);
    }
  };
  useEffect(() => {
    void loadConnections();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signIn]);

  const disconnect = async (id: string | null) => {
    if (busy) return;
    const confirmFn = (globalThis as { confirm?: (message: string) => boolean }).confirm;
    if (id === null && confirmFn && !confirmFn(t("partnerMcp.disconnectAllConfirm", undefined, "Disconnect every AI assistant? They stop working right away."))) return;
    setBusy(true);
    try {
      if (needsToken) {
        await apiFetch(id ? `/portal/api/mcp-tokens/${encodeURIComponent(id)}` : "/portal/api/mcp-tokens", { method: "DELETE" });
        if (id === null) setToken(null);
      } else {
        for (const c of id ? [{ id }] : connections ?? []) {
          await apiFetch(`/control/oauth/grants/${encodeURIComponent(c.id)}`, { method: "DELETE" });
        }
      }
      notify(t("partnerMcp.disconnected", undefined, "Disconnected."));
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("partnerMcp.disconnectFailed", undefined, "Couldn't disconnect. Try again."), "error");
    } finally {
      setBusy(false);
      await loadConnections();
    }
  };

  const copy = async (text: string) => {
    const ok = await copyToClipboard(text);
    notify(ok ? t("partnerMcp.copied", undefined, "Copied.") : t("partnerMcp.copyFailed", undefined, "Couldn't copy. Select the text and copy it yourself."), ok ? "info" : "error");
  };

  const createToken = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ data: { token: string } }>("/portal/api/mcp-token", { method: "POST", body: JSON.stringify({ access }) });
      setToken(res.data.token);
      notify(t("partnerMcp.tokenCreated", undefined, "Token created. It's shown once and is already in the install links below."));
      void loadConnections();
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("partnerMcp.tokenFailed", undefined, "Couldn't create the token. Try again."), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="of-stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }} data-testid="portal-ai-assistant">
      <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{t("partnerMcp.title", undefined, "Connect your AI assistant")}</legend>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {t(
          "partnerMcp.intro",
          undefined,
          "Ask Claude, Cursor or VS Code about your earnings, links, commissions and payouts, create links, apply to briefs and message the brand. Assistants can't change where you're paid, your tax details, two-factor sign-in, team or account.",
        )}
      </p>
      <label className="of-stack" style={{ gap: 4 }}>
        <span style={{ fontSize: 12.5 }}>{t("partnerMcp.urlLabel", undefined, "MCP server URL")}</span>
        <div className="of-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
            {mcpUrl}
          </code>
          <button type="button" className="of-btn of-btn-sm" onClick={() => void copy(mcpUrl)}>
            {t("partnerMcp.copy", undefined, "Copy")}
          </button>
        </div>
      </label>
      {needsToken ? (
        <div className="of-stack" style={{ gap: 6 }}>
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {t(
              "partnerMcp.tokenHelp",
              undefined,
              "Create a token for your assistant. It lasts 30 days and stops working when you change your password. Keep it private.",
            )}
          </p>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <label className="of-row" style={{ gap: 6, alignItems: "center", fontSize: 12.5 }}>
              <span>{t("partnerMcp.accessLabel", undefined, "Access")}</span>
              <select
                className="of-input"
                value={access}
                onChange={(e) => setAccess(String((e.target as { value?: unknown }).value) === "read" ? "read" : "write")}
              >
                <option value="write">{t("partnerMcp.accessWrite", undefined, "Read and act (links, briefs, messages, payout requests)")}</option>
                <option value="read">{t("partnerMcp.accessRead", undefined, "Read only")}</option>
              </select>
            </label>
            <button type="button" className="of-btn of-btn-sm of-btn-primary" disabled={busy} onClick={() => void createToken()}>
              {t("partnerMcp.createToken", undefined, "Create token")}
            </button>
          </div>
        </div>
      ) : (
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {t("partnerMcp.oauthHelp", undefined, "No key to copy: when your assistant first connects, it opens a sign-in page for your partner account.")}
        </p>
      )}
      {ready && (
        <div className="of-stack" style={{ gap: 6 }}>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <a className="of-btn of-btn-sm" href={targets.cursor}>
              {t("partnerMcp.addCursor", undefined, "Add to Cursor")}
            </a>
            <a className="of-btn of-btn-sm" href={targets.vscode}>
              {t("partnerMcp.addVsCode", undefined, "Add to VS Code")}
            </a>
          </div>
          <span style={{ fontSize: 12.5 }}>{t("partnerMcp.claudeCode", undefined, "Claude Code: run this in a terminal")}</span>
          <div className="of-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
              {targets.claudeCode}
            </code>
            <button type="button" className="of-btn of-btn-sm" onClick={() => void copy(targets.claudeCode)}>
              {t("partnerMcp.copy", undefined, "Copy")}
            </button>
          </div>
          <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
            {t("partnerMcp.otherClients", undefined, "Other assistants (Claude Desktop, ChatGPT, Devin): add the URL above as a remote MCP server.")}
          </p>
        </div>
      )}
      {connections && (
        <div className="of-stack" style={{ gap: 6 }} data-testid="portal-ai-assistant-connections">
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t("partnerMcp.connectedTitle", undefined, "Connected assistants")}</span>
          {connections.length === 0 ? (
            <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
              {t("partnerMcp.connectedNone", undefined, "No assistants connected yet.")}
            </p>
          ) : (
            <>
              <ul className="of-stack" style={{ gap: 4, margin: 0, padding: 0, listStyle: "none" }}>
                {connections.map((conn) => (
                  <li key={conn.id} className="of-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
                    {conn.name && <strong>{conn.name}</strong>}
                    <span>{conn.write ? t("partnerMcp.accessWriteShort", undefined, "Read and act") : t("partnerMcp.accessRead", undefined, "Read only")}</span>
                    <span className="of-muted">
                      {t("partnerMcp.connectedSince", { date: formatDate(conn.createdAt) }, `Connected ${formatDate(conn.createdAt)}`)}
                      {" · "}
                      {conn.lastUsedAt
                        ? t("partnerMcp.lastUsed", { date: formatDate(conn.lastUsedAt) }, `Last used ${formatDate(conn.lastUsedAt)}`)
                        : t("partnerMcp.neverUsed", undefined, "Not used yet")}
                    </span>
                    <button type="button" className="of-btn of-btn-sm" disabled={busy} onClick={() => void disconnect(conn.id)}>
                      {t("partnerMcp.disconnect", undefined, "Disconnect")}
                    </button>
                  </li>
                ))}
              </ul>
              <div>
                <button type="button" className="of-btn of-btn-sm of-btn-danger" disabled={busy} onClick={() => void disconnect(null)}>
                  {t("partnerMcp.disconnectAll", undefined, "Disconnect all AI assistants")}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </fieldset>
  );
}
