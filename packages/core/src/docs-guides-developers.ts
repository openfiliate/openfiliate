import type { DocGuideEntry } from "./docs-catalog.js";

/**
 * Developer quickstart: the five-minute path for developers and AI coding agents (CLI sign-in → init →
 * test sale → live), plus MCP and agent-skills setup for each client. Translations come from
 * scripts/docs-i18n (core set), like every other article.
 */
export const DEVELOPER_QUICKSTART_GUIDE = {
  id: "developer-quickstart",
  aliases: ["developers", "developer", "dev-quickstart", "cli", "openfiliate-cli", "agents-md", "claude-code-plugin"],
  category: "getting-started",
  categoryLabel: "Getting Started",
  title: "Developer Quickstart: CLI, AI Agents and MCP",
  shortTitle: "Developer quickstart",
  summary:
    "The five-minute path for developers and AI coding agents: sign in with the openfiliate CLI, set up the project, record a test sale, go live, and connect Claude, Cursor, VS Code, Devin or Codex through MCP and agent skills.",
  readingMinutes: 5,
  surfaces: ["cloud", "oss"],
  callouts: [
    {
      kind: "security",
      title: "Keys stay out of chats and code",
      body: "The CLI and the MCP server sign in with OAuth in your browser, so there is no key to paste into a chat, a config file or the repository. Secret keys (`of_sk_…`) belong only in your server's environment.",
    },
  ],
  sections: [
    {
      id: "before-you-start",
      heading: "Before you start",
      paragraphs: [
        "You need Node.js 18 or newer for the CLI, and a workspace on OpenFiliate Cloud. Everything below runs in [test mode](guide:test-mode) until the last step, so nothing you try pays anyone. Self-hosting? Sign in with `--url` and your instance's address plus a test key (`--api-key -`), because self-hosted instances have no OAuth sign-in; the other commands work the same (see [Migration & self-hosting](guide:migration)).",
        "Using an AI agent? Paste the prompt from [openfiliate.com/agents](https://openfiliate.com/agents) and it follows these steps for you. In a coding agent you can also install the agent skills first (see below): the `openfiliate-quickstart` skill covers the same path.",
        "No account yet? Run `npx @openfiliate/cli@latest sandbox create` instead of step 1. It makes a test workspace with its own keys and prints a link to keep it; without that it is erased after 7 days. Then create a program with `npx @openfiliate/cli@latest api POST /v1/programs -d '{\"name\":\"My shop\",\"primaryLandingUrl\":\"https://example.com\"}'`, add a partner with `npx @openfiliate/cli@latest partners create --name \"Maya\" --handle maya --email maya@example.com --auto-approve`, and go on with step 2.",
      ],
    },
    {
      id: "sign-in",
      heading: "1. Sign in from the terminal",
      paragraphs: [
        "Run the login command in your project folder. A browser window opens; sign in to OpenFiliate and approve access. The CLI keeps the sign-in for this computer only, outside your project.",
        "No browser on this machine (SSH, a container, or an AI agent working in a remote sandbox)? The CLI shows a page and a short code instead: open the page on any device, enter the code and approve. `--device` asks for this directly. Only approve a code you started yourself.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Terminal",
          filename: "terminal",
          code: `npx @openfiliate/cli@latest login
# no browser here (SSH, containers, remote agents): npx @openfiliate/cli@latest login --device
# self-hosted: npx @openfiliate/cli@latest login --url https://affiliates.example.com --api-key -`,
        },
      ],
    },
    {
      id: "init",
      heading: "2. Set up the project",
      paragraphs: [
        "`init` looks at your project (web or server framework and payment provider), asks which program to use, and writes what the integration needs. Check the changes before you commit them. Mobile apps aren't detected: follow [Mobile apps](guide:mobile) instead.",
      ],
      bullets: [
        "**Test keys** in your env file: the publishable key under the name your framework exposes to the browser (for example `NEXT_PUBLIC_OPENFILIATE_KEY`), plus `OPENFILIATE_SECRET_KEY` and `OPENFILIATE_PROGRAM_ID` for the server only. Make sure the file is in `.gitignore`.",
        "**An OpenFiliate block in `AGENTS.md`** so Codex, Cursor, Copilot, Devin and Claude Code follow the same rules: test mode first, secret keys only on the server, minor units, an `Idempotency-Key` on every sale, and signed webhooks. If the project has a `CLAUDE.md`, `init` also adds an `@AGENTS.md` line to it, because Claude Code reads `AGENTS.md` only through that import.",
        "**Next steps for your stack**: where the tracking script goes, and whether your payment provider records sales for you (Stripe, Paddle, Lemon Squeezy, Polar, Shopify, WooCommerce, RevenueCat, Adapty, App Store and Google Play do) or your server sends them.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Terminal",
          filename: "terminal",
          code: `npx @openfiliate/cli@latest init
npx @openfiliate/cli@latest doctor   # checks sign-in, keys, tracking script and webhooks; fix anything it reports`,
        },
      ],
    },
    {
      id: "test-sale",
      heading: "3. Record a test sale",
      paragraphs: [
        "Add the tracking script and your sale code as `init` suggested (the details for each stack are in [Start here](guide:quickstart)), then prove the whole path in test mode.",
      ],
      steps: [
        "In the console, switch to **Test** in the top bar and add a test partner.",
        "Open your site with `?via=` and the partner's handle, and check that the `_of_clk` cookie is set.",
        "Run `npx @openfiliate/cli@latest test conversion` for a full click-to-sale round trip, then make a test purchase with your payment provider's test mode, or send one sale from your server with the test secret key (example below). The order appears under **Orders** with the partner's commission.",
        "If your app receives OpenFiliate webhooks, register the endpoint with `npx @openfiliate/cli@latest webhooks create --url <your endpoint> --write-env` (it saves the signing secret to your env file), then run `npx @openfiliate/cli@latest webhooks trigger` to send a signed test event and check that your endpoint accepts it (see [Webhooks](guide:webhooks)).",
        "Run `npx @openfiliate/cli@latest doctor` again until everything passes.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Test sale (cURL)",
          filename: "test-sale.sh",
          code: `curl -X POST "{{API_ORIGIN}}/v1/conversions" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order_1001" \\
  -d '{
    "programId": "'"$OPENFILIATE_PROGRAM_ID"'",
    "externalOrderId": "order_1001",
    "customerExternalId": "user_42",
    "amountMinor": 4900,
    "currency": "USD",
    "referralHandle": "maya"
  }'`,
        },
        {
          lang: "bash",
          label: "Webhook test event",
          filename: "terminal",
          code: `npx @openfiliate/cli@latest webhooks trigger`,
        },
      ],
    },
    {
      id: "go-live",
      heading: "4. Go live",
      paragraphs: [
        "Switch to live keys only when the test sale works. Live keys record real sales and real commissions.",
      ],
      steps: [
        "Put the live keys in your production secret store (your host's environment settings), never in the repository. Keep test keys for development.",
        "Replace the test publishable key in the tracking script with the live one (`of_pk_live_…`).",
        "Connect your payment provider in live mode, or point your server code at the live secret key.",
        "Add a first-party tracking domain so Safari keeps the referral cookie longer (see [Custom domains](guide:domains)).",
        "Run `npx @openfiliate/cli@latest doctor --live` to check your live keys and webhooks (it doesn't open your website), then make one small real purchase to confirm.",
      ],
    },
    {
      id: "connect-ai",
      heading: "Connect your AI assistant (MCP)",
      paragraphs: [
        "`mcp install` adds the OpenFiliate MCP server (`{{API_ORIGIN}}/v1/mcp`) to the assistant you choose. On first use the assistant opens a browser window to sign in with OAuth; it can never do more than your role allows. On a self-hosted instance it adds a local bridge (`openfiliate mcp stdio`) that uses your stored sign-in, so no key is written into a config file. To set it up by hand, use the settings below (more detail in [AI assistants & MCP](guide:ai)).",
      ],
      table: {
        headers: ["Assistant", "Set up by hand"],
        rows: [
          ["Claude Code", "Run `claude mcp add --transport http openfiliate {{API_ORIGIN}}/v1/mcp`, then `/mcp` to sign in."],
          ["Claude Desktop / claude.ai", "**Settings** → **Connectors** → **Add custom connector**, paste `{{API_ORIGIN}}/v1/mcp` (preferred). Alternatively, `npx @openfiliate/cli@latest mcp install --client claude-desktop` adds a local bridge to `claude_desktop_config.json`."],
          ["Cursor", "Add the server to `~/.cursor/mcp.json` (example below), then **Connect** under **Settings** → **MCP**."],
          ["VS Code (Copilot)", "Add the server to `.mcp.json` in the project (example below). VS Code asks you to trust it, then to sign in."],
          ["Codex", "Add `[mcp_servers.openfiliate]` with `url` set to the URL above in `~/.codex/config.toml`."],
          ["Any other agent", "Copy the command, link or settings for your agent from [openfiliate.com/agents](https://openfiliate.com/agents)."],
        ],
      },
      codeTabs: [
        {
          lang: "bash",
          label: "CLI",
          filename: "terminal",
          code: `npx @openfiliate/cli@latest mcp install`,
        },
        {
          lang: "json",
          label: "Cursor (mcp.json)",
          filename: "~/.cursor/mcp.json",
          code: `{
  "mcpServers": {
    "openfiliate": { "url": "{{API_ORIGIN}}/v1/mcp" }
  }
}`,
        },
        {
          lang: "json",
          label: "VS Code (.mcp.json)",
          filename: ".mcp.json",
          code: `{
  "mcpServers": {
    "openfiliate": { "type": "http", "url": "{{API_ORIGIN}}/v1/mcp" }
  }
}`,
        },
        {
          lang: "toml",
          label: "Codex (config.toml)",
          filename: "~/.codex/config.toml",
          code: `[mcp_servers.openfiliate]
url = "{{API_ORIGIN}}/v1/mcp"`,
        },
      ],
    },
    {
      id: "agent-skills",
      heading: "Teach your coding agent: skills, AGENTS.md and the Claude Code plugin",
      paragraphs: [
        "Agent skills are short instruction files that coding agents load when a task needs them. OpenFiliate publishes six: `openfiliate-quickstart`, `openfiliate-cli`, `openfiliate-integrate`, `openfiliate-mobile-iap`, `openfiliate-webhooks-s2s` and `openfiliate-revops-mcp`. Install them in the project with the CLI, or with any tool that reads `{{DOCS_ORIGIN}}/.well-known/agent-skills/index.json`.",
        "Claude Code users can install everything at once as a plugin: the skills plus the MCP server. Agents that read docs directly should start at `{{DOCS_ORIGIN}}/llms.txt`; add `.md` to any docs page URL for Markdown.",
        "Agents can search these docs without an account: `{{DOCS_ORIGIN}}/.well-known/search?q=verify+webhook` answers in Markdown. Every way to sign in or get a key is listed in `https://openfiliate.com/auth.md`.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Skills",
          filename: "terminal",
          code: `npx @openfiliate/cli@latest skills install
# or, with the open skills installer:
npx skills add {{DOCS_ORIGIN}}`,
        },
        {
          lang: "bash",
          label: "Claude Code plugin",
          filename: "terminal",
          code: `claude plugin marketplace add openfiliate/openfiliate
claude plugin install openfiliate@openfiliate`,
        },
      ],
    },
    {
      id: "without-cli",
      heading: "Without the CLI",
      paragraphs: [
        "Every step also works without Node.js. Create a **test** secret key under **Settings** → **Developers** with only the scopes you need, keep it in your server's environment as `OPENFILIATE_SECRET_KEY`, and call the REST API: `GET /v1/programs` lists your programs, `POST /v1/conversions` records a sale, and `POST /v1/webhooks/{id}/test` sends a signed test event. The [API reference](guide:api-reference) lists every route and [Error codes](guide:errors) explains every error.",
      ],
    },
  ],
} as unknown as DocGuideEntry;
