---
name: openfiliate-cli
description: Command reference for the openfiliate CLI (npx @openfiliate/cli@latest) - login (browser OAuth), init (scaffold keys, tracking and AGENTS.md notes), doctor (verify an integration), test conversion, mcp install (add the OpenFiliate MCP server to Claude Code, Claude Desktop, Cursor, VS Code, Windsurf or Codex), skills install, and webhooks create/trigger/listen (signed test events). Use when running or scripting openfiliate commands, connecting an AI client to OpenFiliate, or checking an OpenFiliate setup.
license: ELv2
compatibility: Node.js >= 18 (npx); macOS, Linux, Windows
metadata:
  author: openfiliate
  version: "1.1.0"
  docs: "https://docs.openfiliate.com/developer-quickstart.md"
---

# Use the openfiliate CLI

Run it with `npx @openfiliate/cli@latest <command>` (no global install needed). Every command has `--help`; read it before passing flags you are unsure of, and prefer the CLI's own output over guesses. The CLI talks to OpenFiliate Cloud (`https://app.openfiliate.com`).

## Commands

| Command | What it does | When to use it |
| --- | --- | --- |
| `login` | Opens a browser to sign in with OAuth (`--device`: a page and a code to approve on any device, used automatically when no browser opens) and stores the credentials for this machine (outside the repo). `whoami` shows who is signed in. | First, before anything else. Never ask the user to paste a key into the chat instead. |
| `sandbox create` / `sandbox status` | Makes a test-only OpenFiliate Cloud workspace without an account (test keys saved to a `sandbox` profile, never printed) and prints a claim link for the person; reuses an unclaimed one unless `--fresh`. Unclaimed: no email, no public links, erased after 7 days. `status` says whether it was claimed (claiming revokes the key; then `login`). | The person has no account yet and wants to try it first. |
| `programs list` / `programs use <id>` | Lists programs and sets the default one (or pass `--program <id>`). | When a command says it needs a program. |
| `init` | Detects the web/server framework (Next.js, Remix, Nuxt, SvelteKit, Astro, React/Vue, Express/Fastify/Hono, Django/Flask/FastAPI, Rails, Laravel, Go, HTML) and payment provider, shows the tracker snippet, server conversion call and webhook check, then writes **test** keys to the env file and an OpenFiliate block to `AGENTS.md`. Flags: `--yes`, `--write` (helper files), `--framework <id>`, `--no-agents-md`, `--no-create-key`. Not for mobile apps. | Once per project. Check the env file is git-ignored afterwards. |
| `doctor` | Checks the credential, mode, program, publishable key, webhook endpoints and their latest delivery, the program checklist, and the project's env vars and tracking script. Exit code 6 when a check fails. | After every change, and before saying the integration is done. |
| `test conversion` | Records a test click and a server-side conversion with that click id, and checks the partner was credited (test mode only). `--partner`, `--amount`, `--currency`. | To prove attribution end to end. |
| `mcp install --client <claude-code\|claude-desktop\|cursor\|vscode\|windsurf\|codex>` | Writes (`--write`) or prints (`--print`) the client config for `https://app.openfiliate.com/v1/mcp`. Remote clients sign in with OAuth on first use. Claude Desktop's config file only takes local servers, so it gets the stdio bridge (`openfiliate mcp stdio`); adding the URL under Claude Desktop's **Settings** → **Connectors** is preferred. `--global` for the user-level config. | To let an AI assistant manage the program. |
| `skills install [name…]` | Installs the agent skills into `.claude/skills` (or `.agents/skills`; `--agents` / `--claude` to choose). `skills list` shows them. | When the user wants agents to know OpenFiliate's rules. |
| `docs <words>` / `docs read <page>` (0.4.0 and newer) | Searches the docs, or prints one page as Markdown. No sign-in. Without the CLI: `GET https://docs.openfiliate.com/.well-known/search?q=<words>`. | Before guessing an endpoint, field or setting. |
| `webhooks create --url <https-url> [--write-env]` | Registers an endpoint (here `--url` is the endpoint's address, not the API server; use `OPENFILIATE_API_URL` or `login --url` for that); the signing secret is shown once, and `--write-env` saves it as `OPENFILIATE_WEBHOOK_SECRET`. `--format standard` for Standard Webhooks. | Before testing a receiver. |
| `webhooks trigger` / `webhooks trigger <event> --forward-to <url> [--secret of_whsec_…]` | Without `--forward-to`, OpenFiliate sends a signed `webhook.test` to your endpoint. With it, a sample event is signed locally and POSTed to your server. | To prove a receiver verifies signatures; a wrong `--secret` must be refused with `401`. |
| `webhooks listen --forward-to <url> [--secret of_whsec_…] [--events conversion.created,commission.*] [--print-json]` | Streams real events live from `GET https://app.openfiliate.com/v1/events/stream` (Server-Sent Events, the exact webhook body) and POSTs each one to your server, signed like a real delivery with `--secret` or with a per-session `whsec_…` it prints once (set it as `OPENFILIATE_WEBHOOK_SECRET` while listening). No endpoint needs to be registered. Reconnects and resumes on its own; Ctrl+C stops it. Each event family needs its read permission on the key (partner and deal events: affiliates:read, conversions and coupon.redeemed: affiliates:read + conversions:read, commissions: conversions:read + ledger:read, payouts: ledger:read); others are left out. `--print-json` prints one JSON event per line (then `--forward-to` is optional); `--limit N` stops after N events. Older servers fall back to polling deliveries (`--poll` forces it). | While developing a receiver against real test-mode events. |

Other commands: `logout`, `mode`, `partners`, `links`, `conversions`, `commissions`, `payouts`, `coupons`, `customers`, `keys`, `logs`, `api` (authenticated request, like `gh api`), `open`. Global flags: `--json`, `--test` / `--live` (test is the default; never pass `--live` unless the user asked), `--program <id>`, `--profile <name>`, `--url <api-url>`, `--yes`, `--no-input`, `--quiet`. Exit codes: 0 ok, 2 usage, 3 not signed in, 4 API refused, 5 network, 6 a check failed. Run `npx @openfiliate/cli@latest <command> --help` for the current list.

CLI errors to know (`--json` prints the `code`):

- `profile_origin_mismatch` (exit 3): the stored sign-in belongs to another server than `--url` / `OPENFILIATE_API_URL`, and stored credentials are only sent to the server they were created for. Run `npx @openfiliate/cli@latest login --url <server>`, or set `OPENFILIATE_API_KEY`.
- `unexpected_redirect` (exit 4): the API answered with a redirect; the CLI never follows one with your credentials. Check `--url` / `OPENFILIATE_API_URL` (`whoami` shows the server in use).

## Rules for agents

- Run commands in the project directory, show the user the output, and stop to ask before anything that touches live mode.
- `doctor` failing is not a reason to edit around it: fix the cause it names (the error codes are in `https://docs.openfiliate.com/errors.md`).
- In CI or other non-interactive shells there is no browser: set `OPENFILIATE_API_KEY` (a scoped **test** secret key from the CI secret store) and, for self-hosted, `OPENFILIATE_API_URL`; pass `--yes` or `--no-input` so no prompt blocks the job.
- The CLI never needs the secret key in the repo. If a command asks for one, prefer `login`.

## Manual equivalents (no Node.js)

- MCP: add `https://app.openfiliate.com/v1/mcp` as a remote (Streamable HTTP) server in the client. Claude Code: `claude mcp add --transport http openfiliate https://app.openfiliate.com/v1/mcp`, then `/mcp` to sign in. Claude Desktop: **Settings** → **Connectors** → **Add custom connector** (preferred), or `openfiliate mcp install --client claude-desktop` for the local bridge.
- Skills: `npx skills add https://docs.openfiliate.com` (reads `/.well-known/agent-skills/index.json`).
- Webhook test event: `POST https://app.openfiliate.com/v1/webhooks/{id}/test` with a secret key that has `developers:write`.
- Doctor checks by hand: `GET https://app.openfiliate.com/v1/whoami` shows the expected workspace and test mode; `GET https://app.openfiliate.com/v1/programs` succeeds with the test key; the page source contains `of.js` with an `of_pk_test_…` key; `GET https://app.openfiliate.com/v1/webhooks/deliveries` shows delivered test events.

Full guide with per-client MCP setup: `https://docs.openfiliate.com/developer-quickstart.md` and `https://docs.openfiliate.com/ai.md`. Hand-written MCP config for each client: [references/mcp-clients.md](references/mcp-clients.md) in the bundled skill.
