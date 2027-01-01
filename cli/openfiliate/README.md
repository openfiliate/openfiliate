# openfiliate — the OpenFiliate developer CLI

Sign in, wire OpenFiliate into your app, prove a test sale end to end, test webhooks locally, and connect AI
agents (MCP + skills). Works with OpenFiliate Cloud by default and with self-hosted instances via `--url`.

```bash
npx @openfiliate/cli@latest login          # browser sign-in (OAuth + PKCE); pick workspace and program
npx @openfiliate/cli@latest init --yes     # detect framework, write test keys + AGENTS.md block, show snippets
npx @openfiliate/cli@latest test conversion
npx @openfiliate/cli@latest doctor
```

Package `@openfiliate/cli`, command `openfiliate` (`npm install -g @openfiliate/cli`, or run it with `npx @openfiliate/cli@latest`). Node.js 18.17+, no dependencies.

## Commands

| Command | What it does |
| --- | --- |
| `login` | Browser sign-in to Cloud (client `openfiliate-cli`, PKCE S256, loopback `127.0.0.1:<random>`, `state` checked, token bound to `<api>/v1`). `--device`: device sign-in (RFC 8628) for machines without a browser (SSH, containers, AI agents in remote sandboxes): the CLI prints a page and a code to approve on any device, plus one `{"status":"action_required",…}` JSON line on stderr for agents; used automatically over SSH, in Codespaces/Gitpod, with `--no-browser`, or when no browser opens. `--api-key -` reads a secret key from stdin (CI, self-hosted). `--url` for self-hosted. |
| `sandbox` | `create`: a test-only OpenFiliate Cloud workspace without an account (`POST /control/sandboxes`); the test secret key goes into a `sandbox` profile (never printed) and the claim link is printed for the person, plus one `{"status":"action_required","reason":"claim_sandbox",…}` JSON line on stderr for agents. Reuses an unclaimed sandbox unless `--fresh`. Unclaimed: no email, no public short links or partner pages, erased after 7 days. `status`: unclaimed / claimed / gone. `claim`: opens the claim link. Claiming makes the person the owner and revokes the sandbox key; then `login`. |
| `logout`, `whoami`, `profiles [use\|remove]`, `workspaces`, `mode test\|live` | Account. One profile per workspace; `--profile` on any command. |
| `init` | Detects Next.js, Remix, Nuxt, SvelteKit, Astro, React/Vue (Vite), Express/Fastify/Hono/Koa/NestJS, Django/Flask/FastAPI, Rails, Laravel/PHP, Go, plain HTML, and Stripe/Paddle/Lemon Squeezy/Polar/Shopify/RevenueCat/WooCommerce. Shows the tracker, server conversion call and webhook verification; writes env entries + `AGENTS.md` block (and an `@AGENTS.md` import into an existing `CLAUDE.md`, which Claude Code needs) on approval or `--yes` (never overwrites values); `--write` adds helper files. |
| `programs`, `partners`, `links`, `conversions`, `commissions`, `payouts`, `coupons`, `customers`, `keys` | `list` (tables on a TTY, TSV when piped, `--json`, `--limit/--cursor/--all`), plus `get` / `create` / `delete` where the API has them. |
| `webhooks` | `list/create/delete/rotate-secret/resume`, `test <id>` (OpenFiliate sends `webhook.test`), `trigger [<event> --forward-to URL]` (signs a sample locally, exactly like the engine), `listen --forward-to URL` (streams events live and signs each one with `--secret` or a per-session secret; `--events`, `--print-json`, reconnects and resumes; falls back to polling on older servers), `deliveries`, `replay`, `events`. |
| `logs tail` | Polls the API request log. |
| `api [METHOD] <path>` | Authenticated raw request (`-d`, `-F key=value`, `-q`, `-H`, `--include`). |
| `test conversion` | Test-mode click (publishable key) → conversion (server) → checks the partner was credited. |
| `doctor` | Credential, mode, program, keys, webhooks + latest delivery, setup checklist, project env, tracking script. |
| `mcp install [--client claude-code\|codex\|cursor\|vscode\|copilot-cli\|antigravity\|devin\|opencode\|cline\|kiro\|zed\|goose\|claude-desktop]`, `mcp stdio`, `mcp url` | Writes/prints client config for `https://app.openfiliate.com/v1/mcp` (OAuth); Cursor/VS Code install links; stdio bridge for Claude Desktop, API-key profiles and self-hosted. |
| `skills list\|install` | Copies the agent skills into `.claude/skills` or `.agents/skills`. |
| `docs <words>`, `docs read <page>` | Search the docs and read pages as Markdown. No sign-in needed. |
| `open`, `completion bash\|zsh\|fish`, `update` | Misc. `update` only prints. |

Every command has `--help` with examples.

## Scripts and agents

- `--json` on every command; data on stdout, messages and errors on stderr (JSON errors with `--json`, including `request_id` and `doc_url`). `openfiliate --help --json` (or `<command> --help --json`) returns the help as data: every command, flag, environment variable and exit code.
- Never prompts without a TTY or in CI; pass `--yes` for writes and destructive commands.
- `NO_COLOR` respected. Credentials are never printed (masked as `of_sk_test_…abcd`).
- Environment: `OPENFILIATE_API_KEY`, `OPENFILIATE_API_URL`, `OPENFILIATE_PROFILE`, `OPENFILIATE_PROGRAM_ID`, `OPENFILIATE_MODE`, `OPENFILIATE_CONFIG_DIR`, `OPENFILIATE_WEBHOOK_SECRET`.

Exit codes: `0` ok · `1` error · `2` usage · `3` auth · `4` API refused (4xx) · `5` network/server (5xx) · `6` a check failed · `130` cancelled.

Two CLI-side errors to know:

- `profile_origin_mismatch` (exit `3`): the stored sign-in belongs to another server than `--url` / `OPENFILIATE_API_URL`. Stored credentials are only sent to the server they were created for. Run `openfiliate login --url <server>`, or set `OPENFILIATE_API_KEY`.
- `unexpected_redirect` (exit `4`): the API answered with a redirect. The CLI never follows it with your credentials. Check `--url` / `OPENFILIATE_API_URL`.

`webhooks create --url <endpoint>` takes your endpoint's address; it doesn't change the API server.

## Where things are stored

`~/.config/openfiliate/config.json` (or `$XDG_CONFIG_HOME`, `%APPDATA%`, `$OPENFILIATE_CONFIG_DIR`), mode `0600` in a `0700` directory.
OAuth access tokens are refreshed automatically (rotating refresh tokens); `logout` revokes them.

## Development

Plain ESM, no build step. `pnpm --filter @openfiliate/cli typecheck` syntax-checks every module; tests live in
`tests/cli-openfiliate.test.ts` (OSS) and `openfiliate-cloud/tests/cli-cloud.test.ts` (real Cloud OAuth server).
`npm pack` runs `prepack`, which bundles `../../skills` and `../templates` into the package.
