#!/usr/bin/env node
/**
 * `create-openfiliate` — Self-Hosted Bootstrap & Lossless OSS -> Cloud Migration CLI.
 * Not published to npm; run it from a clone of the repository.
 * Usage:
 *   node cli/create-openfiliate/src/cli.mjs init [dir] [--name my-affiliates] [--force]
 *   node cli/create-openfiliate/src/cli.mjs doctor
 *   OPENFILIATE_TOKEN=of_sk_live_... node cli/create-openfiliate/src/cli.mjs export --url https://my-affiliates.workers.dev --out ./snapshot.json
 *   OPENFILIATE_CLOUD_TOKEN=... node cli/create-openfiliate/src/cli.mjs import-cloud --url https://app.openfiliate.com --org org_... --in ./snapshot.json
 * (--token also works, but it ends up in shell history and is visible to other users in `ps`.)
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";

function hasFlag(flag) {
  return process.argv.includes(flag) || process.argv.some((a) => a === `${flag}=true` || a === `${flag}=1`);
}

function arg(flag, fallback = "") {
  const eqPrefix = `${flag}=`;
  const inline = process.argv.find((a) => a.startsWith(eqPrefix));
  if (inline !== undefined) {
    const val = inline.slice(eqPrefix.length);
    return val !== "" ? val : fallback;
  }
  const idx = process.argv.indexOf(flag);
  const next = idx !== -1 ? process.argv[idx + 1] : undefined;
  return next && !next.startsWith("--") ? next : fallback;
}

function isLoopbackHost(hostname) {
  const h = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "::1";
}

function assertSecureRemoteUrl(rawUrl, token) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    console.error(`Invalid URL: ${rawUrl}`);
    process.exit(1);
  }
  // Any credential (secret keys of either environment, OAuth tokens) only travels over HTTPS,
  // except to a loopback development server.
  if (token && parsed.protocol !== "https:" && !isLoopbackHost(parsed.hostname)) {
    console.error(`Refusing to send credentials over non-HTTPS URL: ${rawUrl}`);
    process.exit(1);
  }
  return parsed.toString().replace(/\/$/, "");
}

function checkNodeMin(minMajor = 22, minMinor = 18) {
  const [maj = 0, min = 0] = process.versions.node.split(".").map((n) => Number.parseInt(n, 10));
  return maj > minMajor || (maj === minMajor && min >= minMinor);
}

const cmd = process.argv[2] ?? "help";

if (cmd === "doctor") {
  const nodeVer = process.version;
  const nodeOk = checkNodeMin(22, 18);
  let cfVer = "not installed";
  try {
    cfVer = execSync("cf --version", { encoding: "utf8" }).trim().split("\n").pop() ?? "installed";
  } catch {
    try {
      cfVer = execSync("npx wrangler --version", { encoding: "utf8" }).trim().split("\n").pop() ?? "installed";
    } catch {
      // ignore
    }
  }
  console.log(
    JSON.stringify(
      {
        node: nodeVer,
        nodeSupported: nodeOk,
        cfCli: cfVer,
        ready: nodeOk && cfVer !== "not installed",
      },
      null,
      2,
    ),
  );
} else if (cmd === "init" || cmd === "create") {
  const force = hasFlag("--force");
  const targetDir = path.resolve(
    process.cwd(),
    arg("--dir", process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : "openfiliate-self-host"),
  );
  const appName = arg("--name", path.basename(targetDir));
  fs.mkdirSync(path.join(targetDir, "src"), { recursive: true });
  const signingSecret = `of_sec_${crypto.randomBytes(24).toString("hex")}`;
  const wranglerJsonc = {
    name: appName,
    main: "src/index.ts",
    compatibility_date: "2026-12-05",
    compatibility_flags: ["nodejs_compat"],
    placement: {
      mode: "smart",
    },
    observability: {
      enabled: true,
      logs: { enabled: true, head_sampling_rate: 1 },
      traces: { enabled: true, head_sampling_rate: 0.25 },
    },
    triggers: {
      crons: ["0 * * * *"],
    },
    d1_databases: [
      {
        binding: "DB",
        database_name: `${appName}-db`,
        database_id: "00000000-0000-0000-0000-000000000000",
        migrations_dir: "migrations",
      },
    ],
    // Workers AI: optional advisory scoring of partner applications and the recruiting-page draft.
    ai: { binding: "AI" },
    r2_buckets: [{ binding: "ASSETS_R2", bucket_name: `${appName}-assets` }],
    kv_namespaces: [{ binding: "CACHE_KV", id: "00000000000000000000000000000000" }],
    queues: {
      producers: [{ binding: "EVENTS_QUEUE", queue: `${appName}-events` }],
      consumers: [{ queue: `${appName}-events`, dead_letter_queue: `${appName}-events-dlq` }],
    },
    durable_objects: {
      bindings: [
        { name: "LEDGER_DO", class_name: "ProgramLedgerDO" },
        { name: "COUPON_DO", class_name: "CouponCoordinatorDO" },
        { name: "LIVE_DO", class_name: "LiveStreamDO" },
      ],
    },
    migrations: [{ tag: "v1", new_sqlite_classes: ["ProgramLedgerDO", "CouponCoordinatorDO", "LiveStreamDO"] }],
    workflows: [
      { name: `${appName}-maturation`, binding: "MATURATION_WF", class_name: "CommissionMaturationWorkflow" },
      { name: `${appName}-payout-export`, binding: "PAYOUT_WF", class_name: "PayoutExportWorkflow" },
      { name: `${appName}-partner-lifecycle`, binding: "PARTNER_WF", class_name: "PartnerLifecycleWorkflow" },
      { name: `${appName}-webhook-delivery`, binding: "WEBHOOK_WF", class_name: "WebhookDeliveryWorkflow" },
    ],
  };
  const pkgJson = {
    name: appName,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      dev: "wrangler dev",
      deploy: "wrangler deploy",
      types: "wrangler types",
    },
    dependencies: {
      "@openfiliate/self-host": "^1.0.0",
    },
    devDependencies: {
      wrangler: "^4.10.0",
    },
  };
  const indexTs = `export {
  default,
  CouponCoordinatorDO,
  ProgramLedgerDO,
  LiveStreamDO,
  CommissionMaturationWorkflow,
  PayoutExportWorkflow,
  PartnerLifecycleWorkflow,
  WebhookDeliveryWorkflow,
} from "@openfiliate/self-host";
`;
  const writtenFiles = [];
  const preservedFiles = [];

  const wranglerPath = path.join(targetDir, "wrangler.jsonc");
  if (!fs.existsSync(wranglerPath) || force) {
    fs.writeFileSync(wranglerPath, `${JSON.stringify(wranglerJsonc, null, 2)}\n`, "utf8");
    writtenFiles.push("wrangler.jsonc");
  } else {
    preservedFiles.push("wrangler.jsonc");
  }

  // Never overwrite an existing project's files unless --force is given (running `init .` inside
  // an existing app must not destroy its package.json or entry point).
  const writeIfAbsent = (relPath, contents, opts) => {
    const abs = path.join(targetDir, relPath);
    if (fs.existsSync(abs) && !force) {
      preservedFiles.push(relPath);
      return;
    }
    fs.writeFileSync(abs, contents, opts ?? "utf8");
    writtenFiles.push(relPath);
  };
  writeIfAbsent("package.json", `${JSON.stringify(pkgJson, null, 2)}\n`);
  writeIfAbsent("src/index.ts", indexTs);

  const devVarsPath = path.join(targetDir, ".dev.vars");
  if (!fs.existsSync(devVarsPath) || force) {
    fs.writeFileSync(devVarsPath, `SIGNING_SECRET=${signingSecret}\n`, { encoding: "utf8", mode: 0o600 });
    // `mode` only applies when the file is created; an overwritten file keeps its old permissions.
    fs.chmodSync(devVarsPath, 0o600);
    writtenFiles.push(".dev.vars");
  } else {
    preservedFiles.push(".dev.vars");
  }

  writeIfAbsent(".gitignore", "node_modules/\n.wrangler/\n.cloudflare/\n.dev.vars*\n.env*\ndist/\n");

  console.log(
    JSON.stringify(
      {
        initialized: true,
        directory: targetDir,
        files: writtenFiles,
        ...(preservedFiles.length > 0 ? { preservedFiles } : {}),
        nextSteps: [
          `cd ${path.basename(targetDir)}`,
          "pnpm install",
          `npx wrangler d1 create ${appName}-db   # paste the printed database_id into wrangler.jsonc`,
          "npx wrangler kv namespace create CACHE_KV   # paste the printed id into wrangler.jsonc",
          `npx wrangler r2 bucket create ${appName}-assets`,
          `npx wrangler queues create ${appName}-events && npx wrangler queues create ${appName}-events-dlq`,
          "npx wrangler secret put SIGNING_SECRET",
          "npx wrangler secret put SETUP_TOKEN",
          "pnpm run deploy",
        ],
      },
      null,
      2,
    ),
  );
} else if (cmd === "export") {
  const token = arg("--token", process.env.OPENFILIATE_TOKEN ?? "");
  const baseUrl = assertSecureRemoteUrl(arg("--url", "http://localhost:8787"), token);
  const outPath = arg("--out", "openfiliate-export.json");
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${baseUrl}/v1/export-bundle`, {
    headers,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    console.error(`Export failed (${res.status}): ${await res.text()}`);
    process.exit(1);
  }
  const text = await res.text();
  fs.writeFileSync(outPath, text, { encoding: "utf8", mode: 0o600 });
  // The export holds partner PII and payout details: owner-only, even when overwriting a file.
  fs.chmodSync(outPath, 0o600);
  const parsed = JSON.parse(text);
  console.log(
    JSON.stringify(
      {
        exported: true,
        outPath,
        version: parsed.version,
        checksum: parsed.checksum,
        ledgerPrograms: Object.keys(parsed.ledgerStates ?? {}).length,
      },
      null,
      2,
    ),
  );
} else if (cmd === "import-cloud") {
  // Only the Cloud token is used here; the self-host key (OPENFILIATE_TOKEN) is never sent to the
  // Cloud URL.
  const token = arg("--token", process.env.OPENFILIATE_CLOUD_TOKEN ?? "");
  const cloudUrl = assertSecureRemoteUrl(arg("--url", "http://localhost:8788"), token);
  const orgId = arg("--org");
  const inPath = arg("--in", "openfiliate-export.json");
  if (!orgId) {
    console.error("Missing required --org <ORG_ID>");
    process.exit(1);
  }
  const snapshot = fs.readFileSync(inPath, "utf8");
  const res = await fetch(`${cloudUrl}/control/orgs/${encodeURIComponent(orgId)}/import-oss`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: snapshot,
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.text();
  if (!res.ok) {
    console.error(`Cloud import failed (${res.status}): ${body}`);
    process.exit(1);
  }
  console.log(body);
} else {
  console.log(`OpenFiliate CLI
Commands:
  init [--dir <DIR>] [--name <WORKER_NAME>] [--force]                 Scaffold a self-hosted OpenFiliate Worker project
  doctor                                                              Verify Node >= 22.18 and Cloudflare CLI
  export --url <URL> --out <FILE>                                     Export signed v1.2 OSS snapshot (key from OPENFILIATE_TOKEN)
  import-cloud --url <URL> --org <ORG> --in <FILE>                    Hydrate snapshot into OpenFiliate Cloud (token from OPENFILIATE_CLOUD_TOKEN)

Credentials: set OPENFILIATE_TOKEN / OPENFILIATE_CLOUD_TOKEN in the environment. --token <KEY> also
works, but it is saved in shell history and visible to other users in the process list.

Integrating an app (login, init, webhooks, MCP)? Use the developer CLI: npx @openfiliate/cli --help`);
}
