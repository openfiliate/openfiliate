---
title: "Self-Hosted Remote MCP Server (`/v1/mcp`), OpenAPI 3.1 & Air-Gapped AI Docs"
edition: "open-source-self-hosted"
category: "Day-2 Ops, Payouts & AI"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/mcp-ai"
markdown_url: "https://docs.openfiliate.com/oss/mcp-ai.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Self-Hosted Remote MCP Server (`/v1/mcp`), OpenAPI 3.1 & Air-Gapped AI Docs

> Every self-hosted OpenFiliate Worker ships with the full MCP v2.2 server (`2025-11-25`), OpenAPI 3.1 spec, and localized `llms.txt` / `.md` endpoints on your own origin.

## Connecting Claude Code, Cursor & Antigravity to Your Self-Hosted Worker

Unlike SaaS tools that lock AI/MCP gateways behind enterprise cloud plans, `@openfiliate/api-engine` embeds the complete 24-tool Streamable HTTP MCP v2.2 server (`POST /v1/mcp` & `/mcp`), `skill://` Skills-over-MCP resources, and SEP-1865 Program Pulse UI directly inside your self-hosted Worker.

Self-hosted instances have no OAuth sign-in, so the assistant sends a secret key in the `Authorization` header. Create a dedicated key under **Settings** → **Developers** with only the scopes it needs (for example `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`), start with a test key, and keep it out of shared config files:

### Claude Code (key from the environment) (`terminal`)

```bash
# A scoped key (start with a test key), kept in your shell or secret manager, not in a config file
export OPENFILIATE_MCP_KEY="of_sk_test_your_test_secret_key"
claude mcp add --transport http openfiliate-selfhost https://affiliates.yourdomain.com/v1/mcp \
  --header "Authorization: Bearer $OPENFILIATE_MCP_KEY"
```

### Machine Specs on Your Own Origin (`inspect-specs.sh`)

```bash
# OpenAPI 3.1 JSON tailored to your self-hosted origin
curl -s https://affiliates.yourdomain.com/openapi.json | jq .info

# LLM documentation index & raw Markdown guides served directly from your Worker
curl -s https://affiliates.yourdomain.com/docs/llms.txt
curl -s https://affiliates.yourdomain.com/docs/llms-full.txt
```

## Developer quickstart on your instance: CLI, agent skills and AGENTS.md

The `openfiliate` CLI works with your instance as well as with OpenFiliate Cloud: add `--url` with your instance's address when you sign in, and every later command uses it. Your instance has no OAuth sign-in, so sign in with a secret key (`--api-key -`); create a **test** key with only the scopes you need. The CLI stores it on your computer, outside the project.

Your instance also serves the agent skills at `https://affiliates.yourdomain.com/.well-known/agent-skills/index.json`, so coding agents can install them straight from it. In CI, set `OPENFILIATE_API_URL` and `OPENFILIATE_API_KEY` from your secret store instead of signing in.

1. Sign in: `npx @openfiliate/cli@latest login --url https://affiliates.yourdomain.com --api-key -` and paste the test key when asked (it is read from standard input, not typed into your shell history).
2. Set up the project: `npx @openfiliate/cli@latest init` writes test keys to your env file and an OpenFiliate block to `AGENTS.md`.
3. Check it: `npx @openfiliate/cli@latest doctor`, then record a test sale and send a signed test event with `npx @openfiliate/cli@latest webhooks trigger`.
4. Connect assistants and agents: `npx @openfiliate/cli@latest mcp install` adds `https://affiliates.yourdomain.com/v1/mcp` through a local bridge (`openfiliate mcp stdio`) that uses your stored sign-in, so no key is written into a config file; `npx @openfiliate/cli@latest skills install` adds the agent skills.
5. Go live only when the test sale works: move live keys into your production secret store, never into the repository.

### CLI against your instance (`terminal`)

```bash
npx @openfiliate/cli@latest login --url https://affiliates.yourdomain.com --api-key -   # reads the test key from stdin
npx @openfiliate/cli@latest init
npx @openfiliate/cli@latest doctor
npx @openfiliate/cli@latest webhooks trigger
npx @openfiliate/cli@latest mcp install
npx @openfiliate/cli@latest skills install   # or: npx skills add https://affiliates.yourdomain.com
```
