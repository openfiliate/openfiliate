/** open, completion, update */
import { consoleUrl, DOCS_URL, resolveContext } from "../config.mjs";
import { EXIT, usageError } from "../output.mjs";
import { PACKAGE_NAME, VERSION } from "../version.mjs";

const OPEN_TARGETS = {
  console: (api) => consoleUrl(api),
  dashboard: (api) => consoleUrl(api),
  docs: () => DOCS_URL,
  quickstart: () => `${DOCS_URL}/developer-quickstart`,
  api: () => `${DOCS_URL}/api-reference`,
  webhooks: () => `${DOCS_URL}/webhooks`,
  errors: () => `${DOCS_URL}/errors`,
  mcp: () => `${DOCS_URL}/ai`,
  "test-mode": () => `${DOCS_URL}/test-mode`,
  keys: (api) => `${consoleUrl(api)}/developers`,
};

export async function open(c) {
  const target = c.args._[1] || "console";
  const make = OPEN_TARGETS[target];
  if (!make) throw usageError(`Unknown page "${target}"`, `Use one of: ${Object.keys(OPEN_TARGETS).join(", ")}`);
  let apiUrl = "https://app.openfiliate.com";
  try {
    apiUrl = resolveContext(c.io, c.flags).apiUrl;
  } catch {
    // default
  }
  const url = make(apiUrl);
  if (c.out.json) {
    c.out.printJson({ url });
    return EXIT.OK;
  }
  const opened = c.io.stdout.isTTY && !c.flags["no-browser"] ? await c.io.openBrowser(url).catch(() => false) : false;
  if (opened) c.out.info(`Opened ${url}`);
  c.out.data(url);
  return EXIT.OK;
}

export const COMMAND_WORDS = {
  login: [],
  logout: [],
  whoami: [],
  profiles: ["list", "use", "remove"],
  mode: ["test", "live"],
  workspaces: [],
  init: [],
  sandbox: ["create", "status", "claim"],
  programs: ["list", "get", "create", "use"],
  partners: ["list", "create"],
  links: ["list", "create", "delete"],
  conversions: ["list", "create", "refund"],
  commissions: ["list"],
  payouts: ["list", "get"],
  coupons: ["list", "create"],
  customers: ["list"],
  keys: ["list", "create", "revoke"],
  webhooks: ["list", "create", "delete", "test", "trigger", "listen", "deliveries", "replay", "rotate-secret", "resume", "events"],
  logs: ["tail", "list"],
  api: ["GET", "POST", "PATCH", "PUT", "DELETE"],
  test: ["conversion"],
  doctor: [],
  mcp: ["install", "stdio", "url"],
  skills: ["list", "install"],
  docs: ["search", "read"],
  open: Object.keys(OPEN_TARGETS),
  completion: ["bash", "zsh", "fish"],
  update: [],
  help: [],
};

const GLOBAL_FLAGS = ["--json", "--profile", "--test", "--live", "--program", "--url", "--yes", "--no-input", "--quiet", "--help", "--version"];

export function completionScript(shell, bin = "openfiliate") {
  const cmds = Object.keys(COMMAND_WORDS);
  if (shell === "bash") {
    const cases = cmds
      .filter((k) => COMMAND_WORDS[k].length)
      .map((k) => `    ${k}) COMPREPLY=( $(compgen -W "${COMMAND_WORDS[k].join(" ")} ${GLOBAL_FLAGS.join(" ")}" -- "$cur") ); return;;`)
      .join("\n");
    return `# ${bin} bash completion — add to ~/.bashrc:  eval "$(${bin} completion bash)"
_${bin.replace(/-/g, "_")}_complete() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "${cmds.join(" ")}" -- "$cur") ); return
  fi
  case "\${COMP_WORDS[1]}" in
${cases}
  esac
  COMPREPLY=( $(compgen -W "${GLOBAL_FLAGS.join(" ")}" -- "$cur") )
}
complete -F _${bin.replace(/-/g, "_")}_complete ${bin} ofl
`;
  }
  if (shell === "zsh") {
    const subs = cmds
      .filter((k) => COMMAND_WORDS[k].length)
      .map((k) => `    ${k}) _values 'subcommand' ${COMMAND_WORDS[k].map((w) => `'${w}'`).join(" ")} ;;`)
      .join("\n");
    return `#compdef ${bin} ofl
# ${bin} zsh completion — add to ~/.zshrc:  eval "$(${bin} completion zsh)"
_${bin.replace(/-/g, "_")}() {
  if (( CURRENT == 2 )); then
    _values 'command' ${cmds.map((k) => `'${k}'`).join(" ")}
    return
  fi
  case "\${words[2]}" in
${subs}
    *) _values 'flag' ${GLOBAL_FLAGS.map((f) => `'${f}'`).join(" ")} ;;
  esac
}
compdef _${bin.replace(/-/g, "_")} ${bin} ofl
`;
  }
  if (shell === "fish") {
    const lines = [`# ${bin} fish completion — save as ~/.config/fish/completions/${bin}.fish`];
    for (const b of [bin, "ofl"]) {
      lines.push(`complete -c ${b} -f`);
      lines.push(`complete -c ${b} -n '__fish_use_subcommand' -a '${cmds.join(" ")}'`);
      for (const k of cmds) if (COMMAND_WORDS[k].length) lines.push(`complete -c ${b} -n '__fish_seen_subcommand_from ${k}' -a '${COMMAND_WORDS[k].join(" ")}'`);
      for (const f of GLOBAL_FLAGS) lines.push(`complete -c ${b} -l ${f.slice(2)}`);
    }
    return `${lines.join("\n")}\n`;
  }
  throw usageError(`Unknown shell "${shell}"`, "Use: openfiliate completion bash|zsh|fish");
}

export async function completion(c) {
  const shell = c.args._[1] || c.flags.shell;
  if (!shell) throw usageError("Missing shell", "Use: openfiliate completion bash|zsh|fish");
  c.io.stdout.write(completionScript(shell));
  return EXIT.OK;
}

export function compareVersions(a, b) {
  const pa = String(a).split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b).split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  return 0;
}

/** Prints whether a newer version is on npm. Never installs anything. */
export async function update(c) {
  let latest = null;
  let note = null;
  try {
    const res = await c.io.fetch(`https://registry.npmjs.org/${PACKAGE_NAME.replace("/", "%2f")}/latest`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (res.status === 404) note = "The package is not on npm yet.";
    else if (res.ok) latest = (await res.json()).version || null;
    else note = `npm registry answered ${res.status}.`;
  } catch {
    note = "Could not reach the npm registry.";
  }
  const newer = latest ? compareVersions(latest, VERSION) > 0 : false;
  if (c.out.json) c.out.printJson({ current: VERSION, latest, updateAvailable: newer, note });
  else if (newer) c.out.data(`openfiliate ${VERSION} → ${latest} available. Update with: npm install -g ${PACKAGE_NAME}@latest`);
  else if (latest) c.out.data(`openfiliate ${VERSION} is up to date.`);
  else c.out.data(`openfiliate ${VERSION}. ${note}`);
  return EXIT.OK;
}
