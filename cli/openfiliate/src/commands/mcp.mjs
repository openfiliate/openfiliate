/**
 * `mcp install --client <name>`: writes or prints MCP client config for the remote OpenFiliate MCP
 * server (`<api>/v1/mcp`, Streamable HTTP, OAuth). Clients without remote support, and profiles
 * that sign in with an API key, use the stdio bridge instead.
 *
 * `mcp stdio`: newline-delimited JSON-RPC on stdin/stdout ↔ the remote Streamable HTTP endpoint,
 * authenticated with the stored credentials (refreshed automatically). Logs go to stderr only.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { assertSecureUrl, profileOriginMismatchError, resolveContext } from "../config.mjs";
import { canPrompt, choose, confirm } from "../common.mjs";
import { authHeaders, isRedirect, redirectError, refreshAuth, userAgent } from "../http.mjs";
import { CliError, EXIT, usageError } from "../output.mjs";

export const MCP_CLIENTS = [
  "claude-code",
  "claude-desktop",
  "codex",
  "cursor",
  "vscode",
  "copilot-cli",
  "antigravity",
  "devin",
  "windsurf",
  "opencode",
  "cline",
  "kiro",
  "zed",
  "goose",
];

export function mcpUrl(apiUrl) {
  return `${apiUrl}/v1/mcp`;
}

function bridgeCommand(profile) {
  const args = ["-y", "@openfiliate/cli@latest", "mcp", "stdio"];
  if (profile && profile !== "default") args.push("--profile", profile);
  return { command: "npx", args };
}

function claudeDesktopPath(io) {
  if (io.platform === "darwin") return path.join(io.homedir, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (io.platform === "win32") return path.join(io.env.APPDATA || path.join(io.homedir, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  return path.join(io.homedir, ".config", "Claude", "claude_desktop_config.json");
}

function copilotConfigPath(io) {
  return path.join(io.env.COPILOT_HOME || path.join(io.homedir, ".copilot"), "mcp-config.json");
}

/**
 * The config for one client. `printOnly`: a file this command shows but never edits.
 * @returns {{ client: string, file: string, format: "json"|"toml"|"yaml", printOnly?: boolean, key: string[], entry: any, transport: "remote"|"stdio", note?: string, command?: string, deeplink?: string }}
 */
export function mcpClientConfig(io, client, { apiUrl, profile, bridge, global: isGlobal }) {
  const url = mcpUrl(apiUrl);
  const stdio = bridgeCommand(profile);
  switch (client) {
    case "claude-code":
      return bridge
        ? { client, file: path.join(io.cwd, ".mcp.json"), format: "json", key: ["mcpServers", "openfiliate"], entry: { type: "stdio", ...stdio }, transport: "stdio", command: `claude mcp add openfiliate -- npx ${stdio.args.join(" ")}` }
        : {
            client,
            file: path.join(io.cwd, ".mcp.json"),
            format: "json",
            key: ["mcpServers", "openfiliate"],
            entry: { type: "http", url },
            transport: "remote",
            command: `claude mcp add --transport http openfiliate ${url}`,
            note: "Sign in with: claude mcp login openfiliate (or /mcp inside Claude Code).",
          };
    case "claude-desktop":
      return {
        client,
        file: claudeDesktopPath(io),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: stdio,
        transport: "stdio",
        note: bridge ? undefined : `Claude Desktop reads only local servers from this file; it uses the CLI bridge. (Remote alternative: Settings → Connectors → Add custom connector → ${url}.)`,
      };
    case "cursor":
      return {
        client,
        file: isGlobal ? path.join(io.homedir, ".cursor", "mcp.json") : path.join(io.cwd, ".cursor", "mcp.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? stdio : { url },
        transport: bridge ? "stdio" : "remote",
        deeplink: `cursor://anysphere.cursor-deeplink/mcp/install?name=openfiliate&config=${encodeURIComponent(Buffer.from(JSON.stringify(bridge ? stdio : { url })).toString("base64"))}`,
      };
    case "vscode":
      // VS Code reads the portable `.mcp.json` (the same file as Claude Code's project scope) and, for every
      // project, Copilot's own file. `.vscode/mcp.json` is its deprecated format.
      return {
        client,
        file: isGlobal ? copilotConfigPath(io) : path.join(io.cwd, ".mcp.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? { type: "stdio", ...stdio } : { type: "http", url },
        transport: bridge ? "stdio" : "remote",
        note: bridge ? undefined : "VS Code asks you to trust the server, then to sign in.",
      };
    case "copilot-cli":
      return {
        client,
        file: isGlobal ? copilotConfigPath(io) : path.join(io.cwd, ".mcp.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? { type: "stdio", ...stdio } : { type: "http", url },
        transport: bridge ? "stdio" : "remote",
        command: bridge ? undefined : `copilot mcp add --transport http openfiliate ${url}`,
        note: bridge ? undefined : "Sign in with /mcp auth openfiliate inside Copilot CLI.",
      };
    case "antigravity":
      // Also the successor of Gemini CLI.
      return {
        client,
        file: isGlobal ? path.join(io.homedir, ".gemini", "config", "mcp_config.json") : path.join(io.cwd, ".agents", "mcp_config.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? stdio : { serverUrl: url },
        transport: bridge ? "stdio" : "remote",
        command: bridge ? undefined : `agy mcp add --type http openfiliate ${url}`,
        note: bridge ? undefined : "Sign in with /mcp, then Authenticate.",
      };
    case "devin":
      return {
        client,
        file: isGlobal
          ? io.platform === "win32"
            ? path.join(io.env.APPDATA || path.join(io.homedir, "AppData", "Roaming"), "devin", "mcp_config.json")
            : path.join(io.homedir, ".config", "devin", "mcp_config.json")
          : path.join(io.cwd, ".devin", "mcp_config.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? stdio : { url },
        transport: bridge ? "stdio" : "remote",
        command: bridge ? undefined : `devin mcp add openfiliate ${url}`,
        note: bridge ? undefined : "Sign in with: devin mcp login openfiliate",
      };
    case "opencode":
      // opencode.json(c) may hold comments, so it is shown, never rewritten.
      return {
        client,
        file: path.join(io.cwd, "opencode.jsonc"),
        format: "json",
        printOnly: true,
        key: ["mcp", "servers", "openfiliate"],
        entry: bridge ? { type: "local", command: [stdio.command, ...stdio.args] } : { type: "remote", url },
        transport: bridge ? "stdio" : "remote",
        command: bridge ? undefined : `opencode mcp add openfiliate --url ${url}`,
        note: bridge ? undefined : "Sign in with: opencode mcp auth openfiliate",
      };
    case "cline":
      return {
        client,
        file: io.env.CLINE_MCP_SETTINGS_PATH || path.join(io.homedir, ".cline", "data", "settings", "cline_mcp_settings.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? stdio : { type: "streamableHttp", url },
        transport: bridge ? "stdio" : "remote",
        note: "The editor extension keeps its own file: open it with MCP Servers → Configure → Configure MCP Servers and paste the same entry.",
      };
    case "kiro":
      return {
        client,
        file: path.join(isGlobal ? io.homedir : io.cwd, ".kiro", "settings", "mcp.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? stdio : { url },
        transport: bridge ? "stdio" : "remote",
        note: bridge ? undefined : "Kiro opens the sign-in page when it connects.",
      };
    case "zed":
      // settings.json usually holds comments, so it is shown, never rewritten.
      return {
        client,
        file: path.join(io.homedir, ".config", "zed", "settings.json"),
        format: "json",
        printOnly: true,
        key: ["context_servers", "openfiliate"],
        entry: bridge ? stdio : { url },
        transport: bridge ? "stdio" : "remote",
        note: bridge ? undefined : "Zed asks you to sign in when it connects.",
      };
    case "goose":
      // YAML, so it is shown as a link and a command instead.
      return {
        client,
        file: path.join(io.homedir, ".config", "goose", "config.yaml"),
        format: "yaml",
        printOnly: true,
        key: ["extensions", "openfiliate"],
        entry: bridge ? stdio : { url },
        transport: bridge ? "stdio" : "remote",
        command: bridge ? undefined : `goose session --with-streamable-http-extension "${url}"`,
        deeplink: bridge ? undefined : `goose://extension?url=${encodeURIComponent(url)}&type=streamable_http&timeout=300&id=openfiliate&name=OpenFiliate&description=${encodeURIComponent("Partner programs: links, codes, orders and payouts")}`,
      };
    case "windsurf":
      return {
        client,
        file: path.join(io.homedir, ".codeium", "windsurf", "mcp_config.json"),
        format: "json",
        key: ["mcpServers", "openfiliate"],
        entry: bridge ? stdio : { serverUrl: url },
        transport: bridge ? "stdio" : "remote",
        note: "Windsurf is now Devin: newer versions read `mcp install --client devin` instead.",
      };
    case "codex":
      return {
        client,
        file: path.join(io.env.CODEX_HOME || path.join(io.homedir, ".codex"), "config.toml"),
        format: "toml",
        key: ["mcp_servers", "openfiliate"],
        entry: bridge ? stdio : { url },
        transport: bridge ? "stdio" : "remote",
        command: bridge ? undefined : `codex mcp add openfiliate --url ${url}`,
        note: bridge ? undefined : "Sign in with: codex mcp login openfiliate",
      };
    default:
      throw usageError(`Unknown client "${client}"`, `Use --client ${MCP_CLIENTS.join("|")}`);
  }
}

const tomlString = (s) => JSON.stringify(String(s));

export function tomlBlock(cfg) {
  if (cfg.entry.url) return `[mcp_servers.openfiliate]\nurl = ${tomlString(cfg.entry.url)}\n`;
  return `[mcp_servers.openfiliate]\ncommand = ${tomlString(cfg.entry.command)}\nargs = [${cfg.entry.args.map(tomlString).join(", ")}]\n`;
}

/** Guesses the AI client from the project (and home) when --client is not given. */
export function detectClients(io) {
  const has = (...p) => fs.existsSync(path.join(...p));
  const found = [];
  if (has(io.cwd, ".mcp.json") || has(io.cwd, ".claude") || has(io.cwd, "CLAUDE.md")) found.push("claude-code");
  if (has(io.cwd, ".cursor")) found.push("cursor");
  if (has(io.cwd, ".vscode")) found.push("vscode");
  if (has(io.cwd, ".windsurf") || has(io.homedir, ".codeium", "windsurf")) found.push("windsurf");
  if (has(io.cwd, ".codex") || has(io.homedir, ".codex")) found.push("codex");
  if (has(io.cwd, ".devin")) found.push("devin");
  if (has(io.cwd, ".kiro")) found.push("kiro");
  if (has(io.cwd, "opencode.json") || has(io.cwd, "opencode.jsonc") || has(io.cwd, ".opencode")) found.push("opencode");
  return found;
}

function yamlBlock(cfg) {
  const head = "extensions:\n  openfiliate:\n    name: OpenFiliate\n    enabled: true\n    timeout: 300\n";
  if (cfg.entry.url) return `${head}    type: streamable_http\n    uri: ${cfg.entry.url}\n`;
  return `${head}    type: stdio\n    cmd: ${cfg.entry.command}\n    args: ${JSON.stringify(cfg.entry.args)}\n`;
}

export function renderSnippet(cfg) {
  if (cfg.format === "toml") return tomlBlock(cfg);
  if (cfg.format === "yaml") return yamlBlock(cfg);
  const obj = {};
  let cur = obj;
  cfg.key.slice(0, -1).forEach((k) => {
    cur[k] = {};
    cur = cur[k];
  });
  cur[cfg.key[cfg.key.length - 1]] = cfg.entry;
  return `${JSON.stringify(obj, null, 2)}\n`;
}

/** Merges the entry into the client's config file. Returns "written" | "unchanged" | "skipped". */
export async function writeClientConfig(c, cfg) {
  let text = "";
  try {
    text = fs.readFileSync(cfg.file, "utf8");
  } catch {
    text = "";
  }
  if (cfg.format === "toml") {
    if (/^\[mcp_servers\.openfiliate\]/m.test(text)) {
      if (text.includes(tomlBlock(cfg).trim())) return "unchanged";
      c.out.warn(`${cfg.file} already has [mcp_servers.openfiliate]; edit it by hand to:\n${tomlBlock(cfg)}`);
      return "skipped";
    }
    fs.mkdirSync(path.dirname(cfg.file), { recursive: true });
    fs.writeFileSync(cfg.file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${text ? "\n" : ""}${tomlBlock(cfg)}`);
    return "written";
  }
  let json = {};
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      throw new CliError(`${cfg.file} is not valid JSON, so it was not changed`, { exitCode: EXIT.ERROR, hint: "Fix the file, or paste the snippet by hand." });
    }
  }
  let cur = json;
  for (const k of cfg.key.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k];
  }
  const last = cfg.key[cfg.key.length - 1];
  if (cur[last] && JSON.stringify(cur[last]) === JSON.stringify(cfg.entry)) return "unchanged";
  if (cur[last] && !(await confirm(c, `${cfg.file} already configures "openfiliate". Replace it?`))) return "skipped";
  cur[last] = cfg.entry;
  fs.mkdirSync(path.dirname(cfg.file), { recursive: true });
  fs.writeFileSync(cfg.file, `${JSON.stringify(json, null, 2)}\n`);
  return "written";
}

async function install(c) {
  let client = c.flags.client || c.args._[2];
  if (!client) {
    const found = detectClients(c.io);
    if (found.length === 1) client = found[0];
    else if (canPrompt(c)) client = await choose(c, "Which AI client should get the OpenFiliate MCP server?", found.length ? found : MCP_CLIENTS, (x) => x);
    if (!client) {
      throw usageError(
        found.length ? `Several AI clients found (${found.join(", ")}); pick one` : "Could not tell which AI client you use",
        `Pass --client ${MCP_CLIENTS.join("|")}`,
      );
    }
    if (!c.out.json) c.out.info(c.out.paintErr.dim(`Client: ${client} (pass --client to choose another)`));
  }
  let ctx;
  try {
    ctx = resolveContext(c.io, c.flags);
  } catch {
    ctx = { apiUrl: "https://app.openfiliate.com", profile: "default", auth: null, isCloud: true };
  }
  // Self-hosted instances have no OAuth server and API keys must not be written into config
  // files, so those use the bridge (which reads the stored credential at run time).
  const bridge = Boolean(c.flags.bridge) || !ctx.isCloud || Boolean(ctx.auth && ctx.auth.type === "api_key");
  const cfg = mcpClientConfig(c.io, client, { apiUrl: ctx.apiUrl, profile: ctx.profile, bridge, global: Boolean(c.flags.global) });
  const snippet = renderSnippet(cfg);
  let result = "printed";
  const shouldWrite = !cfg.printOnly && (c.flags.write || c.flags.yes || (!c.flags.print && !c.out.json && canPrompt(c) && (await confirm(c, `Add the OpenFiliate MCP server to ${cfg.file}?`, { defaultYes: true }))));
  if (shouldWrite && !c.flags.print) result = await writeClientConfig(c, cfg);
  if (c.out.json) {
    c.out.printJson({ client, transport: cfg.transport, file: cfg.file, result, mcpUrl: mcpUrl(ctx.apiUrl), config: cfg.format === "json" ? JSON.parse(snippet) : snippet, command: cfg.command || null, deeplink: cfg.deeplink || null, note: cfg.note || null });
    return EXIT.OK;
  }
  if (result === "written") c.out.success(`Added OpenFiliate (${cfg.transport === "remote" ? mcpUrl(ctx.apiUrl) : "stdio bridge"}) to ${cfg.file}`);
  else if (result === "unchanged") c.out.success(`${cfg.file} already has this configuration.`);
  else {
    c.out.info(`Add this to ${cfg.file}:`);
    c.out.data(snippet.trimEnd());
    if (cfg.command) c.out.info(`Or run: ${cfg.command}`);
  }
  if (cfg.deeplink && result !== "written" && result !== "unchanged") c.out.info(`One-click install link: ${cfg.deeplink}`);
  if (cfg.note) c.out.info(cfg.note);
  if (cfg.transport === "stdio") c.out.info("The bridge uses your `openfiliate login` credentials (run `openfiliate login` once on this machine).");
  c.out.info("Restart the client to load the server. Tools are listed in the docs: https://docs.openfiliate.com/ai");
  return EXIT.OK;
}

function parseSse(text) {
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data.trim()) out.push(data);
  }
  return out;
}

/** Creates the bridge; exported for tests. `write(line)` receives each JSON-RPC message. */
export function createBridge(io, ctx, write, log = (m) => io.stderr.write(`[openfiliate mcp] ${m}\n`)) {
  const url = mcpUrl(ctx.apiUrl);
  // Credentials only travel over HTTPS (plain http only for loopback).
  assertSecureUrl(url);
  let sessionId = null;
  let protocolVersion = null;
  const rpcError = (id, code, message) => write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));

  async function send(line, retried = false) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      rpcError(null, -32700, "Parse error");
      return;
    }
    const ids = (Array.isArray(msg) ? msg : [msg]).filter((m) => m && m.id !== undefined && m.method).map((m) => m.id);
    if (ctx.auth && ctx.auth.type === "oauth" && ctx.auth.expiresAt && ctx.auth.expiresAt - 60_000 < io.now()) {
      try {
        await refreshAuth(io, ctx);
      } catch (err) {
        log(err.message);
      }
    }
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": userAgent(),
      ...authHeaders(ctx),
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
    let res;
    try {
      res = await io.fetch(url, { method: "POST", headers, body: line, redirect: "manual" });
    } catch (err) {
      ids.forEach((id) => rpcError(id, -32000, `OpenFiliate MCP unreachable: ${err && err.message ? err.message : "network error"}`));
      return;
    }
    if (isRedirect(res.status) || res.type === "opaqueredirect") {
      const message = redirectError(res, url).message;
      log(message);
      ids.forEach((id) => rpcError(id, -32001, message));
      return;
    }
    if (res.status === 401 && !retried && ctx.auth && ctx.auth.type === "oauth" && ctx.auth.refreshToken) {
      try {
        await refreshAuth(io, ctx);
        return send(line, true);
      } catch (err) {
        log(err.message);
      }
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    if (res.status === 202 || res.status === 204) return;
    const text = await res.text();
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const b = JSON.parse(text);
        if (b && b.jsonrpc) {
          write(JSON.stringify(b));
          return;
        }
        message = (b && b.error && (b.error.message || b.error)) || message;
      } catch {
        // not JSON
      }
      if (res.status === 401) message = `${message}. Run \`openfiliate login\`.`;
      ids.forEach((id) => rpcError(id, -32001, String(message)));
      return;
    }
    const ct = res.headers.get("content-type") || "";
    const messages = ct.includes("text/event-stream") ? parseSse(text) : text.trim() ? [text.trim()] : [];
    for (const m of messages) {
      try {
        const parsed = JSON.parse(m);
        const first = Array.isArray(parsed) ? parsed[0] : parsed;
        if (first && first.result && first.result.protocolVersion) protocolVersion = first.result.protocolVersion;
        write(JSON.stringify(parsed));
      } catch {
        log("Skipped a non-JSON message from the server");
      }
    }
  }

  async function close() {
    if (!sessionId) return;
    try {
      await io.fetch(url, { method: "DELETE", headers: { ...authHeaders(ctx), "Mcp-Session-Id": sessionId, "User-Agent": userAgent() }, redirect: "manual" });
    } catch {
      // ignore
    }
  }
  return { send, close, get sessionId() {
    return sessionId;
  } };
}

async function stdio(c) {
  const ctx = resolveContext(c.io, c.flags);
  if (!ctx.auth && ctx.authBlockedBy) throw profileOriginMismatchError(ctx.authBlockedBy, ctx.apiUrl);
  if (!ctx.auth) {
    throw new CliError("The MCP bridge needs credentials", { exitCode: EXIT.AUTH, code: "not_signed_in", hint: "Run `openfiliate login` once (or set OPENFILIATE_API_KEY)." });
  }
  const bridge = createBridge(c.io, ctx, (line) => c.io.stdout.write(`${line}\n`));
  c.io.stderr.write(`[openfiliate mcp] bridging stdio to ${mcpUrl(ctx.apiUrl)} (${ctx.mode} mode)\n`);
  const rl = readline.createInterface({ input: c.io.stdin, crlfDelay: Infinity, terminal: false });
  let queue = Promise.resolve();
  for await (const line of rl) {
    if (!line.trim()) continue;
    queue = queue.then(() => bridge.send(line));
  }
  await queue;
  await bridge.close();
  return EXIT.OK;
}

export async function mcp(c) {
  const sub = c.args._[1];
  if (sub === "install" || sub === "add") return install(c);
  if (sub === "stdio" || sub === "bridge") return stdio(c);
  if (sub === "url" || !sub) {
    let apiUrl = "https://app.openfiliate.com";
    try {
      apiUrl = resolveContext(c.io, c.flags).apiUrl;
    } catch {
      // default
    }
    if (c.out.json) c.out.printJson({ url: mcpUrl(apiUrl), transport: "streamable-http", auth: "oauth2", clients: MCP_CLIENTS });
    else {
      c.out.data(mcpUrl(apiUrl));
      if (!sub) c.out.info(`Install it: openfiliate mcp install --client <${MCP_CLIENTS.join("|")}>`);
    }
    return EXIT.OK;
  }
  throw usageError(`Unknown subcommand "mcp ${sub}"`, "Use: mcp install --client <name> | mcp stdio | mcp url");
}
