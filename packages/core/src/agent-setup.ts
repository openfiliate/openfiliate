/**
 * Setting OpenFiliate up with an AI agent: which agents, how each connects, and what to tell it.
 *
 * One source for the console's first-run panel, Settings → Developers, openfiliate.com/agents and
 * `/agent-setup.md`. The CLI (plain JavaScript, no dependencies) has its own copy of the config files in
 * `cli/openfiliate/src/commands/mcp.mjs`; `tests/agent-setup.test.ts` keeps the two in step.
 *
 * Every command, file and key below was checked against the vendor's own documentation on
 * AGENT_SETUP_CHECKED_ON. These change often: check again before editing, and move the date.
 */
export const AGENT_SETUP_CHECKED_ON = "2027-01-01";

const CLOUD_API = "https://app.openfiliate.com";
const SITE = "https://openfiliate.com";
const DOCS = "https://docs.openfiliate.com";
/** Name the MCP server is installed under. */
export const MCP_SERVER_INSTALL_NAME = "openfiliate";

/**
 * - `code`: runs commands and edits files, so it can do the whole setup with the CLI.
 * - `chat`: works through the MCP server only (chat assistants and browser-based app builders).
 */
export type AgentKind = "code" | "chat";

export type AgentConnect =
  /** Run in a terminal; `signIn` starts the browser sign-in when connecting doesn't by itself. */
  | { type: "command"; command: string; signIn?: string }
  /** A link the installed app (or the vendor's site) opens with the server filled in. */
  | { type: "link"; href: string }
  /** Add to a settings file. */
  | { type: "config"; file: string; text: string; signIn?: string }
  /** Paste the server address in the app. `where` is the menu path, in the app's own (English) labels. */
  | { type: "paste"; where: string; href?: string };

export interface AgentSetupTarget {
  id: string;
  /** Product name, never translated. */
  name: string;
  kind: AgentKind;
  connect: AgentConnect;
  /** Opens the app with the prompt filled in (the person still presses send). */
  promptLink?: (prompt: string) => string;
  /** The vendor limits custom MCP servers to some of its plans. */
  planLimited?: boolean;
}

const base64 = (text: string) => btoa(text);
const json = (value: unknown) => JSON.stringify(value, null, 2);

/** Every main agent, coding agents first, for the MCP server at `mcpUrl`. */
export function buildAgentSetupTargets(mcpUrl: string): AgentSetupTarget[] {
  const n = MCP_SERVER_INSTALL_NAME;
  return [
    {
      id: "claude-code",
      name: "Claude Code",
      kind: "code",
      connect: { type: "command", command: `claude mcp add --transport http ${n} ${mcpUrl}`, signIn: `claude mcp login ${n}` },
    },
    {
      id: "codex",
      name: "Codex",
      kind: "code",
      connect: { type: "command", command: `codex mcp add ${n} --url ${mcpUrl}`, signIn: `codex mcp login ${n}` },
    },
    {
      // Renamed by its maker; the app still registers the `cursor://` scheme and handler id.
      id: "cursor",
      name: "Cursor (Grok Build)",
      kind: "code",
      connect: {
        type: "link",
        href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${n}&config=${encodeURIComponent(base64(JSON.stringify({ url: mcpUrl })))}`,
      },
      promptLink: (prompt) => `cursor://anysphere.cursor-deeplink/prompt?text=${encodeURIComponent(prompt)}`,
    },
    {
      id: "vscode",
      name: "VS Code (GitHub Copilot)",
      kind: "code",
      connect: { type: "config", file: ".mcp.json", text: json({ mcpServers: { [n]: { type: "http", url: mcpUrl } } }) },
      promptLink: (prompt) => `vscode://GitHub.Copilot-Chat/chat?prompt=${encodeURIComponent(prompt)}`,
    },
    {
      id: "copilot-cli",
      name: "GitHub Copilot CLI",
      kind: "code",
      connect: { type: "command", command: `copilot mcp add --transport http ${n} ${mcpUrl}`, signIn: `/mcp auth ${n}` },
    },
    {
      id: "antigravity",
      name: "Antigravity (Gemini)",
      kind: "code",
      connect: { type: "command", command: `agy mcp add --type http ${n} ${mcpUrl}`, signIn: "/mcp" },
    },
    {
      id: "devin",
      name: "Devin (Windsurf)",
      kind: "code",
      connect: { type: "command", command: `devin mcp add ${n} ${mcpUrl}`, signIn: `devin mcp login ${n}` },
    },
    {
      id: "opencode",
      name: "OpenCode",
      kind: "code",
      connect: { type: "command", command: `opencode mcp add ${n} --url ${mcpUrl}`, signIn: `opencode mcp auth ${n}` },
    },
    {
      id: "cline",
      name: "Cline",
      kind: "code",
      connect: { type: "config", file: "cline_mcp_settings.json", text: json({ mcpServers: { [n]: { type: "streamableHttp", url: mcpUrl } } }) },
    },
    {
      id: "kiro",
      name: "Kiro",
      kind: "code",
      connect: { type: "config", file: ".kiro/settings/mcp.json", text: json({ mcpServers: { [n]: { url: mcpUrl } } }) },
    },
    {
      id: "zed",
      name: "Zed",
      kind: "code",
      connect: { type: "config", file: "settings.json", text: json({ context_servers: { [n]: { url: mcpUrl } } }) },
    },
    {
      id: "goose",
      name: "Goose",
      kind: "code",
      connect: {
        type: "link",
        href: `goose://extension?url=${encodeURIComponent(mcpUrl)}&type=streamable_http&timeout=300&id=${n}&name=OpenFiliate&description=${encodeURIComponent("Partner programs: links, codes, orders and payouts")}`,
      },
    },
    {
      id: "claude",
      name: "Claude",
      kind: "chat",
      connect: { type: "paste", where: "Customize → Connectors → + Add → Add custom connector", href: "https://claude.ai/customize/connectors" },
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      kind: "chat",
      connect: { type: "paste", where: "Plugins → + → Add custom MCP server", href: "https://chatgpt.com/plugins" },
      planLimited: true,
    },
    {
      id: "lovable",
      name: "Lovable",
      kind: "chat",
      connect: { type: "paste", where: "Connectors → Add custom → MCP server", href: "https://lovable.dev/dashboard?connectors" },
    },
    {
      id: "replit",
      name: "Replit",
      kind: "chat",
      connect: {
        type: "link",
        href: `https://replit.com/integrations?mcp=${encodeURIComponent(base64(JSON.stringify({ displayName: "OpenFiliate", baseUrl: mcpUrl })))}`,
      },
    },
    {
      id: "v0",
      name: "v0",
      kind: "chat",
      connect: { type: "paste", where: "+ → MCPs", href: "https://v0.app" },
    },
  ];
}

export interface AgentPromptContext {
  /** `https://app.openfiliate.com`, or a self-hosted instance's own address. */
  apiOrigin?: string;
  /** Signed in: the workspace (and program) the agent should use. Left out on the public site. */
  orgId?: string | null;
  programId?: string | null;
  programName?: string | null;
}

/** Names are typed by people: keep them on one line and inside their quotes. */
const quoted = (name: string) => `"${name.replace(/[\u0000-\u001f\u007f"`]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80)}"`;

/**
 * The one prompt a person pastes into their agent. It holds ids only, never a key: a coding agent signs in
 * through the browser, a chat assistant through the MCP connection.
 */
export function buildAgentSetupPrompt(kind: AgentKind, ctx: AgentPromptContext = {}): string {
  const api = (ctx.apiOrigin?.trim() || CLOUD_API).replace(/\/+$/, "");
  const cloud = api === CLOUD_API;
  const programLine = ctx.programId
    ? `Program: ${ctx.programId}${ctx.programName ? ` (${quoted(ctx.programName)})` : ""}`
    : ctx.orgId
      ? "Program: none yet. Suggest a name, website and commission, and create it once I agree."
      : null;

  if (kind === "chat") {
    return [
      "Set up my OpenFiliate partner program with the OpenFiliate tools you are connected to.",
      "",
      ...(programLine ? [programLine, ""] : []),
      "1. Call get_integration_status to see which setup steps are done.",
      "2. If there is no program yet, suggest a name, website and commission, and create it once I agree.",
      "3. If you can edit my site's code, add the tracking snippet it returns to every page. If you can't, show me the snippet and where to paste it.",
      "4. Call run_test_order to record a test order, and show me the commission it earned.",
      "5. Finish with a short list: what you did, and what is left for me.",
      "",
      "Never ask me to paste a secret key.",
    ].join("\n");
  }

  const login = cloud
    ? `npx @openfiliate/cli@latest login${ctx.orgId ? ` --workspace ${ctx.orgId}` : ""}${ctx.programId ? ` --program ${ctx.programId}` : ""}`
    : `npx @openfiliate/cli@latest login --url ${api} --api-key -`;
  return [
    "Set up OpenFiliate partner tracking in this project.",
    "",
    `Read ${cloud ? `${SITE}/agent-setup.md` : `${DOCS}/developer-quickstart.md`} and follow it step by step.`,
    ...(programLine ? [programLine] : []),
    ...(ctx.orgId || !cloud
      ? [`Sign in with: ${login}${cloud ? "" : " (ask me to run this one myself: it reads a test key I create under Settings → Developers)"}`]
      : ["I may not have an account yet: ask me, and use a test workspace if I don't."]),
    "",
    "Work in test mode only. Never ask me to paste a secret key into this chat.",
    "You are done when an order placed through this project's own code has earned a commission in test mode. Then tell me what you changed and what is left for me.",
  ].join("\n");
}

/** `https://openfiliate.com/agent-setup.md`: the guide the prompt points to, written for the agent. */
export function buildAgentSetupGuideMarkdown(): string {
  const cli = "npx @openfiliate/cli@latest";
  return `# Set up OpenFiliate: instructions for AI agents

You are adding partner (affiliate, referral and promo-code) tracking to a person's product. The goal: one order, placed in test mode through the product's own code, that earns a commission, with the code ready for the person to review.

## Rules

- Work in test mode. Go live only when the person asks.
- Never ask for a secret key in the conversation, and never put one (\`of_sk_…\`) in code, the repository, logs or browser variables. Publishable keys (\`of_pk_…\`) are safe in pages and apps.
- Ask the person before you choose a commission, create a program, or change code outside this task. Everything else below you can do yourself.
- Errors say what to do in \`next_step\`. Look things up with \`GET ${DOCS}/.well-known/search?q=your+question\` instead of guessing.

## Which way fits you

| You can | Use |
| --- | --- |
| Run commands and edit files | The CLI: steps 1–6 below |
| Edit files, but not run commands | The MCP server (last section) for the snippets, then step 4 by hand |
| Only chat, connected to the MCP server | The last section |
| None of these | Give the person this page's steps, one at a time |

## 1. Sign in

Run \`${cli} whoami\` first: you may be signed in already.

\`\`\`bash
${cli} login
\`\`\`

If the person gave you a command with \`--workspace\`, use that one. It opens their browser to approve. With no browser (SSH, a container, a remote sandbox) add \`--device\`: it prints a page and a code. Show both to the person and wait.

**No account?** Make a test workspace without signing up:

\`\`\`bash
${cli} sandbox create
\`\`\`

Give the person the claim link it prints. Unclaimed workspaces are erased after 7 days. Claiming makes the person the owner and turns off every secret key made before it, including the one in the project's env file. Afterwards run \`login\`, delete the \`OPENFILIATE_SECRET_KEY\` line from that file, and run \`init --yes\` for a new one.

*Check:* \`${cli} whoami\` shows the workspace, in test mode.

## 2. Choose or create the program

\`\`\`bash
${cli} programs list
${cli} programs use <id>
\`\`\`

If there is none, suggest a name, the website and a commission (20% is a common start for software), agree them with the person, then:

\`\`\`bash
${cli} programs create --name "Acme Partners" --site-url https://acme.com --currency USD --rate-bps 2000
\`\`\`

## 3. Prepare the project

\`\`\`bash
${cli} init --yes --write
\`\`\`

It detects the framework and payment provider, writes test keys to the env file, adds a server helper and an AGENTS.md section, and prints the snippets for this stack. Then check three things:

- The env file is in \`.gitignore\`.
- The app loads the env file. Next.js, Nuxt and Laravel do. Node servers, Flask, Django, FastAPI, Rails and Go don't by themselves: use \`node --env-file=.env\` (Node 20.6 or newer), python-dotenv, dotenv-rails or similar, and load it before anything reads a key.
- A webhook route, if it added one, is only for receiving events from OpenFiliate. Delete it unless the person wants that.

Mobile apps aren't detected: follow ${DOCS}/mobile.md.

## 4. Add the code

**Visits.** Put the tracking tag in the \`<head>\` of every page, usually in the root layout. Use the one \`init\` printed for this framework. If it printed none, or the key in your page comes out empty, use this one with the publishable key written in (it is safe in pages):

\`\`\`html
<script async src="https://t.openfiliate.com/of.js" data-key="of_pk_test_…"></script>
\`\`\`

Each program has its own publishable key. Use the one \`init\` wrote, not the one \`sandbox create\` printed.

**Sales.** Use one way only, or the sale counts twice.

- **Stripe, Paddle, Lemon Squeezy, Polar, Shopify or WooCommerce:** the person connects it in the console under Integrations. You carry the click id into checkout: ${DOCS}/billing.md
- **Anything else:** your server sends each order once it is paid. In Node, call \`recordConversion\` from the helper \`init\` added. In other languages use the helper or the request in "Your own checkout or billing" on ${DOCS}/recipes.md.

A payment callback carries no visitor cookies. So read the \`_of_clk\` (click) and \`_of_cpn\` (promo code) cookies when checkout starts, save both on the order, and send them when it is paid. Use the order id as the event id, so a repeated callback counts once. The customer id is the project's own user id; for guests, use something stable such as a hash of the email address. If sending fails, don't fail the payment callback: log it, and send the same order again later.

## 5. Prove it works

First the account:

\`\`\`bash
${cli} test conversion --json
\`\`\`

It records a click and a sale in test mode, and returns the commission and a \`clickId\`. Keep the \`clickId\`. This does not touch the code you wrote, so now test that:

1. Start the app and fetch a page: the tracking tag is in the HTML, with a real key.
2. Place an order through the app's own checkout as a visitor a partner sent. With a browser, open the site with \`?via=\` and the test partner's handle, and check that the \`_of_clk\` cookie is set. Without one, send the cookie yourself: \`curl -b "_of_clk=<clickId>" …\`. That skips the tracking tag, so ask the person to open a partner link in their browser and check the cookie. Use the provider's test card, or call the app's own paid callback. Never make a real payment.
3. Find that order and its commission (\`conversion_id\` links the two lists):

\`\`\`bash
${cli} conversions list
${cli} commissions list
${cli} doctor
\`\`\`

If the order isn't there, the sale wasn't sent or carried no click: the answer to the sale request has \`attributed\` and, when false, a \`reason\`. If the payment provider isn't connected yet, you can't finish step 2: say so in your report.

\`doctor\` checks the account and keys. A pass doesn't prove the code works; the order in step 3 does.

## 6. Report back

Tell the person, in plain words:

- what you added and which files changed;
- the order you placed through the app and the commission it earned (console → Orders, in Test mode), or what stopped you;
- what only they can do: connect their payment provider, invite partners, set up payouts, and switch to live keys.

## With the MCP server instead

Address: \`${CLOUD_API}/v1/mcp\`. It signs the person in through the browser; there is no key to copy.

1. \`get_integration_status\` returns the setup steps, the publishable key and ready-made snippets.
2. \`create_program\` makes the program, once the person agrees to its name, website and commission.
3. Add \`snippets.html\` to the site if you can edit it. Otherwise show the person where to paste it.
4. \`run_test_order\` records an order in test mode and returns the commission it earned.
5. Report back as in step 6.

## More

- Every way to get a credential: ${SITE}/auth.md
- All documentation: ${DOCS}/llms.txt
- Connecting a specific agent: ${SITE}/agents.md
`;
}
