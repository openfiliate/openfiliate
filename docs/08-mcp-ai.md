---
title: "MCP Server, OpenAPI and AI Tools"
edition: "open-source-self-hosted"
category: "Day-2 Ops, Payouts & AI"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/mcp-ai"
markdown_url: "https://docs.openfiliate.com/oss/mcp-ai.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# MCP Server, OpenAPI and AI Tools

> **What you'll do:** connect AI assistants and the `openfiliate` CLI to your instance, and find the machine-readable specs it serves.
> **You need:** a deployed instance and a scoped secret API key (start with a **test** key).

## What your instance serves

| Path | What it is |
| --- | --- |
| `/v1/mcp` (also `/mcp`) | Streamable HTTP MCP server: 26 tools (programs, partners, sales, ledger audit, coupons, fraud queue, payouts preview, messages, contests, integration status, docs search and more), `skill://` resources and an interactive program summary view. Speaks MCP `2026-07-28` (stateless; clients start with `server/discover`) and, after `initialize`, `2025-11-25`, `2025-06-18` and `2025-03-26`. A call the key isn't allowed to make gets 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"`. |
| `/portal/mcp` | The partner MCP server (affiliates and creators acting as themselves; partner tokens only). |
| `/v1/mcp/server-card`, `/portal/mcp/server-card` | MCP server cards (SEP-2127): name, version, address and protocol versions, readable before connecting. Your instance names its servers after its own hostname (`affiliates.example.com` → `com.example.affiliates/openfiliate`). |
| `/.well-known/ai-catalog.json` | Lists both server cards, for clients that discover MCP servers by domain. |
| `/openapi.json` | OpenAPI 3.1 spec with your instance's address filled in. |
| `/docs/llms.txt`, `/docs/llms-full.txt` | Product docs index and full text for language models. |
| `/docs/oss/llms.txt`, `/docs/oss/llms-full.txt` | The self-hosting docs (this guide set) in the same format. |
| `/.well-known/agent-skills/index.json` | The agent skills, for coding agents to install. |

```bash
curl -s https://affiliates.example.com/openapi.json | jq .info
curl -s https://affiliates.example.com/docs/oss/llms.txt
```

## Authentication

Self-hosted instances have no OAuth sign-in, so MCP clients and the CLI send a secret key. Create a dedicated key in the console with only the scopes it needs, for example `programs:read`, `affiliates:read`, `conversions:read` and `ledger:read` for read-only use. Write tools (approving partners, minting coupons, bonuses) need write scopes; grant them only when you want the assistant to act.

## Connect an AI assistant

**Recommended: the CLI bridge.** After signing in with the CLI (next section), run:

```bash
npx @openfiliate/cli@latest mcp install              # asks which client
npx @openfiliate/cli@latest mcp install --client claude-code
```

Clients: `claude-code`, `claude-desktop`, `cursor`, `vscode`, `windsurf`, `codex`. For an API-key sign-in it configures a local bridge (`openfiliate mcp stdio`) that uses your stored credentials, so no key is written into the client's config file.

**Direct HTTP (Claude Code).** This stores the key in Claude Code's MCP config:

```bash
claude mcp add --transport http openfiliate-selfhost https://affiliates.example.com/v1/mcp \
  --header "Authorization: Bearer of_sk_test_your_test_secret_key"
```

## Use the CLI with your instance

The `openfiliate` CLI (npm package [`@openfiliate/cli`](https://www.npmjs.com/package/@openfiliate/cli)) works with OpenFiliate Cloud by default. Add `--url` when you sign in and every later command uses your instance. In CI, set `OPENFILIATE_API_URL` and `OPENFILIATE_API_KEY` from your secret store instead of signing in.

1. Sign in with a test key. `--api-key -` reads it from standard input, so it stays out of your shell history:

   ```bash
   npx @openfiliate/cli@latest login --url https://affiliates.example.com --api-key -
   ```

2. Set up your app. `init` detects your framework, writes test keys to your env file and adds an OpenFiliate block to `AGENTS.md`:

   ```bash
   npx @openfiliate/cli@latest init
   ```

3. Check it, then record a test sale end to end:

   ```bash
   npx @openfiliate/cli@latest doctor
   npx @openfiliate/cli@latest test conversion
   ```

4. Connect assistants and install the agent skills (into `.claude/skills` or `.agents/skills`):

   ```bash
   npx @openfiliate/cli@latest mcp install
   npx @openfiliate/cli@latest skills install
   ```

5. Go live only when the test sale works. Keep live keys in your production secret store, never in the repository.

The CLI stores credentials in `~/.config/openfiliate/config.json` (mode `0600`). Full command list: [`cli/openfiliate/README.md`](../cli/openfiliate/README.md).

## Next

- [SDKs and webhooks](./06-webhooks-sdks.md)
- [Environment and security](./05-env-security.md): API key scopes.
