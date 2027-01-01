/** Help text for every command (with examples). */
import { MCP_CLIENTS } from "./commands/mcp.mjs";
import { RESOURCES } from "./commands/resources.mjs";

export const GLOBAL_HELP = `Global flags
  --json              Machine-readable output on stdout (errors as JSON on stderr)
  -p, --profile NAME  Use a saved profile (default: the current one)
  --test | --live     Work on test or live data for this command
  --program ID        Program to use (default: the profile's program)
  --url URL           API base URL (self-hosted instances)
  -y, --yes           Answer yes to confirmations (needed in scripts for writes)
  --no-input          Never prompt (also automatic when not on a terminal or in CI)
  --quiet             Only print data
  -h, --help          Help for any command   ·   -V, --version   Print the version

Environment
  OPENFILIATE_API_KEY      Secret key to use instead of the stored login (CI)
  OPENFILIATE_API_URL      API base URL         OPENFILIATE_PROFILE   Profile name
  OPENFILIATE_PROGRAM_ID   Default program      OPENFILIATE_MODE      test | live
  OPENFILIATE_CONFIG_DIR   Config directory (default ~/.config/openfiliate)
  NO_COLOR                 Disable colour       OPENFILIATE_DEBUG     Show stack traces

Exit codes
  0 ok · 1 error · 2 usage · 3 not signed in / auth · 4 API refused the request
  5 network or server error · 6 a check failed (doctor, test, webhook forward) · 130 cancelled`;

export const MAIN_HELP = `openfiliate — the OpenFiliate developer CLI (npm: @openfiliate/cli)

Usage: openfiliate <command> [subcommand] [flags]

Get started
  login          Sign in with your browser (or store an API key for CI)
  sandbox        Test workspace without an account; a person claims it later
  init           Detect your framework and add tracking, conversions and webhooks
  doctor         Check your setup and print how to fix what is missing
  test           Run a test click → conversion round trip (test conversion)

Account
  whoami         Show who you are signed in as, workspace, mode and program
  logout         Sign out and remove stored credentials
  profiles       List / switch / remove saved profiles
  workspaces     Workspaces you are signed in to
  mode           Show or switch test / live mode

Resources
${Object.entries(RESOURCES)
  .map(([k, d]) => `  ${k.padEnd(14)} ${d.summary}`)
  .join("\n")}
  webhooks       Endpoints, test pings, local trigger & listen, deliveries
  logs           Tail API request logs

Agents
  mcp            Install the OpenFiliate MCP server in Claude, Cursor, VS Code…
  skills         Install OpenFiliate agent skills (.claude/skills, .agents/skills)
  docs           Search the docs and read pages as Markdown (no sign-in)

More
  api            Make an authenticated API request (like gh api)
  open           Open the console or docs in your browser
  completion     Shell completion (bash, zsh, fish)
  update         Check for a newer version

Examples
  $ openfiliate login
  $ openfiliate sandbox create        # no account yet: a test workspace to claim later
  $ openfiliate init --yes --write
  $ openfiliate webhooks trigger conversion.created --forward-to localhost:3000/api/openfiliate/webhook
  $ openfiliate test conversion
  $ openfiliate partners list --json
  $ openfiliate mcp install --client cursor

${GLOBAL_HELP}

Docs: https://docs.openfiliate.com/developer-quickstart`;

function resourceHelp(key) {
  const d = RESOURCES[key];
  const subs = [`  ${key} list [--limit N] [--cursor C] [--all]${d.list.scoped ? " [--all-programs]" : ""}${Object.keys(d.list.query || {}).map((q) => ` [--${q} V]`).join("")}`];
  if (d.get) subs.push(`  ${key} get <id>`);
  if (d.create) {
    const flags = [...Object.keys(d.create.fields || {}), ...Object.keys(d.create.intFields || {})].map((f) => `[--${f} V]`);
    const bools = Object.keys(d.create.boolFields || {}).map((f) => `[--${f}]`);
    subs.push(`  ${key} create ${[...flags, ...bools].join(" ")} [-F key=value] [-d JSON] [--dry-run]`);
  }
  if (d.delete) subs.push(`  ${key} ${d.delete.verb || "delete"} <id>`);
  if (key === "programs") subs.push("  programs use <id>            Make it the profile's default program");
  if (key === "conversions") subs.push('  conversions refund <id> (--full | --amount MINOR) --reason "…"');
  const examples = [`  $ openfiliate ${key} list${d.list.paged ? " --limit 20" : ""}`, `  $ openfiliate ${key} list --json`];
  if (d.create && d.create.example) examples.push(`  $ ${d.create.example}`);
  return `openfiliate ${key} — ${d.summary}${d.aliases && d.aliases.length ? ` (aliases: ${d.aliases.join(", ")})` : ""}

Usage
${subs.join("\n")}

Amounts are integer minor units (4900 = $49.00). Tables on a terminal; tab-separated when piped; --json for scripts.
List commands filter by the profile's default program unless you pass --all-programs.

Examples
${examples.join("\n")}`;
}

export const COMMAND_HELP = {
  sandbox: `openfiliate sandbox — a test workspace on OpenFiliate Cloud without an account

Usage
  openfiliate sandbox create            Create one (or reuse your unclaimed one) and make it the current profile
  openfiliate sandbox create --fresh    Always create a new one
  openfiliate sandbox status            Unclaimed, claimed or gone
  openfiliate sandbox claim             Open the claim link

Flags
  --name NAME          Workspace name
  --profile NAME       Profile to save it under (default: sandbox)

For AI agents and first tries before anyone signs up. You get test keys (the secret key is saved,
never printed) and a claim link for the person; agents also get it as one JSON line on stderr
({"status":"action_required","reason":"claim_sandbox",...}) to relay.

Until it is claimed: test mode only, Free plan limits, no email, no public short links or partner
pages, and it is erased after 7 days. Claiming needs an account (sign in or sign up on the claim
page); the person becomes the owner and the sandbox's secret key is revoked, so run
\`openfiliate login\` afterwards. Limits: 3 sandboxes an hour and 10 a day per address.

Examples
  $ openfiliate sandbox create --json
  $ openfiliate programs create --name "My program" --site-url https://example.com
  $ openfiliate sandbox status`,
  login: `openfiliate login — sign in

Usage
  openfiliate login                       Browser sign-in to OpenFiliate Cloud (OAuth + PKCE)
  openfiliate login --device              Sign in with a code approved on any device (SSH, containers,
                                          AI agents in remote sandboxes); automatic when no browser opens
  openfiliate login --no-browser          Never open a browser here (uses --device when the server has it)
  openfiliate login --api-key -           Read a secret key from stdin (CI, self-hosted)
  openfiliate login --url https://affiliates.example.com --api-key -

Flags
  --profile NAME       Save under this profile (one profile per workspace)
  --scopes "a b"       OAuth scopes to request (default: workspace read/write, MCP, developers:write)
  --read-only          Request read-only scopes
  --workspace ORG_ID   Preselect a workspace on the approval screen
  --program ID         Default program after sign-in
  --live               Start the profile in live mode (default: test)
  --timeout SECONDS    How long to wait for the browser (default 300)

With --device the CLI prints a page (https://app.openfiliate.com/device) and a code such as
BCDF-GHJK; open the page on any device, enter the code and approve. Agents get the same details as
one JSON line on stderr ({"status":"action_required","reason":"device_sign_in",...}) to relay.

You choose the workspace (and optionally a single program) on the approval screen. Tokens are
stored in ~/.config/openfiliate/config.json (0600) and refreshed automatically; they are never printed.
In CI, skip login and set OPENFILIATE_API_KEY.

Examples
  $ openfiliate login
  $ openfiliate login --device
  $ openfiliate login --profile staging --workspace org_123
  $ echo "$OPENFILIATE_SECRET_KEY" | openfiliate login --api-key -`,
  logout: `openfiliate logout — revoke and remove stored credentials

Usage
  openfiliate logout [--profile NAME] [--all]

Examples
  $ openfiliate logout
  $ openfiliate logout --all`,
  whoami: `openfiliate whoami — show the active profile and check the credential

Usage
  openfiliate whoami [--json]

Examples
  $ openfiliate whoami
  $ openfiliate whoami --json | jq .orgId`,
  profiles: `openfiliate profiles — saved profiles

Usage
  openfiliate profiles [list]
  openfiliate profiles use <name>
  openfiliate profiles remove <name>

Examples
  $ openfiliate profiles
  $ openfiliate profiles use staging
  $ openfiliate programs list --profile staging`,
  workspaces: `openfiliate workspaces — workspaces you are signed in to

A sign-in belongs to one workspace. Add another with \`openfiliate login --profile <name>\` and pick it on
the approval screen; switch with \`openfiliate profiles use <name>\`.

Examples
  $ openfiliate workspaces
  $ openfiliate login --profile acme-eu`,
  mode: `openfiliate mode — show or switch test / live

Usage
  openfiliate mode
  openfiliate mode test|live

Browser sign-ins switch freely; an API key always works in its own mode (of_sk_test_ / of_sk_live_).
Any command also takes --test or --live for one run.

Examples
  $ openfiliate mode live
  $ openfiliate conversions list --test`,
  init: `openfiliate init — add OpenFiliate to this project

Detects Next.js, Remix, Nuxt, SvelteKit, Astro, React/Vue (Vite), Express/Fastify/Hono/Koa/NestJS,
Django/Flask/FastAPI, Rails, Laravel/PHP, Go or plain HTML (and Stripe, Paddle, Lemon Squeezy, Polar,
Shopify, RevenueCat, WooCommerce), picks the program (--program, then OPENFILIATE_PROGRAM_ID in the shell
or in the project's env file, then the profile's default, otherwise it asks) and shows the exact
tracker snippet, server conversion call, webhook verification and env vars. On approval (or --yes) it
writes test keys to the env file — creating a test secret key for the project when it has none — and
adds/refreshes the OpenFiliate block in AGENTS.md (between its markers, never duplicated).

Usage
  openfiliate init [--program ID] [--framework ID] [--dir DIR] [--yes] [--write] [--force] [--no-create-key] [--no-agents-md] [--env-file FILE]

Flags
  --yes          Write missing env entries without asking (existing values are never changed)
  --write        Create the helper files (existing files: asks, or skipped unless --force)
  --no-create-key  Do not create a test secret key (a placeholder is written instead)
  --create-key     Also create one in live mode
  --no-agents-md   Leave AGENTS.md alone
  --framework    Override detection (${"nextjs, react-vite, express, django, rails, laravel, go, html, …"})

Examples
  $ openfiliate init
  $ openfiliate init --yes --write
  $ openfiliate init --framework express --json`,
  api: `openfiliate api — authenticated request to the OpenFiliate API

Usage
  openfiliate api [METHOD] <path> [-d JSON|@file|-] [-F key=value]… [-q key=value]… [-H "Name: value"]… [--include]

Requests go to the profile's API URL with its credential and mode. -F builds a JSON body
(numbers/booleans are typed; key:=<json> for raw JSON). Exit code 4 on an HTTP 4xx, 5 on 5xx.

Examples
  $ openfiliate api /v1/programs
  $ openfiliate api GET /v1/affiliates -q status=active -q limit=5
  $ openfiliate api POST /v1/links -F programId=prg_1 -F affiliateId=aff_1 -F destinationUrl=https://acme.com
  $ openfiliate api PATCH /v1/affiliates/aff_1 -d '{"status":"paused"}'`,
  webhooks: `openfiliate webhooks — webhook endpoints and local testing

Usage
  openfiliate webhooks list
  openfiliate webhooks create --url URL [--program ID|--all-programs] [--events a,b] [--format openfiliate|standard] [--write-env] [--show-secret]
  openfiliate webhooks delete <id> · rotate-secret <id> [--write-env] [--show-secret] · resume <id>
  openfiliate webhooks test <id>                    OpenFiliate sends a signed webhook.test to the endpoint
  openfiliate webhooks trigger [--endpoint ID]          Without --forward-to: same as test, for your one endpoint
  openfiliate webhooks trigger <event> --forward-to URL [--secret whsec_…] [-d DATA_JSON] [--format …]
  openfiliate webhooks listen --forward-to URL [--secret whsec_…] [--events a,b.*] [--print-json] [--limit N] [--poll [--interval S]]
  openfiliate webhooks deliveries · replay <delivery-id> · events

trigger signs a sample event locally exactly like OpenFiliate does
(OpenFiliate-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>) and POSTs it to your server.
The secret comes from --secret, $OPENFILIATE_WEBHOOK_SECRET or OPENFILIATE_WEBHOOK_SECRET in ./.env(.local).
listen streams events live (GET /v1/events/stream, Server-Sent Events) and POSTs each one to your
server, signed like a real delivery with --secret (your endpoint's secret) or a per-session secret it
prints once. No endpoint needs to be registered. --events filters (conversion.created,commission.*),
--print-json prints each event as one JSON line (--forward-to is then optional). It reconnects with
backoff and resumes where it left off; Ctrl+C stops it. Servers without the stream (or --poll) fall back
to polling recent deliveries, which needs an endpoint registered in the current mode.
create/rotate-secret with --write-env save the new signing secret to ./.env.local (or ./.env) instead of
printing it; with --json the secret is masked unless you pass --show-secret.

Examples
  $ openfiliate webhooks create --url https://staging.acme.com/api/openfiliate/webhook --write-env
  $ openfiliate webhooks trigger
  $ openfiliate webhooks trigger conversion.created --forward-to localhost:3000/api/openfiliate/webhook
  $ openfiliate webhooks listen --forward-to localhost:3000/api/openfiliate/webhook
  $ openfiliate webhooks listen --events conversion.created,commission.* --print-json`,
  logs: `openfiliate logs — API request logs (kept 30 days)

Usage
  openfiliate logs tail [--status 4xx|5xx|…] [--interval S]
  openfiliate logs list [--limit N]

Examples
  $ openfiliate logs tail
  $ openfiliate logs list --json --limit 50`,
  test: `openfiliate test conversion — test-mode round trip

Records a click with your test publishable key (as of.js would), then a conversion with that click id
from the server side, and checks it was credited to the partner. Uses the first active test partner, or
creates "CLI Test Partner". Only runs in test mode.

Usage
  openfiliate test conversion [--program ID] [--partner ID|HANDLE] [--amount MINOR] [--currency USD]

Examples
  $ openfiliate test conversion
  $ openfiliate test conversion --partner ana --json`,
  doctor: `openfiliate doctor — check the setup

Checks Node, config permissions, the credential, mode, program, publishable key, webhook endpoints and
their latest delivery, the program setup checklist, and this project's env vars and tracking script.
Exit code 6 when a check fails.

Examples
  $ openfiliate doctor
  $ openfiliate doctor --json`,
  mcp: `openfiliate mcp — connect AI clients to OpenFiliate

Usage
  openfiliate mcp url
  openfiliate mcp install [--client ${MCP_CLIENTS.join("|")}] [--write] [--print] [--global] [--bridge]
  openfiliate mcp stdio          stdio ↔ remote MCP bridge using your stored login

install writes (after asking, or with --write/--yes) or prints the client's config for the remote server
(<api>/v1/mcp, OAuth) and shows the client's own command or install link when it has one. Without --client it uses the
client it finds in the project (.mcp.json/.claude, .cursor, .vscode, …) or asks. Claude Desktop's config
file only takes local servers, so it gets the stdio bridge, as do profiles that sign in with an API key
or a self-hosted URL (keys are never written into client config files).

Examples
  $ openfiliate mcp install --client claude-code
  $ openfiliate mcp install --client cursor --global --write
  $ openfiliate mcp install --client codex --print
  $ openfiliate mcp install --client claude-desktop --write`,
  skills: `openfiliate skills — OpenFiliate agent skills

Usage
  openfiliate skills list
  openfiliate skills install [name…] [--dir DIR | --agents | --claude] [--global] [--force] [--remote]

Installs into .claude/skills (or .agents/skills when that is what the project uses).

Examples
  $ openfiliate skills install
  $ openfiliate skills install openfiliate-integrate --agents`,
  docs: `openfiliate docs — search the docs and read pages as Markdown (no sign-in)

Usage
  openfiliate docs <words>          Best-matching pages
  openfiliate docs read <page>      One page as Markdown

Examples
  $ openfiliate docs "verify webhook signature"
  $ openfiliate docs read webhooks
  $ openfiliate docs "refund" --json`,
  open: `openfiliate open — open a page

Usage
  openfiliate open [console|docs|quickstart|api|webhooks|errors|mcp|test-mode|keys]

Examples
  $ openfiliate open
  $ openfiliate open api`,
  completion: `openfiliate completion — shell completion

Examples
  $ eval "$(openfiliate completion bash)"     # ~/.bashrc
  $ eval "$(openfiliate completion zsh)"      # ~/.zshrc
  $ openfiliate completion fish > ~/.config/fish/completions/openfiliate.fish`,
  update: `openfiliate update — check npm for a newer version (prints only; never installs)

Examples
  $ openfiliate update`,
};

for (const key of Object.keys(RESOURCES)) COMMAND_HELP[key] = resourceHelp(key);

export function commandHelp(name) {
  const h = COMMAND_HELP[name];
  return h ? `${h}\n\nRun \`openfiliate --help\` for global flags, environment variables and exit codes.` : null;
}

/** Exit codes, as documented in GLOBAL_HELP and the README (part of the CLI's contract). */
export const EXIT_CODES = {
  0: "ok",
  1: "error",
  2: "usage",
  3: "not signed in / auth",
  4: "API refused the request (4xx)",
  5: "network or server error (5xx)",
  6: "a check failed (doctor, test, webhook forward)",
  130: "cancelled",
};

/**
 * `--help --json`: the same help as data, for agents and scripts. Without a topic: every command with
 * its summary and full help, the global flags, environment variables and exit codes.
 */
export function helpJson(topic, version) {
  if (topic) {
    const h = COMMAND_HELP[topic];
    return h ? { command: topic, help: h } : null;
  }
  const commands = [];
  for (const line of MAIN_HELP.split("\n")) {
    const m = /^  ([a-z][a-z0-9-]*)\s{2,}(.+)$/.exec(line);
    if (m && !commands.some((c) => c.name === m[1])) commands.push({ name: m[1], summary: m[2].trim(), ...(COMMAND_HELP[m[1]] ? { help: COMMAND_HELP[m[1]] } : {}) });
  }
  const section = (title) => {
    const block = GLOBAL_HELP.split(/\n\n/).find((b) => b.startsWith(title)) ?? "";
    return block.split("\n").slice(1).map((l) => l.trim()).filter(Boolean);
  };
  const flags = section("Global flags").map((l) => {
    const m = /^((?:-\w, )?--[\w-]+(?: [A-Z]+)?(?: \| --[\w-]+)?)\s{2,}(.+)$/.exec(l);
    return m ? { flag: m[1], description: m[2] } : { flag: l, description: "" };
  });
  const environment = section("Environment").flatMap((l) =>
    [...l.matchAll(/([A-Z][A-Z0-9_]+)\s+(.+?)(?=\s{3,}[A-Z][A-Z0-9_]+\s|$)/g)].map((m) => ({ name: m[1], description: m[2].trim() })),
  );
  return {
    name: "openfiliate",
    package: "@openfiliate/cli",
    version,
    usage: "openfiliate <command> [subcommand] [flags]",
    commands,
    globalFlags: flags,
    environment,
    exitCodes: EXIT_CODES,
    notes: [
      "Data goes to stdout and messages to stderr; with --json every command prints one JSON document, and errors are JSON on stderr.",
      "Never prompts without a terminal or in CI; pass --yes for writes.",
      "On a machine without a browser, `openfiliate login` uses device sign-in and prints an action_required JSON line on stderr for agents to relay.",
    ],
  };
}
