/**
 * sandbox — a claimable test workspace on OpenFiliate Cloud without an account
 * (POST /control/sandboxes). The test secret key is saved to a profile (default "sandbox") and is
 * never printed; the claim link goes to the person, who signs in and keeps the workspace.
 */
import { CLOUD_API_URL, loadConfig, normalizeApiUrl, profileName, saveConfig } from "../config.mjs";
import { request } from "../http.mjs";
import { CliError, EXIT, maskSecret, usageError } from "../output.mjs";

function sandboxProfileName(c) {
  const config = loadConfig(c.io);
  return c.flags.profile ? profileName(c.io, c.flags, config) : "sandbox";
}

async function status(c, prof) {
  const ctx = { apiUrl: prof.apiUrl, auth: prof.auth, mode: "test", profile: "sandbox", programId: null };
  const res = await request(c.io, ctx, "GET", "/control/sandboxes/current", { allowError: true });
  if (res.status === 401) return { status: "gone", message: "The sandbox expired and was erased, or its key was revoked." };
  if (res.status >= 400) throw new CliError(`Could not check the sandbox (HTTP ${res.status})`, { exitCode: EXIT.API, code: "sandbox_status_failed" });
  return res.body;
}

function printActionRequired(c, claimUrl, expiresAt) {
  // One machine-readable line for agents running the CLI: what the person has to do.
  c.io.stderr.write(
    `${JSON.stringify({
      status: "action_required",
      reason: "claim_sandbox",
      message: `Give the user this link so they can keep the sandbox workspace: ${claimUrl} (it is erased on ${new Date(expiresAt).toISOString().slice(0, 10)} unless claimed).`,
      claim_url: claimUrl,
      expires_at: new Date(expiresAt).toISOString(),
    })}\n`,
  );
}

async function create(c) {
  const name = sandboxProfileName(c);
  const config = loadConfig(c.io);
  const existing = config.profiles[name];
  if (existing && existing.sandbox && !c.flags.fresh) {
    const s = await status(c, existing).catch(() => null);
    if (s && s.status === "unclaimed") {
      const result = { profile: name, reused: true, orgId: existing.sandbox.orgId, status: "unclaimed", claimUrl: existing.sandbox.claimUrl, expiresAt: existing.sandbox.expiresAt };
      if (c.out.json) c.out.printJson(result);
      else {
        c.out.info(`Using your existing sandbox (profile "${name}"). Pass --fresh for a new one.`);
        c.out.data(`Claim link: ${existing.sandbox.claimUrl}`);
      }
      if (c.out.json || !c.io.stderr.isTTY) printActionRequired(c, existing.sandbox.claimUrl, existing.sandbox.expiresAt);
      return EXIT.OK;
    }
  }
  const apiUrl = normalizeApiUrl(c.flags.url || c.io.env.OPENFILIATE_API_URL || CLOUD_API_URL);
  const body = { source: "openfiliate-cli", ...(c.flags.name ? { name: String(c.flags.name) } : {}) };
  const res = await request(c.io, { apiUrl, auth: null }, "POST", "/control/sandboxes", { noAuth: true, body, allowError: true });
  if (res.status === 404) throw usageError("This server has no sandboxes", "Sandboxes are an OpenFiliate Cloud feature. Self-hosted: openfiliate login --api-key -");
  if (res.status === 429) {
    const msg = res.body && res.body.error ? res.body.error.message : "Too many sandboxes from this address";
    throw new CliError(msg, { exitCode: EXIT.API, code: "sandbox_rate_limited", hint: "Reuse your sandbox (openfiliate sandbox status) or sign in: openfiliate login" });
  }
  if (res.status !== 201 || !res.body || !res.body.testSecretKey) {
    throw new CliError(`Could not create a sandbox (HTTP ${res.status})`, { exitCode: EXIT.API, code: "sandbox_create_failed" });
  }
  const sb = res.body;
  const fresh = loadConfig(c.io);
  fresh.profiles[name] = {
    apiUrl,
    mode: "test",
    auth: { type: "api_key", key: sb.testSecretKey },
    programId: null,
    publishableKey: sb.testPublishableKey,
    sandbox: { orgId: sb.orgId, claimUrl: sb.claimUrl, expiresAt: sb.expiresAt },
  };
  fresh.currentProfile = name;
  saveConfig(c.io, fresh);
  const result = {
    profile: name,
    orgId: sb.orgId,
    mode: "test",
    status: "unclaimed",
    secretKey: maskSecret(sb.testSecretKey),
    publishableKey: sb.testPublishableKey,
    claimUrl: sb.claimUrl,
    expiresAt: sb.expiresAt,
    next: ['openfiliate programs create --name "My program" --site-url https://example.com', 'openfiliate partners create --name "Maya" --handle maya --email maya@example.com --auto-approve', "openfiliate init --yes --write", "openfiliate test conversion"],
  };
  if (c.out.json) c.out.printJson(result);
  else {
    c.out.info(`Created a test sandbox (profile "${name}", now the current profile). The secret key is saved, never printed.`);
    c.out.data(`Publishable key: ${sb.testPublishableKey} (for the whole workspace; each program you create gets its own, which init uses)`);
    c.out.data(`Claim link:      ${sb.claimUrl}`);
    c.out.info(
      `Unclaimed it sends no email and serves no public links, and is erased on ${new Date(sb.expiresAt).toISOString().slice(0, 10)}. ` +
        "Claiming makes you the owner and revokes this key; run `openfiliate login` afterwards.",
    );
    c.out.info('Next: openfiliate programs create --name "My program" --site-url https://example.com');
  }
  if (c.out.json || !c.io.stderr.isTTY) printActionRequired(c, sb.claimUrl, sb.expiresAt);
  return EXIT.OK;
}

export async function sandbox(c) {
  const sub = c.args._[1] || "create";
  if (sub === "create") return create(c);
  const name = sandboxProfileName(c);
  const prof = loadConfig(c.io).profiles[name];
  if (!prof || !prof.sandbox) throw usageError(`No sandbox in profile "${name}"`, "Create one: openfiliate sandbox create");
  if (sub === "status") {
    const s = await status(c, prof);
    const result = { profile: name, orgId: prof.sandbox.orgId, ...s, ...(s.status === "unclaimed" ? { claimUrl: prof.sandbox.claimUrl } : {}) };
    if (c.out.json) c.out.printJson(result);
    else if (s.status === "unclaimed") c.out.data(`Unclaimed. Claim link: ${prof.sandbox.claimUrl} (erased on ${new Date(prof.sandbox.expiresAt).toISOString().slice(0, 10)})`);
    else if (s.status === "claimed") c.out.data("Claimed. The sandbox key was revoked; sign in to keep working: openfiliate login");
    else c.out.data(s.message || s.status);
    return EXIT.OK;
  }
  if (sub === "claim") {
    const url = prof.sandbox.claimUrl;
    if (c.out.json) {
      c.out.printJson({ claimUrl: url });
      return EXIT.OK;
    }
    const opened = c.io.stdout.isTTY && !c.flags["no-browser"] ? await c.io.openBrowser(url).catch(() => false) : false;
    if (opened) c.out.info(`Opened ${url}`);
    else c.out.data(url);
    return EXIT.OK;
  }
  throw usageError(`Unknown subcommand "${sub}"`, "Use: openfiliate sandbox create | status | claim");
}
