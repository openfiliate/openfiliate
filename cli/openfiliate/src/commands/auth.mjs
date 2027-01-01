/** login, logout, whoami, profiles, mode, workspaces */
import {
  CLOUD_API_URL,
  assertSecureUrl,
  configPath,
  keyMode,
  loadConfig,
  normalizeApiUrl,
  profileName,
  profileOriginMismatchError,
  removeProfile,
  resolveContext,
  saveConfig,
  updateProfile,
} from "../config.mjs";
import { canPrompt, choose, readStdin } from "../common.mjs";
import { apiError, request, rowsOf } from "../http.mjs";
import {
  buildAuthorizeUrl,
  createPkcePair,
  createState,
  DEFAULT_SCOPES,
  discover,
  exchangeCode,
  isRemoteSession,
  pollDeviceToken,
  READ_ONLY_SCOPES,
  revokeToken,
  startDeviceAuthorization,
  startLoopback,
  tokensToAuth,
} from "../oauth.mjs";
import { CliError, EXIT, maskSecret, usageError } from "../output.mjs";

/** GET /v1/whoami, or null when the instance does not have it yet (older self-hosted builds). */
export async function fetchWhoami(c, ctx) {
  try {
    const res = await request(c.io, ctx, "GET", "/v1/whoami", { allowError: true });
    if (res.status === 404 || res.status === 405) return null;
    if (res.status >= 400) throw apiError(res.status, res.body, "GET", "/v1/whoami", res.headers);
    return res.body && typeof res.body === "object" ? res.body : null;
  } catch (err) {
    if (err instanceof CliError && err.exitCode === EXIT.NETWORK) return null;
    throw err;
  }
}

export function programLabel(p) {
  return `${p.name || p.slug || p.id} (${p.id})${p.status && p.status !== "active" ? ` — ${p.status}` : ""}`;
}

/** The programs a command could mean, as the hint of a "which program?" error. */
export function programChoices(programs) {
  const shown = programs.slice(0, 20).map((p) => `  --program ${p.id}   ${p.name || p.slug || ""}`.trimEnd());
  return `This workspace has ${programs.length} programs. Add one of:\n${shown.join("\n")}${programs.length > 20 ? "\n  … see `openfiliate programs list`" : ""}`;
}

/** `known`: the workspace's programs, when the caller has read them already. */
export async function pickProgram(c, ctx, { preferred, known } = {}) {
  let programs = [];
  try {
    programs = known || rowsOf((await request(c.io, ctx, "GET", "/v1/programs")).body);
  } catch (err) {
    c.out.warn(`Could not list programs: ${err.message}`);
    return null;
  }
  if (preferred) {
    const hit = programs.find((p) => p.id === preferred || p.slug === preferred);
    if (!hit) throw usageError(`Program ${preferred} was not found in this workspace`, "Run `openfiliate programs list`.");
    return hit;
  }
  const active = programs.filter((p) => p.status !== "archived");
  if (!active.length) {
    c.out.info("No programs yet. Create one with `openfiliate programs create --name \"My program\" --site-url https://example.com`.");
    return null;
  }
  const chosen = await choose(c, "Which program should commands use by default?", active, programLabel);
  if (!chosen) c.out.info(`This workspace has ${active.length} programs. Pick a default with \`openfiliate programs use <id>\`.`);
  return chosen;
}

async function loginWithApiKey(c, name, apiUrl) {
  let key = String(c.flags["api-key"]);
  if (key === "-") key = (await readStdin(c.io)).trim();
  if (key === "env") key = (c.io.env.OPENFILIATE_API_KEY || "").trim();
  if (/^of_pk_/.test(key)) {
    throw usageError("That is a publishable key (browser only)", "Sign in with a secret key (of_sk_test_… or of_sk_live_…).");
  }
  if (!/^of_sk_(test|live)_[A-Za-z0-9_]+$/.test(key)) {
    throw usageError("That does not look like an OpenFiliate secret key", "Secret keys start with of_sk_test_ or of_sk_live_. Pass `--api-key -` to read it from stdin.");
  }
  assertSecureUrl(apiUrl);
  const ctx = { apiUrl, auth: { type: "api_key", key }, authSource: "flag", mode: keyMode(key), profile: name, programId: null };
  const program = await pickProgram(c, ctx, { preferred: c.flags.program });
  const config = loadConfig(c.io);
  config.profiles[name] = { ...(config.profiles[name] || {}), apiUrl, mode: keyMode(key), auth: { type: "api_key", key }, programId: program ? program.id : null };
  delete config.profiles[name].orgId;
  config.currentProfile = name;
  saveConfig(c.io, config);
  return { profile: name, apiUrl, authType: "api_key", credential: maskSecret(key), mode: keyMode(key), programId: program ? program.id : null };
}

async function loginWithBrowser(c, name, apiUrl, stored) {
  const { io, flags, out } = c;
  if (!io.stdin.isTTY && io.env.CI && io.env.CI !== "false") {
    throw new CliError("Browser sign-in is not possible in CI", {
      exitCode: EXIT.AUTH,
      code: "non_interactive",
      hint: "Set OPENFILIATE_API_KEY=of_sk_test_… in the environment, or run `openfiliate login --api-key -`.",
    });
  }
  const meta = await discover(io, apiUrl);
  const scopes = flags.scopes ? String(flags.scopes).split(/[\s,]+/).filter(Boolean) : flags["read-only"] ? READ_ONLY_SCOPES : DEFAULT_SCOPES;
  const deviceAvailable = typeof meta.device_authorization_endpoint === "string";
  if (flags.device && !deviceAvailable) {
    throw new CliError(`${new URL(apiUrl).host} does not offer device sign-in`, {
      exitCode: EXIT.AUTH,
      code: "device_flow_unavailable",
      hint: "Run `openfiliate login` on a machine with a browser, or `openfiliate login --api-key -`.",
    });
  }
  // Device sign-in (a code approved on any device) when asked for, when no browser should be opened
  // here, or on remote machines (SSH, cloud dev environments) where a browser can't reach this machine.
  if (deviceAvailable && (flags.device || flags["no-browser"] || isRemoteSession(io.env))) {
    const tokens = await deviceSignIn(c, meta, scopes, { openBrowser: Boolean(flags.device) && !flags["no-browser"] && !isRemoteSession(io.env) });
    return finishOAuthLogin(c, name, apiUrl, stored, meta, tokens, scopes);
  }
  const pkce = createPkcePair();
  const state = createState();
  const loop = await startLoopback({ state, timeoutMs: (Number(flags.timeout) || 300) * 1000 });
  const url = buildAuthorizeUrl(meta, {
    redirectUri: loop.redirectUri,
    state,
    codeChallenge: pkce.codeChallenge,
    scopes,
    orgId: flags.workspace,
    programId: flags.program,
  });
  let opened = false;
  if (!flags["no-browser"]) opened = await io.openBrowser(url).catch(() => false);
  if (!opened && deviceAvailable) {
    // No browser here (a headless machine or an agent sandbox): a code approved on any device works.
    loop.close();
    const tokens = await deviceSignIn(c, meta, scopes, { openBrowser: false });
    return finishOAuthLogin(c, name, apiUrl, stored, meta, tokens, scopes);
  }
  if (opened) {
    out.info(`Opened your browser to sign in to ${new URL(apiUrl).host}. Approve access there; choose the workspace (and optionally one program).`);
    out.info(`${out.paintErr.dim("If nothing opened, visit:")} ${url}`);
  } else {
    io.stderr.write(`Open this URL in a browser on this machine to sign in:\n\n  ${url}\n\n`);
    if (canPrompt(c)) {
      io.stderr.write("On another machine? After approving, paste the full URL of the page you were sent to.\n");
      io.prompt("Redirect URL (or wait): ")
        .then((answer) => {
          if (answer && !loop.submitUrl(answer)) io.stderr.write("That URL does not match this sign-in; still waiting for the browser.\n");
        })
        .catch(() => {});
    }
  }
  let code;
  try {
    code = await loop.wait();
  } finally {
    loop.close();
    io.cancelPrompt?.();
  }
  const tokens = await exchangeCode(io, meta, { code, redirectUri: loop.redirectUri, codeVerifier: pkce.codeVerifier });
  return finishOAuthLogin(c, name, apiUrl, stored, meta, tokens, scopes);
}

/**
 * RFC 8628 device sign-in: print the page and code (and, for agents, one JSON line on stderr they can
 * relay), optionally open the page, then poll until the person approves.
 */
async function deviceSignIn(c, meta, scopes, { openBrowser }) {
  const { io, out } = c;
  const start = await startDeviceAuthorization(io, meta, { scopes });
  const minutes = Math.max(1, Math.round(start.expiresIn / 60));
  io.stderr.write(
    `To sign in, open this page on any device and enter the code:\n\n  ${start.verificationUri}\n  Code: ${start.userCode}\n\n` +
      (start.verificationUriComplete ? `Or open ${start.verificationUriComplete}\n` : "") +
      `Only approve it if you started this sign-in. Waiting for approval (the code expires in ${minutes} minutes)…\n`,
  );
  if (out.json || !io.stderr.isTTY) {
    // One machine-readable line for agents running the CLI: what the person has to do.
    io.stderr.write(
      `${JSON.stringify({
        status: "action_required",
        reason: "device_sign_in",
        message: `Ask the user to open ${start.verificationUri} and enter the code ${start.userCode}.`,
        verification_uri: start.verificationUri,
        verification_uri_complete: start.verificationUriComplete,
        user_code: start.userCode,
        expires_in: start.expiresIn,
      })}\n`,
    );
  }
  if (openBrowser && start.verificationUriComplete) await io.openBrowser(start.verificationUriComplete).catch(() => false);
  return pollDeviceToken(io, meta, start);
}

async function finishOAuthLogin(c, name, apiUrl, stored, meta, tokens, scopes) {
  const { io, flags, out } = c;
  const auth = {
    ...tokensToAuth(tokens, io.now(), scopes.join(" ")),
    tokenEndpoint: meta.token_endpoint,
    revocationEndpoint: meta.revocation_endpoint || null,
    userinfoEndpoint: meta.userinfo_endpoint || null,
    ...(meta.resource ? { resource: meta.resource } : {}),
  };
  const mode = flags.live ? "live" : flags.test ? "test" : (stored && stored.mode) || "test";
  const ctx = { apiUrl, auth, authSource: "login", mode, profile: name, programId: null };
  // Who and where: workspace, role and program limit come from /v1/whoami.
  const who = await fetchWhoami(c, ctx).catch((err) => {
    out.warn(`Signed in, but /v1/whoami failed: ${err.message}`);
    return null;
  });
  let email = who && who.credential && who.credential.email ? who.credential.email : null;
  if (who && who.org && who.org.id && !auth.orgId) auth.orgId = who.org.id;
  if (!who && auth.userinfoEndpoint) {
    try {
      const info = await io.fetch(auth.userinfoEndpoint, { headers: { Authorization: `Bearer ${auth.accessToken}`, Accept: "application/json" } });
      if (info.ok) {
        const body = await info.json();
        email = body.email || null;
        if (!auth.orgId && body.org_id) auth.orgId = body.org_id;
      }
    } catch {
      // optional
    }
  }
  const limited = auth.restrictedProgramId || (who && who.credential && who.credential.programId) || null;
  const program = limited ? { id: limited } : await pickProgram(c, ctx, { preferred: flags.program });
  const config = loadConfig(io);
  config.profiles[name] = {
    ...(config.profiles[name] || {}),
    apiUrl,
    mode,
    auth,
    orgId: auth.orgId || null,
    programId: program ? program.id : null,
    email,
  };
  config.currentProfile = name;
  saveConfig(io, config);
  return { profile: name, apiUrl, authType: "oauth", email, orgId: auth.orgId || null, programId: program ? program.id : null, mode, scope: auth.scope };
}

export async function login(c) {
  const config = loadConfig(c.io);
  const name = profileName(c.io, c.flags, config);
  const stored = config.profiles[name];
  const apiUrl = normalizeApiUrl(c.flags.url || c.io.env.OPENFILIATE_API_URL || (stored && stored.apiUrl) || CLOUD_API_URL);
  const result = c.flags["api-key"] !== undefined ? await loginWithApiKey(c, name, apiUrl) : await loginWithBrowser(c, name, apiUrl, stored);
  if (c.out.json) c.out.printJson(result);
  else {
    const who = result.email ? ` as ${result.email}` : "";
    c.out.success(`Signed in${who} (profile "${result.profile}", ${result.mode} mode${result.orgId ? `, workspace ${result.orgId}` : ""}).`);
    c.out.info(result.programId ? `Default program: ${result.programId}` : "No default program yet: `openfiliate programs use <id>`.");
    c.out.info("Next: `openfiliate init` to wire tracking into this project, or `openfiliate doctor` to check the setup.");
  }
  return EXIT.OK;
}

export async function logout(c) {
  const config = loadConfig(c.io);
  const names = c.flags.all ? Object.keys(config.profiles) : [profileName(c.io, c.flags, config)];
  const done = [];
  for (const name of names) {
    const p = config.profiles[name];
    if (!p) continue;
    const auth = p.auth;
    if (auth && auth.type === "oauth" && auth.revocationEndpoint) {
      try {
        assertSecureUrl(auth.revocationEndpoint);
        if (auth.refreshToken) await revokeToken(c.io, auth.revocationEndpoint, auth.refreshToken);
        if (auth.accessToken) await revokeToken(c.io, auth.revocationEndpoint, auth.accessToken);
      } catch {
        // local sign-out still happens
      }
    }
    removeProfile(c.io, name);
    done.push(name);
  }
  if (c.out.json) c.out.printJson({ loggedOut: done });
  else if (!done.length) c.out.info("Not signed in.");
  else c.out.success(`Signed out of ${done.map((n) => `"${n}"`).join(", ")}. Stored credentials were removed${c.flags.all ? "" : " for this profile"}.`);
  if (c.io.env.OPENFILIATE_API_KEY) c.out.warn("OPENFILIATE_API_KEY is still set in your environment.");
  return EXIT.OK;
}

export async function whoami(c) {
  const ctx = resolveContext(c.io, c.flags);
  if (!ctx.auth && ctx.authBlockedBy) throw profileOriginMismatchError(ctx.authBlockedBy, ctx.apiUrl);
  if (!ctx.auth) {
    throw new CliError("You are not signed in", { exitCode: EXIT.AUTH, code: "not_signed_in", hint: "Run `openfiliate login`." });
  }
  const info = {
    profile: ctx.profile,
    apiUrl: ctx.apiUrl,
    mode: ctx.mode,
    authType: ctx.auth.type,
    authSource: ctx.authSource,
    credential: maskSecret(ctx.auth.type === "oauth" ? ctx.auth.accessToken : ctx.auth.key),
    orgId: ctx.orgId,
    programId: ctx.programId,
    email: (ctx.stored && ctx.stored.email) || null,
    scope: ctx.auth.type === "oauth" ? ctx.auth.scope : null,
    configFile: configPath(c.io),
    verified: false,
  };
  try {
    const who = await fetchWhoami(c, ctx);
    if (who) {
      info.verified = true;
      info.orgId = (who.org && who.org.id) || info.orgId;
      info.mode = who.mode || info.mode;
      if (who.credential) {
        info.credentialType = who.credential.type;
        info.role = who.credential.role || null;
        info.scopes = who.credential.scopes || null;
        info.programLimit = who.credential.programId || null;
        if (who.credential.email) info.email = who.credential.email;
      }
      const programs = Array.isArray(who.programs) ? who.programs : [];
      info.programCount = Array.isArray(who.programs) ? programs.length : undefined;
      // With several programs the server has no default (an older one named the oldest): only a chosen one counts.
      const several = !info.programLimit && programs.filter((p) => p.status !== "archived").length > 1;
      const chosen = info.programId;
      info.programId = chosen || (several ? null : who.defaultProgramId) || null;
      const program = programs.find((p) => p.id === info.programId);
      if (program) info.programName = program.name || null;
      info.publishableKey = who.publishableKey || null;
      if (several && (chosen || who.defaultProgramId)) {
        // That key may be another program's.
        const pk = chosen ? await request(c.io, ctx, "GET", "/v1/publishable-key", { query: { programId: chosen }, allowError: true }).catch(() => null) : null;
        info.publishableKey = (pk && pk.status < 400 && pk.body && pk.body.data && pk.body.data.publishableKey) || null;
      }
      if (who.links) info.links = who.links;
    } else {
      const programs = rowsOf((await request(c.io, ctx, "GET", "/v1/programs")).body);
      info.verified = true;
      info.programCount = programs.length;
    }
  } catch (err) {
    info.verified = false;
    info.error = err.message;
    if (c.out.json) c.out.printJson(info);
    throw err;
  }
  if (c.out.json) {
    c.out.printJson(info);
    return EXIT.OK;
  }
  const p = c.out.paint;
  const rows = [
    ["Profile", info.profile],
    ["API", info.apiUrl],
    ["Mode", info.mode === "live" ? p.red("live") : p.green("test")],
    ["Signed in", `${info.authType === "oauth" ? "browser (OAuth)" : "API key"}${info.authSource === "env" ? " from OPENFILIATE_API_KEY" : ""} ${p.dim(info.credential)}`],
    ...(info.email ? [["User", info.email]] : []),
    ...(info.orgId ? [["Workspace", info.orgId]] : []),
    ...(info.role ? [["Role", info.role]] : []),
    ["Program", `${info.programId ? (info.programName ? `${info.programName} ${p.dim(`(${info.programId})`)}` : info.programId) : p.dim(info.programCount > 1 ? "none chosen: pass --program <id>, or openfiliate programs use <id>" : "none (openfiliate programs use <id>)")}${info.programLimit ? p.dim(" (credential limited to this program)") : ""}`],
    ...(info.programCount !== undefined ? [["Programs", String(info.programCount)]] : []),
    ...(info.publishableKey ? [["Browser key", info.publishableKey]] : []),
  ];
  for (const [k, v] of rows) c.out.data(`${p.dim(k.padEnd(10))} ${v}`);
  return EXIT.OK;
}

export async function profiles(c) {
  const sub = c.args._[1] || "list";
  const config = loadConfig(c.io);
  if (sub === "list" || sub === "ls") {
    const rows = Object.entries(config.profiles).map(([name, p]) => ({
      current: name === config.currentProfile ? "*" : "",
      name,
      api: p.apiUrl,
      mode: p.mode || "test",
      auth: p.auth ? (p.auth.type === "oauth" ? "oauth" : "api_key") : "none",
      workspace: p.orgId || "",
      program: p.programId || "",
      user: p.email || "",
    }));
    if (c.out.json) c.out.printJson({ currentProfile: config.currentProfile, profiles: rows });
    else if (!rows.length) c.out.info("No profiles yet. Run `openfiliate login`.");
    else c.out.table(rows, ["current", "name", "api", "mode", "auth", "workspace", "program", "user"]);
    return EXIT.OK;
  }
  const target = c.args._[2];
  if (!target) throw usageError(`Missing profile name`, `Example: openfiliate profiles ${sub} staging`);
  if (!config.profiles[target]) throw usageError(`No profile named "${target}"`, "List them with `openfiliate profiles`.");
  if (sub === "use" || sub === "switch") {
    config.currentProfile = target;
    saveConfig(c.io, config);
    if (c.out.json) c.out.printJson({ currentProfile: target });
    else c.out.success(`Now using profile "${target}".`);
    return EXIT.OK;
  }
  if (sub === "remove" || sub === "rm") {
    removeProfile(c.io, target);
    if (c.out.json) c.out.printJson({ removed: target });
    else c.out.success(`Removed profile "${target}".`);
    return EXIT.OK;
  }
  throw usageError(`Unknown subcommand "profiles ${sub}"`, "Use: profiles [list|use <name>|remove <name>]");
}

export async function mode(c) {
  const ctx = resolveContext(c.io, c.flags);
  const target = c.args._[1];
  if (!target) {
    if (c.out.json) c.out.printJson({ mode: ctx.mode, profile: ctx.profile });
    else c.out.data(ctx.mode);
    return EXIT.OK;
  }
  if (target !== "test" && target !== "live") throw usageError(`Unknown mode "${target}"`, "Use: openfiliate mode test | openfiliate mode live");
  if (ctx.auth && ctx.auth.type === "api_key" && keyMode(ctx.auth.key) && keyMode(ctx.auth.key) !== target) {
    throw new CliError(`This profile signs in with a ${keyMode(ctx.auth.key)} API key`, {
      exitCode: EXIT.USAGE,
      code: "mode_mismatch",
      hint: `Sign in with a ${target} key: openfiliate login --api-key - (paste of_sk_${target}_…)`,
    });
  }
  if (!ctx.stored) throw usageError("No profile to update", "Run `openfiliate login` first.");
  updateProfile(c.io, ctx.profile, { mode: target });
  if (c.out.json) c.out.printJson({ mode: target, profile: ctx.profile });
  else if (target === "live") c.out.warn(`Profile "${ctx.profile}" now works on LIVE data. Commands that create or change things affect real partners and money.`);
  else c.out.success(`Profile "${ctx.profile}" now works on test data.`);
  return EXIT.OK;
}

export async function workspaces(c) {
  const config = loadConfig(c.io);
  const rows = Object.entries(config.profiles)
    .filter(([, p]) => p.orgId || (p.auth && p.auth.type === "api_key"))
    .map(([name, p]) => ({ workspace: p.orgId || "(from API key)", profile: name, current: name === config.currentProfile ? "*" : "", user: p.email || "", api: p.apiUrl }));
  if (c.out.json) c.out.printJson({ workspaces: rows });
  else {
    if (rows.length) c.out.table(rows, ["current", "workspace", "profile", "user", "api"]);
    c.out.info(
      "A sign-in is tied to one workspace, chosen on the approval screen. To add another: `openfiliate login --profile <name>` and pick it there; switch with `openfiliate profiles use <name>`.",
    );
  }
  return EXIT.OK;
}
