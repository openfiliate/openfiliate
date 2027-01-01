/**
 * `doctor`: checks the local setup and the account, and says how to fix what is missing.
 * `test conversion`: a test-mode click → conversion round trip through the real API.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { configPermissions, configPath, keyMode, profileOriginMismatchError, resolveContext } from "../config.mjs";
import { request, rowsOf } from "../http.mjs";
import { sleep } from "../common.mjs";
import { detectFrameworks, detectPaymentProviders, envPlan, FRAMEWORKS, parseEnvFile, saleFunction, webhookPath } from "../frameworks.mjs";
import { CliError, EXIT, usageError } from "../output.mjs";
import { programChoices } from "./auth.mjs";

const SCAN_SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", ".nuxt", ".svelte-kit", ".output", "vendor", ".venv", "venv", "__pycache__", "coverage", ".turbo"]);
const SCAN_EXT = /\.(html?|tsx?|jsx?|mjs|vue|svelte|astro|erb|php|liquid|hbs|njk|jinja2?)$/;
const TRACKER_RE = /\/of\.js\b|OpenFiliateScript|OpenFiliateAnalytics|createOpenFiliateClient|@openfiliate\/sdk-web/;

/** A call that sends a sale: the helper `init` writes, an SDK, or the API itself. */
const SALE_RE = /\b(?:recordConversion|record_conversion|RecordConversion|trackSale|track_sale|TrackSale)\s*\(|\/v1\/conversions\b/;
const SALE_EXT = /\.(tsx?|jsx?|mjs|cjs|vue|svelte|astro|py|rb|php|go|java|kt|cs|rs|ex|exs)$/;
/** Files `init` writes itself: they define the call, so finding it there proves nothing. */
const HELPER_RE = /(?:^|[\\/])(?:openfiliate(?:_client)?\.(?:tsx?|jsx?|mjs|py|rb|go)|OpenFiliate\.php)$/;

/** Looks for the tracking script (of.js or the web SDK) in the project's source files. */
export const findTrackingScript = (dir, limits) => findInSource(dir, TRACKER_RE, SCAN_EXT, limits);

/** Looks for the place where the project sends its sales (not the helper that only defines the call). */
export const findSaleCode = (dir, limits) => findInSource(dir, SALE_RE, SALE_EXT, limits, HELPER_RE);

/** Drops whole-line comments, so a note about the call isn't taken for the call. */
const withoutComments = (text) => text.replace(/^[ \t]*(?:#|\/\/|\/?\*|<!--).*$/gm, "");

function findInSource(dir, pattern, extensions, { maxFiles = 3000, maxDepth = 6 } = {}, skip = null) {
  let seen = 0;
  const walk = (d, depth) => {
    if (depth > maxDepth || seen > maxFiles) return null;
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (SCAN_SKIP.has(e.name) || (e.name.startsWith(".") && e.name !== ".")) continue;
        const hit = walk(path.join(d, e.name), depth + 1);
        if (hit) return hit;
      } else if (extensions.test(e.name) && !(skip && skip.test(e.name))) {
        if (++seen > maxFiles) return null;
        const p = path.join(d, e.name);
        try {
          if (fs.statSync(p).size > 512 * 1024) continue;
          if (pattern.test(withoutComments(fs.readFileSync(p, "utf8")))) return path.relative(dir, p);
        } catch {
          // unreadable
        }
      }
    }
    return null;
  };
  return walk(dir, 0);
}

function nodeOk(version) {
  const [maj, min] = version.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10));
  return maj > 18 || (maj === 18 && min >= 17);
}

export async function doctor(c) {
  const { io, out } = c;
  const checks = [];
  const add = (name, status, detail, hint) => checks.push({ name, status, detail, ...(hint ? { hint } : {}) });

  add("Node.js", nodeOk(process.version) ? "ok" : "fail", process.version, nodeOk(process.version) ? undefined : "Install Node.js 18.17 or newer.");

  const perms = configPermissions(io);
  if (perms === null) add("Config file", "warn", "none yet", "Run `openfiliate login`.");
  else if (io.platform !== "win32" && (perms & 0o077) !== 0) add("Config file", "fail", `${configPath(io)} is readable by others (${perms.toString(8)})`, `chmod 600 ${configPath(io)}`);
  else add("Config file", "ok", configPath(io));

  let ctx = null;
  try {
    ctx = resolveContext(io, c.flags);
  } catch (err) {
    add("Profile", "fail", err.message, err.hint);
  }
  let authed = false;
  let hasEndpoint = false;
  let programs = [];
  if (ctx) {
    if (!ctx.auth && ctx.authBlockedBy) {
      const e = profileOriginMismatchError(ctx.authBlockedBy, ctx.apiUrl);
      add("Signed in", "fail", e.message, e.hint);
    } else if (!ctx.auth) {
      add("Signed in", "fail", "no credentials", "Run `openfiliate login` (or set OPENFILIATE_API_KEY for CI).");
    } else {
      try {
        programs = rowsOf((await request(io, ctx, "GET", "/v1/programs")).body);
        authed = true;
        add("Signed in", "ok", `${ctx.auth.type === "oauth" ? "browser sign-in" : "API key"} on ${new URL(ctx.apiUrl).host} (profile "${ctx.profile}")`);
      } catch (err) {
        add("Signed in", "fail", err.message, err.hint || "Run `openfiliate login` again.");
      }
    }
    add("Mode", ctx.mode === "test" ? "ok" : "warn", ctx.mode, ctx.mode === "live" ? "You are on live data. Use --test (or `openfiliate mode test`) while integrating." : undefined);
    if (ctx.auth && ctx.auth.type === "api_key" && !keyMode(ctx.auth.key)) add("API key", "warn", "key type not recognised", "Secret keys start with of_sk_test_ / of_sk_live_.");
  }

  let program = null;
  if (authed) {
    if (!programs.length) add("Program", "fail", "no programs", 'Create one: openfiliate programs create --name "My program" --site-url https://example.com');
    else {
      program = ctx.programId ? programs.find((p) => p.id === ctx.programId) : programs.length === 1 ? programs[0] : null;
      if (ctx.programId && !program) add("Program", "fail", `${ctx.programId} not found`, "Run `openfiliate programs list` and `openfiliate programs use <id>`.");
      else if (!program) add("Program", "warn", `${programs.length} programs, none chosen`, "Check one: openfiliate doctor --program <id> (or pick a default: openfiliate programs use <id>)");
      else add("Program", program.status === "active" || !program.status ? "ok" : "warn", `${program.name || program.id} (${program.id})${program.status ? `, ${program.status}` : ""}`);
    }
    // Each program has its own key: without one chosen there is nothing to check.
    if (program || programs.length < 2) {
      try {
        const pk = (await request(io, ctx, "GET", "/v1/publishable-key", { query: { programId: program ? program.id : undefined } })).body;
        if (pk && pk.data && pk.data.publishableKey) add("Publishable key", "ok", `${ctx.mode} key available`);
        else add("Publishable key", "fail", `no ${ctx.mode} publishable key`, `openfiliate keys create --key-type publishable --${ctx.mode}${program ? ` --program ${program.id}` : ""}`);
      } catch (err) {
        add("Publishable key", "warn", err.message, err.hint);
      }
    }
    try {
      const hooks = rowsOf((await request(io, ctx, "GET", "/v1/webhooks")).body);
      const active = hooks.filter((h) => !h.status || h.status === "active");
      const paused = hooks.filter((h) => h.status === "paused_failing");
      if (paused.length) add("Webhooks", "warn", `${paused.length} endpoint(s) paused after failures`, `openfiliate webhooks resume ${paused[0].id}`);
      else if (active.length) {
        hasEndpoint = true;
        add("Webhooks", "ok", `${active.length} ${ctx.mode} endpoint(s)`);
        try {
          const recent = rowsOf((await request(io, ctx, "GET", "/v1/webhooks/deliveries", { query: { limit: 20 } })).body);
          const last = recent[0];
          if (!last) add("Webhook events", "warn", "no deliveries yet", "Send one: openfiliate webhooks trigger");
          else if (last.status === "delivered") add("Webhook events", "ok", `last ${last.event_type || "event"} delivered (HTTP ${last.http_status ?? "?"})`);
          else
            add("Webhook events", "warn", `last ${last.event_type || "event"}: ${last.status} (HTTP ${last.http_status ?? "?"})`, "Your endpoint must verify the raw body and answer 2xx. Inspect: openfiliate webhooks deliveries");
        } catch {
          // optional
        }
      }
      else add("Webhooks", "warn", `no ${ctx.mode} endpoints (optional)`, `openfiliate webhooks create --url https://<host>${webhookPath((detectFrameworks(io.cwd)[0] || {}).id)} --write-env`);
    } catch (err) {
      add("Webhooks", "warn", err.message, err.hint);
    }
    if (program) {
      try {
        const st = (await request(io, ctx, "GET", "/v1/setup-status", { query: { programId: program.id } })).body;
        const data = st && st.data ? st.data : st;
        const steps = Array.isArray(data && data.steps) ? data.steps : [];
        const open = steps.filter((s) => !(s.done || s.complete || s.status === "done" || s.status === "complete"));
        if (!steps.length) add("Program setup", "ok", "no checklist");
        else if (!open.length) add("Program setup", "ok", `${steps.length}/${steps.length} steps done`);
        else
          add(
            "Program setup",
            "warn",
            `${steps.length - open.length}/${steps.length} steps done; next: ${open.map((s) => s.title || s.label || s.id).slice(0, 3).join(", ")}`,
            open[0].next || open[0].nextAction || open[0].action || open[0].hint || "See the setup checklist in the console.",
          );
      } catch (err) {
        add("Program setup", "warn", err.message);
      }
    }
  }

  // Local project
  let codeMissing = false;
  const detected = detectFrameworks(io.cwd);
  if (detected.length) {
    const fw = detected[0];
    const def = FRAMEWORKS[fw.id];
    const plan = envPlan(fw.id, { isCloud: ctx ? ctx.isCloud : true, apiUrl: ctx ? ctx.apiUrl : "" });
    const vars = {};
    for (const f of [".env", ".env.local", def.envFile].filter(Boolean)) {
      try {
        Object.assign(vars, parseEnvFile(fs.readFileSync(path.join(io.cwd, f), "utf8")));
      } catch {
        // missing
      }
    }
    Object.assign(vars, Object.fromEntries(Object.entries(io.env).filter(([k]) => k.includes("OPENFILIATE"))));
    const missing = plan.filter((v) => !v.optional && (!vars[v.name] || /REPLACE_ME/.test(vars[v.name])));
    if (missing.length) add(`Project env (${fw.name})`, "warn", `missing ${missing.map((m) => m.name).join(", ")}`, "openfiliate init --yes");
    else add(`Project env (${fw.name})`, "ok", plan.map((v) => v.name).join(", ") || "nothing needed");
    const projectProgram = vars.OPENFILIATE_PROGRAM_ID && !/REPLACE_ME/.test(vars.OPENFILIATE_PROGRAM_ID) ? vars.OPENFILIATE_PROGRAM_ID.trim() : null;
    if (authed && projectProgram && programs.length) {
      const own = programs.find((p) => p.id === projectProgram);
      if (!own) add("Project program", "fail", `OPENFILIATE_PROGRAM_ID is ${projectProgram}, which is not in this workspace`, "Sign in to its workspace, or set the right program in the env file.");
      else if (!program || program.id !== own.id) add("Project program", "warn", `this project is for ${own.name || own.id} (${own.id})${program ? `; the checks above are for ${program.name || program.id}` : ""}`, `openfiliate doctor --program ${own.id}`);
    }
    if (hasEndpoint && def.lang && !vars.OPENFILIATE_WEBHOOK_SECRET) {
      add("Webhook secret", "warn", "OPENFILIATE_WEBHOOK_SECRET is not set here", "Make a new one and save it: openfiliate webhooks rotate-secret <id> --write-env");
    }
    if (/REPLACE_ME/.test(vars.OPENFILIATE_WEBHOOK_SECRET || "")) {
      add("Webhook secret", "fail", "OPENFILIATE_WEBHOOK_SECRET still holds the example value, which anyone could sign events with", "Remove the line, or set it: openfiliate webhooks create --url https://<host>/<path> --write-env");
    }
    const where = findTrackingScript(io.cwd);
    if (where) add("Tracking script", "ok", `found in ${where} (check on the page itself that data-key holds a key)`);
    else {
      codeMissing = true;
      add("Tracking script", "warn", "not found in this project", "Add the tag `openfiliate init` prints to every page. If the website is another project, add it there.");
    }
    if (def.lang) {
      const sale = findSaleCode(io.cwd);
      const providers = detectPaymentProviders(io.cwd);
      if (sale) add("Sales", "ok", `call found in ${sale} (an order placed through the app proves it works)`);
      else if (providers.length) add("Sales", "ok", `no sales sent from this code; ${providers.map((x) => x.name).join(", ")} reports them once connected (console → Integrations)`);
      else {
        codeMissing = true;
        add("Sales", "warn", "nothing here sends a sale yet", `Call ${saleFunction(fw.id)} once an order is paid, or connect your payment provider in the console (Integrations).`);
      }
    }
    const sk = vars.OPENFILIATE_SECRET_KEY;
    if (sk && def.publicEnv && vars[def.publicEnv] && /^of_sk_/.test(vars[def.publicEnv])) {
      add("Key safety", "fail", `${def.publicEnv} holds a secret key`, "Browser variables must hold the publishable key (of_pk_…).");
    }
    if (sk && ctx && keyMode(sk) && keyMode(sk) !== ctx.mode) add("Key mode", "warn", `project uses a ${keyMode(sk)} secret key, CLI is in ${ctx.mode} mode`);
  }

  const failed = checks.filter((x) => x.status === "fail").length;
  const warned = checks.filter((x) => x.status === "warn").length;
  if (out.json) out.printJson({ ok: failed === 0, codeFound: !codeMissing, failed, warnings: warned, checks });
  else {
    const p = out.paint;
    for (const x of checks) {
      const icon = x.status === "ok" ? p.green("✓") : x.status === "warn" ? p.yellow("!") : p.red("✗");
      out.data(`${icon} ${x.name.padEnd(22)} ${x.detail}`);
      if (x.hint && x.status !== "ok") out.data(`  ${p.dim("→")} ${x.hint}`);
    }
    out.data("");
    out.data(failed ? p.red(`${failed} problem(s), ${warned} warning(s).`) : codeMissing ? p.yellow(`Your account is ready, but this project isn't finished: see the ${warned} warning(s) above.`) : warned ? p.yellow(`All required checks passed, ${warned} warning(s).`) : p.green("All checks passed."));
  }
  return failed ? EXIT.CHECK_FAILED : EXIT.OK;
}

/** 980, "USD" → "$9.80"; the plain number when the currency is unknown. */
function money(minor, currency) {
  try {
    const f = new Intl.NumberFormat("en-US", { style: "currency", currency });
    return f.format(Number(minor) / 10 ** f.resolvedOptions().maximumFractionDigits);
  } catch {
    return `${minor} ${currency || ""}`.trim();
  }
}

/** `openfiliate test conversion` — click → conversion round trip in test mode. */
export async function testCommand(c) {
  const what = c.args._[1] || "conversion";
  if (what !== "conversion") throw usageError(`Unknown test "${what}"`, "Use: openfiliate test conversion");
  const { io, out } = c;
  const ctx = resolveContext(io, c.flags);
  if (ctx.mode !== "test") {
    throw new CliError("`test conversion` only runs in test mode (it records a sale)", {
      exitCode: EXIT.USAGE,
      code: "live_mode",
      hint: "Use --test, or sign in with a test key (of_sk_test_…).",
    });
  }
  const steps = [];
  const step = (name, ok, detail) => {
    steps.push({ name, ok, detail });
    if (!out.json) out.info(`${ok ? out.paintErr.green("✓") : out.paintErr.red("✗")} ${name}${detail ? out.paintErr.dim(` — ${detail}`) : ""}`);
  };
  const fail = (name, err) => {
    step(name, false, err.message);
    if (out.json) out.printJson({ ok: false, steps });
    throw err instanceof CliError ? Object.assign(err, { exitCode: err.exitCode === EXIT.API ? EXIT.CHECK_FAILED : err.exitCode }) : err;
  };

  // 1. program
  let program;
  try {
    const programs = rowsOf((await request(io, ctx, "GET", "/v1/programs")).body);
    const wanted = c.flags.program || ctx.programId;
    program = programs.find((p) => p.id === wanted) || (programs.length === 1 && !c.flags.program ? programs[0] : null);
    if (!program && programs.length && c.flags.program) throw usageError(`Program ${c.flags.program} was not found in this workspace`, programChoices(programs));
    if (!program) throw usageError(programs.length ? "Choose a program first" : "No programs yet", programs.length ? programChoices(programs) : 'openfiliate programs create --name "My program" --site-url https://example.com');
    step("Program", true, `${program.name || program.id} (${program.id})`);
  } catch (err) {
    return fail("Program", err);
  }
  // 2. publishable key (the browser credential that records clicks)
  let pk;
  try {
    const body = (await request(io, ctx, "GET", "/v1/publishable-key", { query: { programId: program.id } })).body;
    pk = body && body.data && body.data.publishableKey;
    if (!pk) throw new CliError("No test publishable key", { exitCode: EXIT.CHECK_FAILED, hint: "openfiliate keys create --key-type publishable --test" });
    if (!/^of_pk_test_/.test(pk)) throw new CliError("The publishable key returned is not a test key", { exitCode: EXIT.CHECK_FAILED });
    step("Test publishable key", true);
  } catch (err) {
    return fail("Test publishable key", err);
  }
  // 3. a partner to credit
  let partner;
  try {
    if (c.flags.partner) {
      const rows = rowsOf((await request(io, ctx, "GET", "/v1/affiliates", { query: { programId: program.id, limit: 1000 } })).body);
      partner = rows.find((a) => a.id === c.flags.partner || a.referral_handle === c.flags.partner);
      if (!partner) throw usageError(`Partner ${c.flags.partner} not found in test mode`);
    } else {
      const rows = rowsOf((await request(io, ctx, "GET", "/v1/affiliates", { query: { programId: program.id, status: "active", limit: 1 } })).body);
      partner = rows[0];
      if (!partner) {
        const suffix = crypto.randomBytes(4).toString("hex");
        const created = (
          await request(io, ctx, "POST", "/v1/affiliates", {
            body: { programId: program.id, email: `cli-test-${suffix}@example.com`, displayName: "CLI Test Partner", referralHandle: `cli-test-${suffix}`, autoApprove: true },
          })
        ).body;
        partner = (created && (created.affiliate || created.data)) || created;
      }
    }
    const handle = partner.referral_handle || partner.referralHandle;
    if (!handle) throw new CliError("The partner has no referral handle", { exitCode: EXIT.CHECK_FAILED });
    step("Partner", true, `${handle} (${partner.id})`);
  } catch (err) {
    return fail("Partner", err);
  }
  const handle = partner.referral_handle || partner.referralHandle;
  // 4. click, recorded the way of.js does (publishable key)
  let clickId;
  try {
    const res = await request(io, { ...ctx, auth: null }, "POST", "/v1/sdk/clicks", {
      noAuth: true,
      headers: { Authorization: `Bearer ${pk}` },
      body: { handle, landingUrl: program.primary_landing_url || program.primaryLandingUrl || "https://example.com/?via=" + handle, referrer: null, sub1: "openfiliate-cli" },
    });
    clickId = res.body && (res.body.clickId || (res.body.data && res.body.data.clickId));
    if (!clickId) throw new CliError("The click was accepted but no clickId came back", { exitCode: EXIT.CHECK_FAILED });
    step("Click", true, clickId);
  } catch (err) {
    return fail("Click", err);
  }
  // A sale within 2 seconds of the click is what bots do, and the fraud check rejects it. People take longer.
  await sleep(io, 2500);
  // 5. conversion from "your server"
  let conversion;
  let commission = null;
  const orderId = `cli_test_${crypto.randomBytes(6).toString("hex")}`;
  try {
    const body = {
      programId: program.id,
      externalEventId: orderId,
      externalOrderId: orderId,
      customerExternalId: `cli_customer_${crypto.randomBytes(4).toString("hex")}`,
      grossAmountMinor: Number(c.flags.amount) || 4900,
      currency: String(c.flags.currency || program.currency || "USD").toUpperCase(),
      clickId,
      eventKind: "one_time",
    };
    const res = (await request(io, ctx, "POST", "/v1/conversions", { body, idempotencyKey: orderId })).body;
    conversion = (res && (res.conversion || res.data)) || res;
    commission = res && Array.isArray(res.commissions) && res.commissions.length ? res.commissions[0] : null;
    const attributedTo = conversion && (conversion.affiliate_id || conversion.affiliateId);
    const attributed = res && res.attributed !== false && attributedTo === partner.id;
    if (!attributed) {
      throw new CliError(`The conversion was recorded but not credited to ${handle}${attributedTo ? ` (went to ${attributedTo})` : ""}`, {
        exitCode: EXIT.CHECK_FAILED,
        hint: "Check the program's attribution rules and that the partner is active.",
      });
    }
    if (conversion.status === "rejected") {
      const why = res && Array.isArray(res.warnings) ? res.warnings.find((w) => w.code === "conversion_rejected") : null;
      throw new CliError(why ? why.message : "The sale was credited but the fraud checks rejected it, so no commission was created", {
        exitCode: EXIT.CHECK_FAILED,
        hint: "Open the order in the console (Orders) to see which signals added up.",
      });
    }
    step("Conversion", true, `${conversion.id} credited to ${handle}${conversion.status === "flagged_hold" ? ", held for review" : ""}`);
  } catch (err) {
    return fail("Conversion", err);
  }
  const earned = commission ? Number(commission.amount_minor ?? commission.amountMinor ?? 0) : 0;
  if (earned > 0) step("Commission", true, `${money(earned, commission.currency || conversion.base_currency || program.currency)} for ${handle}`);
  else step("Commission", false, "none: no commission rule covers this sale (see Program → Commission in the console)");
  if (out.json) out.printJson({ ok: true, programId: program.id, partnerId: partner.id, clickId, conversionId: conversion.id, orderId, commission, steps });
  else out.success(`Round trip works: click ${clickId} → conversion ${conversion.id} credited to ${handle} in ${program.name || program.id} (test mode).`);
  return EXIT.OK;
}
