/**
 * Profiles and credentials, stored in `~/.config/openfiliate/config.json` (or
 * `$OPENFILIATE_CONFIG_DIR`, `$XDG_CONFIG_HOME/openfiliate`, `%APPDATA%\openfiliate`).
 * The directory is created 0700 and the file is always rewritten with 0600 permissions.
 *
 * Shape:
 * {
 *   "version": 1,
 *   "currentProfile": "default",
 *   "profiles": {
 *     "default": {
 *       "apiUrl": "https://app.openfiliate.com",
 *       "mode": "test",
 *       "programId": "prg_…",
 *       "orgId": "org_…",
 *       "auth": { "type": "oauth", "accessToken": "of_oat_…", "refreshToken": "of_ort_…", "expiresAt": 0, "scope": "…" }
 *              | { "type": "api_key", "key": "of_sk_test_…" }
 *     }
 *   }
 * }
 */
import fs from "node:fs";
import path from "node:path";
import { CliError, EXIT, usageError } from "./output.mjs";

export const CLOUD_API_URL = "https://app.openfiliate.com";
export const CLOUD_CONSOLE_URL = "https://app.openfiliate.com/app";
export const CLOUD_TRACKING_URL = "https://t.openfiliate.com";
export const DOCS_URL = "https://docs.openfiliate.com";
export const OAUTH_CLIENT_ID = "openfiliate-cli";

export function configDir(io) {
  const env = io.env;
  if (env.OPENFILIATE_CONFIG_DIR) return env.OPENFILIATE_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, "openfiliate");
  if (io.platform === "win32" && env.APPDATA) return path.join(env.APPDATA, "openfiliate");
  return path.join(io.homedir, ".config", "openfiliate");
}

export function configPath(io) {
  return path.join(configDir(io), "config.json");
}

const emptyConfig = () => ({ version: 1, currentProfile: "default", profiles: {} });

export function loadConfig(io) {
  const file = configPath(io);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return emptyConfig();
    throw new CliError(`Could not read ${file}: ${err.message}`);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.profiles !== "object") return emptyConfig();
    return { ...emptyConfig(), ...parsed };
  } catch {
    throw new CliError(`${file} is not valid JSON`, { hint: `Fix or delete the file, then run \`openfiliate login\` again.` });
  }
}

/** Writes the config atomically with 0600 permissions (directory 0700). */
export function saveConfig(io, config) {
  const dir = configDir(io);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // best effort (e.g. Windows)
  }
  const file = configPath(io);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    // best effort
  }
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // best effort
  }
}

/** Returns the octal permission bits of the config file, or null when it does not exist. */
export function configPermissions(io) {
  try {
    return fs.statSync(configPath(io)).mode & 0o777;
  } catch {
    return null;
  }
}

const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function profileName(io, flags, config) {
  const name = flags.profile || io.env.OPENFILIATE_PROFILE || config.currentProfile || "default";
  if (!PROFILE_NAME_RE.test(name)) throw usageError(`Invalid profile name "${name}"`, "Use letters, digits, dot, dash or underscore.");
  return name;
}

export function normalizeApiUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw usageError(`Invalid URL: ${raw}`, "Pass the base URL of your OpenFiliate instance, e.g. --url https://affiliates.example.com");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw usageError(`Unsupported URL scheme in ${raw}`);
  if (u.username || u.password) throw usageError("The URL must not contain a username or password");
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

export function isLoopbackHost(hostname) {
  const h = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "::1";
}

/** Credentials only travel over HTTPS, except to a development server on this machine. */
export function assertSecureUrl(url) {
  const u = new URL(url);
  if (u.protocol !== "https:" && !isLoopbackHost(u.hostname)) {
    throw new CliError(`Refusing to send credentials to a non-HTTPS URL: ${u.origin}`, {
      exitCode: EXIT.USAGE,
      code: "insecure_url",
      hint: "Use https:// (plain http is only allowed for localhost).",
    });
  }
}

export function keyMode(key) {
  if (/^of_(sk|pk)_test_/.test(key)) return "test";
  if (/^of_(sk|pk)_live_/.test(key)) return "live";
  return null;
}

/** The error for stored credentials that belong to another server than the one requested. */
export function profileOriginMismatchError(storedOrigin, targetUrl) {
  const target = new URL(targetUrl).origin;
  return new CliError(`This profile is signed in to ${storedOrigin}, not ${target}`, {
    exitCode: EXIT.AUTH,
    code: "profile_origin_mismatch",
    hint: `Run \`openfiliate login --url ${target}\` (or set OPENFILIATE_API_KEY) to use another server. Stored credentials are only sent to the server they were issued by.`,
  });
}

/**
 * Resolves the effective settings for this invocation: profile from config, overridden by
 * environment variables (OPENFILIATE_API_KEY, OPENFILIATE_API_URL, OPENFILIATE_PROGRAM_ID,
 * OPENFILIATE_MODE) and flags (--url, --program, --test/--live).
 *
 * Stored credentials (OAuth token or stored API key) are only used for the origin they were saved
 * with: when --url / OPENFILIATE_API_URL points elsewhere they are withheld (`authBlockedBy` names
 * the stored origin) and authenticated calls fail with `profile_origin_mismatch`. An explicit
 * OPENFILIATE_API_KEY from the environment is used for whatever URL was requested.
 */
export function resolveContext(io, flags) {
  const config = loadConfig(io);
  const name = profileName(io, flags, config);
  const stored = config.profiles[name] || null;
  const envKey = (io.env.OPENFILIATE_API_KEY || "").trim();
  const apiUrl = normalizeApiUrl(flags.url || io.env.OPENFILIATE_API_URL || (stored && stored.apiUrl) || CLOUD_API_URL);
  let auth = stored && stored.auth ? stored.auth : null;
  let authSource = auth ? "profile" : "none";
  let authBlockedBy = null;
  if (auth) {
    const storedOrigin = new URL(normalizeApiUrl((stored && stored.apiUrl) || CLOUD_API_URL)).origin;
    if (storedOrigin !== new URL(apiUrl).origin) {
      authBlockedBy = storedOrigin;
      auth = null;
      authSource = "none";
    }
  }
  if (envKey) {
    auth = { type: "api_key", key: envKey };
    authSource = "env";
    authBlockedBy = null;
  }
  if (flags.test && flags.live) throw usageError("Pass either --test or --live, not both");
  const requestedMode = flags.test ? "test" : flags.live ? "live" : io.env.OPENFILIATE_MODE || (stored && stored.mode) || "test";
  if (requestedMode !== "test" && requestedMode !== "live") throw usageError(`Unknown mode "${requestedMode}"`, "Use test or live.");
  let mode = requestedMode;
  if (auth && auth.type === "api_key") {
    const km = keyMode(auth.key);
    if (km) {
      const explicit = flags.test || flags.live || io.env.OPENFILIATE_MODE;
      if (explicit && km !== requestedMode) {
        throw new CliError(`This is a ${km} API key, so it cannot work in ${requestedMode} mode`, {
          exitCode: EXIT.USAGE,
          code: "mode_mismatch",
          hint: `Use a ${requestedMode} key (of_sk_${requestedMode}_…), or drop --${requestedMode}.`,
        });
      }
      mode = km;
    }
  }
  const programId = flags.program || io.env.OPENFILIATE_PROGRAM_ID || (stored && stored.programId) || null;
  return {
    config,
    profile: name,
    stored,
    apiUrl,
    auth,
    authSource,
    authBlockedBy,
    mode,
    programId,
    orgId: (stored && stored.orgId) || (auth && auth.orgId) || null,
    isCloud: new URL(apiUrl).host === new URL(CLOUD_API_URL).host,
  };
}

/** Saves changes to one profile, merging with what is on disk. */
export function updateProfile(io, name, patch) {
  const config = loadConfig(io);
  const prev = config.profiles[name] || {};
  config.profiles[name] = { ...prev, ...patch };
  if (!config.currentProfile || !config.profiles[config.currentProfile]) config.currentProfile = name;
  saveConfig(io, config);
  return config.profiles[name];
}

const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 45_000;

/**
 * Runs `fn` while no other `openfiliate` process renews a sign-in of the same config file. A lock left behind by
 * a process that died is taken over after a minute; a lock that can't be had in time is an error, because going
 * on without it would send a refresh token another process has just used, which ends the whole sign-in.
 */
export async function withConfigLock(io, fn) {
  const file = `${configPath(io)}.lock`;
  const mine = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const giveUpAt = Date.now() + LOCK_WAIT_MS;
  fs.mkdirSync(configDir(io), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      fs.writeFileSync(file, mine, { flag: "wx", mode: 0o600 });
      break;
    } catch (err) {
      // Windows answers EPERM while the file is being deleted.
      if (err.code !== "EEXIST" && err.code !== "EPERM") throw new CliError(`Could not write ${file}: ${err.message}`);
    }
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) {
        // Renaming is atomic: of several processes that see the old lock, one moves it away.
        const old = `${file}.${mine}`;
        fs.renameSync(file, old);
        // Another process may have replaced the old lock in between: then this is its new one, and goes back.
        if (Date.now() - fs.statSync(old).mtimeMs <= LOCK_STALE_MS) {
          try {
            fs.linkSync(old, file);
          } catch {
            // a third process has the lock by now
          }
        }
        fs.rmSync(old, { force: true });
        continue;
      }
    } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "EPERM") throw err;
    }
    if (Date.now() > giveUpAt) {
      throw new CliError("Another openfiliate command is still renewing the sign-in", { code: "sign_in_busy", hint: `Try again. If no other command runs, delete ${file}.` });
    }
    await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 50));
  }
  try {
    return await fn();
  } finally {
    try {
      if (fs.readFileSync(file, "utf8") === mine) fs.rmSync(file, { force: true });
    } catch {
      // already gone
    }
  }
}

export function removeProfile(io, name) {
  const config = loadConfig(io);
  delete config.profiles[name];
  if (config.currentProfile === name) config.currentProfile = Object.keys(config.profiles)[0] || "default";
  saveConfig(io, config);
}

export function consoleUrl(apiUrl) {
  return new URL(apiUrl).host === new URL(CLOUD_API_URL).host ? CLOUD_CONSOLE_URL : `${apiUrl}/app`;
}

export function trackingUrl(apiUrl) {
  return new URL(apiUrl).host === new URL(CLOUD_API_URL).host ? CLOUD_TRACKING_URL : apiUrl;
}
