# MCP Registry entries

The two OpenFiliate Cloud MCP servers as listed in the official MCP Registry
(`registry.modelcontextprotocol.io`):

| File | Name | Endpoint |
| --- | --- | --- |
| `server.json` | `com.openfiliate/openfiliate` | `https://app.openfiliate.com/v1/mcp` (brands) |
| `partners.server.json` | `com.openfiliate/partners` | `https://app.openfiliate.com/portal/mcp` (affiliates and creators) |

They must match the server cards (`/v1/mcp/server-card`, `/portal/mcp/server-card`); `tests/agent-surface.test.ts`
checks it. To release a new version, bump the version in `packages/core/src/agent-skills.ts` and here, then publish with
`mcp-publisher publish mcp-registry/<file>` after `mcp-publisher login dns --domain openfiliate.com` (the namespace is
proven by a DNS TXT record on openfiliate.com; the key is held by the maintainers, not in this repository).

Self-hosted instances are not listed: their server cards name them after their own hostname.
