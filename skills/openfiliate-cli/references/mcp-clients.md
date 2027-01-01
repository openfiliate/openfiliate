# OpenFiliate MCP: per-client setup

`npx @openfiliate/cli@latest mcp install` writes these for you. Use this page only when the CLI is not available.

Server URL: `https://app.openfiliate.com/v1/mcp` on OpenFiliate Cloud (Streamable HTTP). Self-hosted: `https://<your-instance>/v1/mcp`.

On Cloud, every client below signs in with OAuth (PKCE, dynamic client registration): add the URL, then approve
access in the browser. Do not add an `Authorization` header for Cloud.

Self-hosted instances have no OAuth sign-in. Preferred: `openfiliate login --url <instance> --api-key -`, then
`openfiliate mcp install --client <client>`: it writes the local stdio bridge (`openfiliate mcp stdio`, using the
stored login), so no key lands in a client config file. Fallback: `Authorization: Bearer ${OPENFILIATE_MCP_KEY}`
from an environment variable holding a scoped **test** key.

| Client | Where | Config |
| --- | --- | --- |
| Claude Code | terminal | `claude mcp add --transport http openfiliate https://app.openfiliate.com/v1/mcp`, then `/mcp` to sign in |
| Claude Desktop / claude.ai | Settings → Connectors → Add custom connector (preferred) | paste the URL, then Connect. Alternative: `openfiliate mcp install --client claude-desktop --write` adds the stdio bridge to `claude_desktop_config.json` (that file only takes local servers) |
| Cursor | `~/.cursor/mcp.json` or `.cursor/mcp.json` | `{ "mcpServers": { "openfiliate": { "url": "https://app.openfiliate.com/v1/mcp" } } }` |
| VS Code (Copilot), Copilot CLI | `.mcp.json` in the project, or `~/.copilot/mcp-config.json` | `{ "mcpServers": { "openfiliate": { "type": "http", "url": "https://app.openfiliate.com/v1/mcp" } } }` |
| Antigravity (Gemini) | `.agents/mcp_config.json` or `~/.gemini/config/mcp_config.json` | `{ "mcpServers": { "openfiliate": { "serverUrl": "https://app.openfiliate.com/v1/mcp" } } }`, or `agy mcp add --type http openfiliate https://app.openfiliate.com/v1/mcp` |
| Devin (formerly Windsurf) | `.devin/mcp_config.json` or `~/.config/devin/mcp_config.json` | `{ "mcpServers": { "openfiliate": { "url": "https://app.openfiliate.com/v1/mcp" } } }`, or `devin mcp add openfiliate https://app.openfiliate.com/v1/mcp` |
| OpenCode | terminal | `opencode mcp add openfiliate --url https://app.openfiliate.com/v1/mcp`, then `opencode mcp auth openfiliate` |
| Cline | `cline_mcp_settings.json` | `{ "mcpServers": { "openfiliate": { "type": "streamableHttp", "url": "https://app.openfiliate.com/v1/mcp" } } }` |
| Kiro | `.kiro/settings/mcp.json` | `{ "mcpServers": { "openfiliate": { "url": "https://app.openfiliate.com/v1/mcp" } } }` |
| Zed | `settings.json` | `{ "context_servers": { "openfiliate": { "url": "https://app.openfiliate.com/v1/mcp" } } }` |
| Codex | `~/.codex/config.toml` | `[mcp_servers.openfiliate]` with `url = "https://app.openfiliate.com/v1/mcp"`, then `codex mcp login openfiliate` |

## Self-hosted header fallback (Claude Code)

```bash
export OPENFILIATE_MCP_KEY="of_sk_test_..."   # scoped key from your secret store, never committed
claude mcp add --transport http openfiliate https://affiliates.example.com/v1/mcp \
  --header "Authorization: Bearer $OPENFILIATE_MCP_KEY"
```

## Check the connection

Ask the assistant to call `list_programs`. `tools/list` shows only the tools your role or key scopes allow.
Revoke OAuth access under Settings → Developers → Apps with access to your workspace.
