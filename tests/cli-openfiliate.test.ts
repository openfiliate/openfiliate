/**
 * The `openfiliate` developer CLI (cli/openfiliate): argument parsing, config permissions,
 * OAuth PKCE/state + loopback login, token refresh, webhook signing that the engine's verifier
 * accepts, framework detection, JSON output, non-TTY behaviour and exit codes.
 * All HTTP is mocked except the CLI's own loopback listener on 127.0.0.1.
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { run } from "../cli/openfiliate/src/cli.mjs";
import { parseArgs, parseFields } from "../cli/openfiliate/src/args.mjs";
import { loadConfig, saveConfig, configPath } from "../cli/openfiliate/src/config.mjs";
import { buildAuthorizeUrl, createPkcePair, createState, startLoopback, statesMatch } from "../cli/openfiliate/src/oauth.mjs";
import { buildEnvelope, deliveryHeaders, signatureHeader, standardWebhookHeaders, verifySignatureHeader } from "../cli/openfiliate/src/webhook-sign.mjs";
import { clientSnippet, detectFrameworks, envLoadingHint, FRAMEWORKS, saleFunction, serverFiles, serverRenderedSnippet } from "../cli/openfiliate/src/frameworks.mjs";
import { createBridge, mcpClientConfig } from "../cli/openfiliate/src/commands/mcp.mjs";
import { completionScript } from "../cli/openfiliate/src/commands/misc.mjs";
import { verifyStandardWebhookHeaders, verifyWebhookHeader } from "../packages/core/src/crypto.js";
import { WEBHOOK_EVENT_TYPES } from "../packages/core/src/webhook-events.js";
import { OpenFiliateServer } from "../sdks/sdk-server/src/index.js";
import { WEBHOOK_EVENTS } from "../cli/openfiliate/src/webhook-sign.mjs";

const API = "https://app.openfiliate.com";
const SK_TEST = "of_sk_test_clitestsecretkey000000000001";
const PK_TEST = "of_pk_test_clitestpublishable0000000001";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "of-cli-test-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

type FetchHandler = (url: URL, init: RequestInit & { headers?: Record<string, string> }) => Response | Promise<Response> | undefined | null;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function makeIo(opts: {
  env?: Record<string, string>;
  tty?: boolean;
  cwd?: string;
  fetch?: FetchHandler;
  answers?: string[];
  stdin?: string;
  openBrowser?: (url: string) => Promise<boolean>;
  now?: () => number;
} = {}) {
  const out = { stdout: "", stderr: "" };
  const calls: Array<{ url: URL; method: string; headers: Record<string, string>; body: string }> = [];
  const prompts: string[] = [];
  const io = {
    env: { OPENFILIATE_CONFIG_DIR: path.join(tmp, "config"), NO_COLOR: "1", ...(opts.env ?? {}) } as Record<string, string>,
    stdout: { isTTY: Boolean(opts.tty), write: (s: string) => ((out.stdout += s), true) },
    stderr: { isTTY: Boolean(opts.tty), write: (s: string) => ((out.stderr += s), true) },
    stdin: { isTTY: Boolean(opts.tty) },
    readStdin: async () => opts.stdin ?? "",
    cwd: opts.cwd ?? tmp,
    homedir: path.join(tmp, "home"),
    platform: process.platform,
    now: opts.now ?? (() => Date.now()),
    sleep: async () => {},
    aborted: () => false,
    prompt: async (q: string) => {
      prompts.push(q);
      return opts.answers?.shift() ?? "";
    },
    openBrowser: opts.openBrowser ?? (async () => false),
    fetch: async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const headers = Object.fromEntries(Object.entries((init.headers as Record<string, string>) ?? {}));
      const body = typeof init.body === "string" ? init.body : "";
      calls.push({ url, method: (init.method ?? "GET").toUpperCase(), headers, body });
      const res = await opts.fetch?.(url, { ...init, headers });
      if (res) return res;
      throw new Error(`unexpected fetch ${init.method ?? "GET"} ${url}`);
    },
  };
  return { io, out, calls, prompts };
}

function seedProfile(profile: Record<string, unknown>, name = "default") {
  const dir = path.join(tmp, "config");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ version: 1, currentProfile: name, profiles: { [name]: profile } }), { mode: 0o600 });
}

const readCfg = () => JSON.parse(fs.readFileSync(path.join(tmp, "config", "config.json"), "utf8"));

describe("argument parsing", () => {
  it("accepts flags anywhere, inline values, short aliases, repeatable fields and --", () => {
    const a = parseArgs(["partners", "--json", "list", "--limit=5", "-p", "staging", "-F", "a=1", "-F", "b.c=true", "--no-browser", "--", "--literal"]);
    expect(a._).toEqual(["partners", "list", "--literal"]);
    expect(a.flags).toMatchObject({ json: true, limit: "5", profile: "staging", field: ["a=1", "b.c=true"], browser: false, "no-browser": true });
    expect(parseFields(["a=1", "b.c=true", "s=hello", "n=null", "raw:=[1,2]"])).toEqual({ a: 1, b: { c: true }, s: "hello", n: null, raw: [1, 2] });
  });

  it("reports a missing flag value and unknown commands as usage errors (exit 2)", async () => {
    expect(() => parseArgs(["login", "--url"])).toThrow(/needs a value/);
    const { io, out } = makeIo();
    expect(await run(["login", "--url"], io)).toBe(2);
    expect(out.stderr).toContain("--url needs a value");
    const t = makeIo();
    expect(await run(["webhoks"], t.io)).toBe(2);
    expect(t.out.stderr).toMatch(/Did you mean `openfiliate webhooks`/);
  });

  it("prints version and help with examples for every command", async () => {
    const v = makeIo();
    expect(await run(["--version"], v.io)).toBe(0);
    expect(v.out.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    for (const cmd of ["login", "init", "api", "webhooks", "test", "doctor", "mcp", "skills", "programs", "partners", "links", "conversions", "commissions", "payouts", "coupons", "keys", "logs", "open", "completion", "update", "profiles", "mode", "whoami", "logout", "workspaces"]) {
      const h = makeIo();
      expect(await run([cmd, "--help"], h.io)).toBe(0);
      expect(h.out.stdout, cmd).toMatch(/Examples\n\s+\$ /);
    }
  });

  it("generates bash, zsh and fish completion for both bin names", () => {
    for (const shell of ["bash", "zsh", "fish"]) {
      const s = completionScript(shell);
      expect(s).toContain("webhooks");
      expect(s).toContain("ofl");
    }
  });
});

describe("config file", () => {
  it("is written 0600 in a 0700 directory and survives a round trip", () => {
    const { io } = makeIo();
    saveConfig(io, { version: 1, currentProfile: "default", profiles: { default: { apiUrl: API, auth: { type: "api_key", key: SK_TEST } } } });
    if (process.platform !== "win32") {
      expect(fs.statSync(configPath(io)).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(configPath(io))).mode & 0o777).toBe(0o700);
    }
    expect(loadConfig(io).profiles.default.auth.key).toBe(SK_TEST);
    // Rewriting a file that was loosened puts it back to 0600.
    fs.chmodSync(configPath(io), 0o644);
    saveConfig(io, loadConfig(io));
    if (process.platform !== "win32") expect(fs.statSync(configPath(io)).mode & 0o777).toBe(0o600);
  });

  it("api-key login verifies the key, stores it 0600 and never prints it", async () => {
    const { io, out, calls } = makeIo({
      stdin: `${SK_TEST}\n`,
      fetch: (url, init) => {
        if (url.pathname === "/v1/programs") {
          expect(init.headers?.Authorization).toBe(`Bearer ${SK_TEST}`);
          return json({ data: [{ id: "prg_1", name: "Acme", status: "active" }] });
        }
      },
    });
    expect(await run(["login", "--api-key", "-", "--json"], io)).toBe(0);
    const cfg = readCfg();
    expect(cfg.profiles.default).toMatchObject({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });
    if (process.platform !== "win32") expect(fs.statSync(path.join(tmp, "config", "config.json")).mode & 0o777).toBe(0o600);
    expect(out.stdout + out.stderr).not.toContain(SK_TEST);
    expect(JSON.parse(out.stdout).credential).toMatch(/^of_sk_test_…0001$/);
    expect(calls).toHaveLength(1);
  });

  it("rejects publishable keys and sending credentials over plain http", async () => {
    const a = makeIo({ stdin: PK_TEST });
    expect(await run(["login", "--api-key", "-"], a.io)).toBe(2);
    expect(a.out.stderr).toContain("publishable key");
    const b = makeIo({ stdin: SK_TEST });
    expect(await run(["login", "--api-key", "-", "--url", "http://affiliates.example.com"], b.io)).toBe(2);
    expect(b.out.stderr).toContain("non-HTTPS");
  });

  it("refuses a mode that contradicts the API key", async () => {
    seedProfile({ apiUrl: API, auth: { type: "api_key", key: SK_TEST } });
    const { io, out } = makeIo();
    expect(await run(["programs", "list", "--live"], io)).toBe(2);
    expect(out.stderr).toContain("test API key");
  });
});

describe("OAuth login (PKCE + loopback)", () => {
  it("creates RFC 7636 S256 pairs and constant-time state checks", () => {
    const p = createPkcePair();
    expect(p.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const expected = crypto.createHash("sha256").update(p.codeVerifier).digest("base64url");
    expect(p.codeChallenge).toBe(expected);
    const s = createState();
    expect(statesMatch(s, s)).toBe(true);
    expect(statesMatch(s, `${s}x`)).toBe(false);
    expect(statesMatch(s, "")).toBe(false);
    const url = new URL(
      buildAuthorizeUrl({ authorization_endpoint: `${API}/control/oauth/authorize` }, { redirectUri: "http://127.0.0.1:5555/callback", state: s, codeChallenge: p.codeChallenge, scopes: ["openid", "workspace:read"] }),
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "openfiliate-cli",
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: p.codeChallenge,
      redirect_uri: "http://127.0.0.1:5555/callback",
      state: s,
      scope: "openid workspace:read",
    });
  });

  it("the loopback listener ignores callbacks with the wrong state", async () => {
    const state = createState();
    const loop = await startLoopback({ state, timeoutMs: 5000 });
    expect(loop.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const bad = await fetch(`${loop.redirectUri}?code=evil&state=wrong`);
    expect(bad.status).toBe(400);
    const good = await fetch(`${loop.redirectUri}?code=good_code&state=${encodeURIComponent(state)}`);
    expect(good.status).toBe(200);
    await expect(loop.wait()).resolves.toBe("good_code");
  });

  it("signs in through the browser, checks state, exchanges the code with the verifier and stores tokens 0600", async () => {
    let authorizeUrl: URL | null = null;
    let tokenParams: URLSearchParams | null = null;
    const { io, out } = makeIo({
      openBrowser: async (u) => {
        authorizeUrl = new URL(u);
        const redirect = authorizeUrl.searchParams.get("redirect_uri")!;
        const state = authorizeUrl.searchParams.get("state")!;
        // A forged callback first (no state), then the real one.
        void fetch(`${redirect}?code=forged`).then(() => fetch(`${redirect}?code=auth_code_1&state=${encodeURIComponent(state)}`));
        return true;
      },
      fetch: (url, init) => {
        if (url.pathname === "/.well-known/oauth-protected-resource/v1") {
          return json({ resource: `${API}/v1`, authorization_servers: [API] });
        }
        if (url.pathname === "/v1/whoami") {
          expect(init.headers?.Authorization).toBe("Bearer of_oat_access1");
          return json({ object: "whoami", org: { id: "org_1" }, mode: "test", credential: { type: "oauth_token", role: "owner", email: "dev@acme.test", programId: null }, programs: [{ id: "prg_1" }], defaultProgramId: "prg_1" });
        }
        if (url.pathname === "/.well-known/oauth-authorization-server") {
          return json({
            authorization_endpoint: `${API}/control/oauth/authorize`,
            token_endpoint: `${API}/control/oauth/token`,
            revocation_endpoint: `${API}/control/oauth/revoke`,
            userinfo_endpoint: `${API}/control/oauth/userinfo`,
            code_challenge_methods_supported: ["S256"],
          });
        }
        if (url.pathname === "/control/oauth/token") {
          tokenParams = new URLSearchParams(String(init.body));
          return json({ access_token: "of_oat_access1", refresh_token: "of_ort_refresh1", expires_in: 3600, scope: "openid workspace:read", org_id: "org_1", token_type: "Bearer" });
        }
        if (url.pathname === "/v1/programs") {
          expect(init.headers?.Authorization).toBe("Bearer of_oat_access1");
          expect(init.headers?.["X-OpenFiliate-Env"]).toBe("test");
          return json({ data: [{ id: "prg_1", name: "Acme", status: "active" }] });
        }
      },
    });
    expect(await run(["login", "--json"], io)).toBe(0);
    expect(authorizeUrl!.searchParams.get("client_id")).toBe("openfiliate-cli");
    expect(authorizeUrl!.searchParams.get("scope")).toContain("developers:write");
    expect(tokenParams!.get("grant_type")).toBe("authorization_code");
    expect(tokenParams!.get("code")).toBe("auth_code_1");
    expect(tokenParams!.get("client_id")).toBe("openfiliate-cli");
    expect(tokenParams!.get("redirect_uri")).toBe(authorizeUrl!.searchParams.get("redirect_uri"));
    // RFC 8707: the token is bound to the API resource on both requests.
    expect(authorizeUrl!.searchParams.get("resource")).toBe(`${API}/v1`);
    expect(tokenParams!.get("resource")).toBe(`${API}/v1`);
    expect(crypto.createHash("sha256").update(tokenParams!.get("code_verifier")!).digest("base64url")).toBe(authorizeUrl!.searchParams.get("code_challenge"));
    const cfg = readCfg();
    expect(cfg.profiles.default).toMatchObject({ orgId: "org_1", programId: "prg_1", email: "dev@acme.test", mode: "test", auth: { type: "oauth", accessToken: "of_oat_access1", refreshToken: "of_ort_refresh1", resource: `${API}/v1` } });
    if (process.platform !== "win32") expect(fs.statSync(path.join(tmp, "config", "config.json")).mode & 0o777).toBe(0o600);
    expect(out.stdout + out.stderr).not.toMatch(/of_oat_access1|of_ort_refresh1/);
    expect(JSON.parse(out.stdout)).toMatchObject({ authType: "oauth", orgId: "org_1", email: "dev@acme.test" });
  });

  it("refuses discovery documents whose endpoints point to another host", async () => {
    const { io, out } = makeIo({
      fetch: (url) =>
        url.pathname === "/.well-known/oauth-authorization-server"
          ? json({ authorization_endpoint: "https://evil.example/authorize", token_endpoint: "https://evil.example/token" })
          : undefined,
    });
    expect(await run(["login"], io)).toBe(3);
    expect(out.stderr).toContain("another host");
  });

  it("self-hosted instances without an OAuth server are told to use an API key", async () => {
    const { io, out } = makeIo({ fetch: () => new Response("not found", { status: 404 }) });
    expect(await run(["login", "--url", "https://affiliates.example.com"], io)).toBe(3);
    expect(out.stderr).toContain("--api-key");
  });

  it("refreshes an expired access token before the request and stores the rotated pair", async () => {
    seedProfile({ apiUrl: API, mode: "test", orgId: "org_1", auth: { type: "oauth", accessToken: "of_oat_old", refreshToken: "of_ort_old", expiresAt: Date.now() - 1000, tokenEndpoint: `${API}/control/oauth/token`, resource: `${API}/v1` } });
    const { io, calls } = makeIo({
      fetch: (url, init) => {
        if (url.pathname === "/control/oauth/token") {
          const p = new URLSearchParams(String(init.body));
          expect(p.get("grant_type")).toBe("refresh_token");
          expect(p.get("refresh_token")).toBe("of_ort_old");
          expect(p.get("resource")).toBe(`${API}/v1`);
          return json({ access_token: "of_oat_new", refresh_token: "of_ort_new", expires_in: 3600, org_id: "org_1" });
        }
        if (url.pathname === "/v1/programs") return json({ data: [] });
      },
    });
    expect(await run(["programs", "list", "--json"], io)).toBe(0);
    expect(calls.map((c) => c.url.pathname)).toEqual(["/control/oauth/token", "/v1/programs"]);
    expect(calls[1].headers.Authorization).toBe("Bearer of_oat_new");
    expect(readCfg().profiles.default.auth).toMatchObject({ accessToken: "of_oat_new", refreshToken: "of_ort_new" });
  });

  it("commands started together renew once: the others use the tokens the first one saved (#46)", async () => {
    // Real processes and a real server, which ends the sign-in when a refresh token comes twice.
    let valid = "of_ort_0";
    let accepted = "";
    let renewals = 0;
    let reused = 0;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const answer = (status: number, data: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
        if (req.url === "/control/oauth/token") {
          if (new URLSearchParams(body).get("refresh_token") !== valid) {
            reused++;
            return answer(400, { error: "invalid_grant", error_description: "Refresh token reuse detected; token family revoked" });
          }
          renewals++;
          valid = `of_ort_${renewals}`;
          accepted = `of_oat_${renewals}`;
          return setTimeout(() => answer(200, { access_token: accepted, refresh_token: valid, expires_in: 3600 }), 150);
        }
        return req.headers.authorization === `Bearer ${accepted}` ? answer(200, { data: [] }) : answer(401, { error: { code: "invalid_oauth_token", message: "expired" } });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      seedProfile({ apiUrl: url, mode: "test", auth: { type: "oauth", accessToken: "of_oat_old", refreshToken: valid, expiresAt: Date.now() - 1000, tokenEndpoint: `${url}/control/oauth/token` } });
      // A lock that a crashed command left behind is taken over.
      const lock = path.join(tmp, "config", "config.json.lock");
      fs.writeFileSync(lock, "dead");
      fs.utimesSync(lock, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
      const cli = path.resolve(import.meta.dirname, "../cli/openfiliate", JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../cli/openfiliate/package.json"), "utf8")).bin.openfiliate);
      const codes = await Promise.all(
        Array.from({ length: 4 }, () =>
          new Promise<string>((resolve) =>
            execFile(process.execPath, [cli, "api", "GET", "/v1/programs"], { env: { PATH: process.env.PATH, OPENFILIATE_CONFIG_DIR: path.join(tmp, "config"), NO_COLOR: "1" } }, (err, _out, stderr) => resolve(err ? stderr : "ok")),
          ),
        ),
      );
      expect(codes).toEqual(["ok", "ok", "ok", "ok"]);
      expect([renewals, reused]).toEqual([1, 0]);
      expect(readCfg().profiles.default.auth).toMatchObject({ accessToken: "of_oat_1", refreshToken: "of_ort_1" });
      expect(fs.readdirSync(path.join(tmp, "config"))).toEqual(["config.json"]);
    } finally {
      server.close();
    }
  });

  it("retries once after a 401 by refreshing", async () => {
    seedProfile({ apiUrl: API, mode: "live", auth: { type: "oauth", accessToken: "of_oat_revoked", refreshToken: "of_ort_1", expiresAt: Date.now() + 3600_000 } });
    let n = 0;
    const { io, calls } = makeIo({
      fetch: (url) => {
        if (url.pathname === "/control/oauth/token") return json({ access_token: "of_oat_2", refresh_token: "of_ort_2", expires_in: 3600 });
        if (url.pathname === "/v1/programs") return ++n === 1 ? json({ error: { code: "invalid_oauth_token", message: "Invalid or expired OAuth access token" } }, 401) : json({ data: [] });
      },
    });
    expect(await run(["programs", "list"], io)).toBe(0);
    expect(calls[2].headers.Authorization).toBe("Bearer of_oat_2");
    expect(calls[2].headers["X-OpenFiliate-Env"]).toBeUndefined();
  });
});

describe("webhook signing matches the engine's verifier", () => {
  it("OpenFiliate-Signature from the CLI verifies with core and the server SDK", async () => {
    const secret = "whsec_cli_shared_secret_value";
    const env = buildEnvelope("conversion.created", { orgId: "org_1", programId: "prg_1" });
    const raw = JSON.stringify(env);
    const ts = Math.floor(Date.now() / 1000);
    const header = signatureHeader(raw, secret, ts);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(await verifyWebhookHeader(raw, header, secret)).toBe(true);
    expect(await verifyWebhookHeader(raw, header, "whsec_other")).toBe(false);
    expect(await verifyWebhookHeader(`${raw} `, header, secret)).toBe(false);
    const sdk = new OpenFiliateServer({ secretKey: SK_TEST });
    await expect(sdk.webhooks.verifyAndParse(raw, header, secret)).resolves.toMatchObject({ type: "conversion.created", apiVersion: "2026-12-01" });
    expect(verifySignatureHeader(raw, header, secret)).toBe(true);
  });

  it("Standard Webhooks headers verify with core, for base64 whsec_ secrets", async () => {
    const secret = `whsec_${crypto.randomBytes(24).toString("base64")}`;
    const raw = JSON.stringify(buildEnvelope("affiliate.approved"));
    const ts = Math.floor(Date.now() / 1000);
    const h = standardWebhookHeaders("evt_1", raw, secret, ts);
    expect(await verifyStandardWebhookHeaders(raw, { webhookId: h["webhook-id"], webhookTimestamp: h["webhook-timestamp"], webhookSignature: h["webhook-signature"] }, secret)).toBe(true);
    const all = deliveryHeaders({ rawBody: raw, secret, eventId: "evt_1", eventType: "affiliate.approved", format: "standard_webhooks", timestampSec: ts });
    expect(all["OpenFiliate-Signature"]).toBe(signatureHeader(raw, secret, ts));
    expect(all["webhook-signature"]).toBe(h["webhook-signature"]);
  });

  it("knows every event the engine emits", () => {
    for (const e of WEBHOOK_EVENT_TYPES) expect(WEBHOOK_EVENTS).toContain(e.type);
  });

  it("`webhooks trigger --forward-to` POSTs a signed sample that verifies, reading the secret from .env", async () => {
    const secret = "whsec_from_dotenv_123456";
    fs.writeFileSync(path.join(tmp, ".env"), `OPENFILIATE_WEBHOOK_SECRET=${secret}\n`);
    let received: { body: string; headers: Record<string, string> } | null = null;
    const { io, out } = makeIo({
      fetch: (url, init) => {
        if (url.host === "localhost:3000") {
          received = { body: String(init.body), headers: init.headers as Record<string, string> };
          return new Response("ok", { status: 200 });
        }
      },
    });
    expect(await run(["webhooks", "trigger", "conversion.created", "--forward-to", "localhost:3000/api/openfiliate/webhook", "--json"], io)).toBe(0);
    expect(received).not.toBeNull();
    expect(await verifyWebhookHeader(received!.body, received!.headers["OpenFiliate-Signature"], secret)).toBe(true);
    expect(JSON.parse(received!.body)).toMatchObject({ type: "conversion.created", envMode: "test" });
    expect(received!.headers["OpenFiliate-Event-Type"]).toBe("conversion.created");
    expect(JSON.parse(out.stdout.trim())).toMatchObject({ status: 200, ok: true, type: "conversion.created" });
  });

  it("a failing endpoint exits 6 with a hint, and a missing secret is a usage error", async () => {
    const a = makeIo({ env: { OPENFILIATE_WEBHOOK_SECRET: "whsec_x_1234567890" }, fetch: (url) => (url.host === "localhost:3000" ? new Response("bad sig", { status: 401 }) : undefined) });
    expect(await run(["webhooks", "trigger", "webhook.test", "--forward-to", "http://localhost:3000/hook"], a.io)).toBe(6);
    expect(a.out.stderr).toContain("raw request body");
    const b = makeIo();
    expect(await run(["webhooks", "trigger", "webhook.test", "--forward-to", "http://localhost:3000/hook"], b.io)).toBe(2);
    expect(b.out.stderr).toContain("--secret");
  });

  it("`webhooks listen` on a server without the event stream falls back to polling new deliveries", async () => {
    seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
    const secret = "whsec_listen_local_secret";
    const oldPayload = JSON.stringify({ id: "evt_old", type: "conversion.created" });
    const newPayload = JSON.stringify({ id: "evt_new", type: "affiliate.approved", data: { affiliateId: "aff_1" } });
    let polls = 0;
    const forwarded: Array<{ body: string; sig: string }> = [];
    const { io, out } = makeIo({
      fetch: (url, init) => {
        if (url.pathname === "/v1/events/stream") return json({ error: { code: "not_found", message: "No route for GET /v1/events/stream" } }, 404);
        if (url.pathname === "/v1/webhooks") return json({ data: [{ id: "whk_1", status: "active" }] });
        if (url.pathname === "/v1/webhooks/deliveries") {
          polls++;
          const rows = [{ id: "wdl_1", event_id: "evt_old", event_type: "conversion.created", payload_json: oldPayload, created_at: 1 }];
          if (polls > 1) rows.unshift({ id: "wdl_2", event_id: "evt_new", event_type: "affiliate.approved", payload_json: newPayload, created_at: 2 }, { id: "wdl_3", event_id: "evt_new", event_type: "affiliate.approved", payload_json: newPayload, created_at: 3 });
          return json({ data: rows, hasMore: false, nextCursor: null });
        }
        if (url.host === "localhost:4000") {
          forwarded.push({ body: String(init.body), sig: (init.headers as Record<string, string>)["OpenFiliate-Signature"] });
          return new Response("ok");
        }
      },
    });
    expect(await run(["webhooks", "listen", "--forward-to", "localhost:4000/hook", "--secret", secret, "--limit", "1", "--json"], io)).toBe(0);
    expect(out.stderr).toContain("falling back to polling");
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].body).toBe(newPayload);
    expect(await verifyWebhookHeader(forwarded[0].body, forwarded[0].sig, secret)).toBe(true);
  });

  describe("`webhooks listen` over the live event stream", () => {
    const sse = (frames: string) => new Response(frames, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
    const ready = (extra: Record<string, unknown> = {}) => `retry: 3000\nevent: ready\ndata: ${JSON.stringify({ streamId: "sse_1", envMode: "test", resumed: false, replayed: 0, ...extra })}\n\n`;
    const envelope = (id: string, type: string) => JSON.stringify({ id, apiVersion: "2026-12-01", type, createdAt: 1, envMode: "test", orgId: "org_1", programId: "prg_1", data: { n: id } });
    const frame = (id: string, type: string) => `id: ${id}\ndata: ${envelope(id, type)}\n\n`;

    it("forwards each event signed with a per-session secret the SDK verifier accepts, and resumes with Last-Event-ID", async () => {
      seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
      const streams: Array<{ url: URL; headers: Record<string, string> }> = [];
      const forwarded: Array<{ body: string; headers: Record<string, string> }> = [];
      const { io, out } = makeIo({
        fetch: (url, init) => {
          if (url.pathname === "/v1/events/stream") {
            streams.push({ url, headers: init.headers as Record<string, string> });
            // The first stream ends at its maximum duration; the client reconnects and resumes.
            return streams.length === 1
              ? sse(`${ready()}: keep-alive\n\n${frame("evt_1", "conversion.created")}event: reconnect\ndata: {"reason":"max_duration"}\n\n`)
              : sse(`${ready({ resumed: true })}${frame("evt_2", "commission.matured")}`);
          }
          if (url.host === "localhost:4000") {
            forwarded.push({ body: String(init.body), headers: init.headers as Record<string, string> });
            return new Response("ok");
          }
        },
      });
      expect(await run(["webhooks", "listen", "--forward-to", "localhost:4000/hook", "--events", "conversion.created,commission.*", "--limit", "2"], io)).toBe(0);
      const secret = /OPENFILIATE_WEBHOOK_SECRET=(whsec_\S+)/.exec(out.stderr)?.[1];
      expect(secret, out.stderr).toBeTruthy();
      expect(out.stderr.match(/whsec_/g)).toHaveLength(1); // printed once
      expect(out.stderr).toContain("Ready! Streaming test events");
      expect(streams).toHaveLength(2);
      expect(streams[0].url.searchParams.get("types")).toBe("conversion.created,commission.*");
      expect(streams[0].headers.Accept).toBe("text/event-stream");
      expect(streams[0].headers.Authorization).toBe(`Bearer ${SK_TEST}`);
      expect(streams[0].headers["Last-Event-ID"]).toBeUndefined();
      expect(streams[1].headers["Last-Event-ID"]).toBe("evt_1");
      expect(forwarded.map((f) => f.body)).toEqual([envelope("evt_1", "conversion.created"), envelope("evt_2", "commission.matured")]);
      const sdk = new OpenFiliateServer({ secretKey: SK_TEST });
      for (const f of forwarded) {
        await expect(sdk.webhooks.verifyAndParse(f.body, f.headers["OpenFiliate-Signature"], secret!)).resolves.toMatchObject({ apiVersion: "2026-12-01" });
        expect(f.headers["OpenFiliate-Event-Id"]).toBe(JSON.parse(f.body).id);
      }
      expect(out.stdout).toContain("conversion.created");
    });

    it("--secret signs with the endpoint's secret; --print-json prints each event as one JSON line", async () => {
      seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
      const secret = "whsec_user_endpoint_secret";
      const sigs: string[] = [];
      const { io, out } = makeIo({
        fetch: (url, init) => {
          if (url.pathname === "/v1/events/stream") return sse(`${ready()}${frame("evt_a", "affiliate.approved")}${frame("evt_b", "conversion.created")}`);
          if (url.host === "localhost:4000") {
            sigs.push((init.headers as Record<string, string>)["OpenFiliate-Signature"]);
            return new Response("ok");
          }
        },
      });
      expect(await run(["webhooks", "listen", "--forward-to", "localhost:4000/hook", "--secret", secret, "--print-json", "--limit", "2"], io)).toBe(0);
      expect(out.stderr).not.toContain(secret);
      const lines = out.stdout.trim().split("\n");
      expect(lines).toEqual([envelope("evt_a", "affiliate.approved"), envelope("evt_b", "conversion.created")]);
      expect(await verifyWebhookHeader(lines[0]!, sigs[0]!, secret)).toBe(true);
      // Print-only mode needs no forward URL and no secret.
      const p = makeIo({ fetch: (url) => (url.pathname === "/v1/events/stream" ? sse(`${ready()}${frame("evt_c", "deal.registered")}`) : undefined) });
      expect(await run(["webhooks", "listen", "--print-json", "--limit", "1"], p.io)).toBe(0);
      expect(p.out.stdout.trim()).toBe(envelope("evt_c", "deal.registered"));
      expect(p.out.stderr).not.toContain("whsec_");
    });

    it("reconnects with backoff after a dropped connection or server error, and stops cleanly on Ctrl+C", async () => {
      seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
      let n = 0;
      let stop = false;
      const sleeps: number[] = [];
      const forwarded: string[] = [];
      const { io } = makeIo({
        fetch: (url, init) => {
          if (url.pathname === "/v1/events/stream") {
            n++;
            if (n === 1) return sse(`${ready()}${frame("evt_x1", "conversion.created")}`); // then the connection drops
            if (n === 2) return json({ error: { code: "internal_error", message: "boom" } }, 503);
            return sse(`${ready()}${frame("evt_x2", "conversion.created")}`);
          }
          if (url.host === "localhost:4000") {
            forwarded.push(JSON.parse(String(init.body)).id);
            if (forwarded.length === 2) stop = true; // Ctrl+C after the second event
            return new Response("ok");
          }
        },
      });
      io.sleep = async (ms: number) => {
        sleeps.push(ms);
      };
      io.aborted = () => stop;
      expect(await run(["webhooks", "listen", "--forward-to", "localhost:4000/hook", "--secret", "whsec_x_1234567890"], io)).toBe(0);
      expect(forwarded).toEqual(["evt_x1", "evt_x2"]);
      expect(n).toBe(3);
      expect(sleeps).toHaveLength(2);
      expect(sleeps[1]!).toBeGreaterThan(sleeps[0]!);
    });

    it("an authentication error is reported, not retried or downgraded to polling", async () => {
      seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
      let n = 0;
      const { io, out } = makeIo({
        fetch: (url) => {
          if (url.pathname === "/v1/events/stream") {
            n++;
            return json({ error: { code: "invalid_api_key", message: "Invalid or revoked secret key" } }, 401);
          }
        },
      });
      expect(await run(["webhooks", "listen", "--forward-to", "localhost:4000/hook", "--secret", "whsec_x_1234567890"], io)).toBe(3);
      expect(n).toBe(1);
      expect(out.stderr).toContain("Invalid or revoked secret key");
      expect(out.stderr).not.toContain("polling");
      const bad = makeIo();
      expect(await run(["webhooks", "listen", "--forward-to", "localhost:4000/hook", "--events", "conversion.nope"], bad.io)).toBe(2);
    });
  });
});

describe("init: framework detection and snippets", () => {
  const mk = (files: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(tmp, "proj-"));
    for (const [f, c] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), c);
    }
    return dir;
  };

  it("detects frameworks from package files", () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ "package.json": JSON.stringify({ dependencies: { next: "15", react: "19" } }) }, "nextjs"],
      [{ "package.json": JSON.stringify({ dependencies: { react: "19" }, devDependencies: { vite: "6" } }) }, "react-vite"],
      [{ "package.json": JSON.stringify({ dependencies: { express: "5" } }) }, "express"],
      [{ "requirements.txt": "Django==5.1\n" }, "django"],
      [{ "pyproject.toml": "[project]\ndependencies = ['fastapi']\n" }, "fastapi"],
      [{ Gemfile: 'source "https://rubygems.org"\ngem "rails", "~> 8.0"\n' }, "rails"],
      [{ "composer.json": JSON.stringify({ require: { "laravel/framework": "^11.0" } }) }, "laravel"],
      [{ "go.mod": "module example.com/app\n" }, "go"],
      [{ "index.html": "<html></html>" }, "html"],
    ];
    for (const [files, id] of cases) expect(detectFrameworks(mk(files))[0]?.id, id).toBe(id);
    expect(detectFrameworks(mk({}))).toEqual([]);
  });

  it("the generated Node helper verifies a signature the CLI produced", async () => {
    const dir = mk({ "package.json": JSON.stringify({ dependencies: { express: "5" } }) });
    const files = serverFiles("express", dir, { apiUrl: API, isCloud: true });
    const helper = files.find((f) => f.file.startsWith("openfiliate."))!;
    expect(helper.file).toBe("openfiliate.mjs");
    const p = path.join(dir, helper.file);
    fs.writeFileSync(p, helper.code);
    const mod = await import(pathToFileURL(p).href);
    const raw = JSON.stringify(buildEnvelope("conversion.created"));
    const secret = "whsec_helper_check";
    expect(mod.verifyOpenFiliateWebhook(raw, signatureHeader(raw, secret, Math.floor(Date.now() / 1000)), secret)).toBe(true);
    expect(mod.verifyOpenFiliateWebhook(raw, signatureHeader(raw, "whsec_wrong", Math.floor(Date.now() / 1000)), secret)).toBe(false);
    expect(mod.readClickId("a=1; _of_clk=clk_123")).toBe("clk_123");
    expect(mod.readCouponCode("_of_clk=clk_123; _of_cpn=MAYA%2010")).toBe("MAYA 10");
    expect(mod.readCouponCode(null)).toBeNull();
  });

  it("non-TTY without --yes prints the plan and leaves .env alone; --yes --write adds only missing entries and never overwrites files", async () => {
    const dir = mk({ "package.json": JSON.stringify({ dependencies: { next: "15" } }), "tsconfig.json": "{}", "app/layout.tsx": "", ".env.local": "OPENFILIATE_PROGRAM_ID=prg_mine\n", ".gitignore": ".env*\n", "lib/openfiliate.ts": "// mine\n" });
    const a = makeIo({ cwd: dir });
    expect(await run(["init"], a.io)).toBe(0);
    expect(a.out.stdout).toContain("NEXT_PUBLIC_OPENFILIATE_KEY");
    expect(a.out.stdout).toContain("app/api/openfiliate/webhook/route.ts");
    expect(fs.readFileSync(path.join(dir, ".env.local"), "utf8")).toBe("OPENFILIATE_PROGRAM_ID=prg_mine\n");

    const b = makeIo({ cwd: dir });
    expect(await run(["init", "--yes", "--write", "--json"], b.io)).toBe(0);
    const plan = JSON.parse(b.out.stdout);
    expect(plan.framework).toBe("nextjs");
    expect(plan.written.env).toEqual(expect.arrayContaining(["NEXT_PUBLIC_OPENFILIATE_KEY", "OPENFILIATE_SECRET_KEY"]));
    // Regression: a made-up webhook secret was written here, and the helper would accept events signed with it.
    expect(fs.readFileSync(path.join(dir, ".env.local"), "utf8")).not.toContain("WEBHOOK_SECRET");
    expect(plan.written.env).not.toContain("OPENFILIATE_PROGRAM_ID");
    const env = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
    expect(env.match(/OPENFILIATE_PROGRAM_ID=/g)).toHaveLength(1);
    expect(env).toContain("OPENFILIATE_PROGRAM_ID=prg_mine");
    expect(fs.readFileSync(path.join(dir, "lib/openfiliate.ts"), "utf8")).toBe("// mine\n");
    expect(plan.written.files).toEqual(expect.arrayContaining(["components/OpenFiliateScript.tsx", "app/api/openfiliate/webhook/route.ts"]));
    expect(fs.readFileSync(path.join(dir, "app/api/openfiliate/webhook/route.ts"), "utf8")).toContain('from "../../../../lib/openfiliate"');
  });

  it("fills in the real publishable key and program when signed in", async () => {
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_9", auth: { type: "api_key", key: SK_TEST } });
    const dir = mk({ "index.html": "<html></html>" });
    const { io, out } = makeIo({
      cwd: dir,
      fetch: (url) => (url.pathname === "/v1/publishable-key" ? json({ data: { publishableKey: PK_TEST, programId: "prg_9", envMode: "test" } }) : undefined),
    });
    expect(await run(["init", "--json"], io)).toBe(0);
    const plan = JSON.parse(out.stdout);
    expect(plan.files[0].code).toContain(`data-key="${PK_TEST}"`);
    expect(plan.files[0].code).toContain("https://t.openfiliate.com/of.js");
  });
});

describe("resources, JSON output and exit codes", () => {
  const signedIn = () => seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });

  it("lists as JSON, as a table on a TTY and as TSV when piped, filtered by the default program", async () => {
    signedIn();
    const rows = [{ id: "aff_1", display_name: "Ana", email: "ana@x.test", referral_handle: "ana", status: "active", created_at: 1765000000000 }];
    const handler: FetchHandler = (url) => {
      if (url.pathname === "/v1/affiliates") {
        expect(url.searchParams.get("programId")).toBe("prg_1");
        return json({ data: rows, hasMore: true, nextCursor: "cur_2" });
      }
    };
    const j = makeIo({ fetch: handler });
    expect(await run(["partners", "list", "--json", "--limit", "1"], j.io)).toBe(0);
    expect(JSON.parse(j.out.stdout)).toEqual({ data: rows, hasMore: true, nextCursor: "cur_2" });
    expect(j.calls[0].url.searchParams.get("limit")).toBe("1");

    const t = makeIo({ fetch: handler, tty: true });
    expect(await run(["affiliates", "list"], t.io)).toBe(0);
    expect(t.out.stdout).toMatch(/^ID\s+DISPLAY_NAME/);
    expect(t.out.stdout).toContain("2025-12-");
    expect(t.out.stdout).not.toMatch(/\u001b\[/); // NO_COLOR
    expect(t.out.stderr).toContain("--cursor cur_2");

    const p = makeIo({ fetch: handler });
    expect(await run(["partners"], p.io)).toBe(0);
    expect(p.out.stdout.split("\n")[0]).toBe("id\tdisplay_name\temail\treferral_handle\tstatus\tcreated_at");
  });

  it("follows cursors with --all", async () => {
    signedIn();
    const { io, out } = makeIo({
      fetch: (url) =>
        url.pathname === "/v1/conversions"
          ? url.searchParams.get("cursor") === "c2"
            ? json({ data: [{ id: "cnv_2" }], hasMore: false, nextCursor: null })
            : json({ data: [{ id: "cnv_1" }], hasMore: true, nextCursor: "c2" })
          : undefined,
    });
    expect(await run(["conversions", "list", "--all", "--json"], io)).toBe(0);
    expect(JSON.parse(out.stdout).data.map((r: { id: string }) => r.id)).toEqual(["cnv_1", "cnv_2"]);
  });

  it("gets one object through the API's retrieve routes", async () => {
    signedIn();
    for (const [cmd, path] of [
      ["partners", "/v1/affiliates/"],
      ["links", "/v1/links/"],
      ["conversions", "/v1/conversions/"],
      ["commissions", "/v1/commissions/"],
      ["coupons", "/v1/coupons/"],
      ["customers", "/v1/customers/"],
    ] as const) {
      const { io, out, calls } = makeIo({ fetch: (url) => (url.pathname === `${path}obj_1` ? json({ data: { id: "obj_1", status: "active" } }) : undefined) });
      expect(await run([cmd, "get", "obj_1", "--json"], io), cmd).toBe(0);
      expect(calls[0].url.pathname).toBe(`${path}obj_1`);
      expect(JSON.parse(out.stdout)).toEqual({ data: { id: "obj_1", status: "active" } });
    }
    const t = makeIo({ fetch: (url) => (url.pathname === "/v1/affiliates/aff_1" ? json({ data: { id: "aff_1", created_at: 1765000000000 } }) : undefined), tty: true });
    expect(await run(["partners", "get", "aff_1"], t.io)).toBe(0);
    expect(t.out.stdout).toContain("aff_1");
    expect(t.out.stdout).toContain("2025-12-");
    const nf = makeIo({ fetch: () => json({ error: { code: "not_found", message: "No partner with this id in this workspace." } }, 404) });
    expect(await run(["partners", "get", "aff_missing"], nf.io)).toBe(4);
  });

  it("creates with flags, sends an idempotency key, and names missing flags", async () => {
    signedIn();
    const { io, calls } = makeIo({ fetch: (url) => (url.pathname === "/v1/conversions" ? json({ attributed: true, conversion: { id: "cnv_1" } }, 201) : undefined) });
    expect(await run(["conversions", "create", "--order", "o1", "--customer", "c1", "--amount", "4900", "--currency", "USD", "--json"], io)).toBe(0);
    const body = JSON.parse(calls[0].body);
    expect(body).toMatchObject({ programId: "prg_1", externalOrderId: "o1", customerExternalId: "c1", grossAmountMinor: 4900, currency: "USD" });
    expect(calls[0].headers["Idempotency-Key"]).toBe(body.externalEventId);
    const m = makeIo();
    expect(await run(["links", "create", "--partner", "aff_1"], m.io)).toBe(2);
    expect(m.out.stderr).toContain("--destination");
  });

  it("maps API failures to exit codes 3/4/5 and keeps errors on stderr", async () => {
    signedIn();
    const status = (s: number, code: string) => makeIo({ fetch: () => json({ error: { code, message: `failed ${code}` } }, s) });
    const a = status(401, "invalid_api_key");
    expect(await run(["programs", "list"], a.io)).toBe(3);
    const b = status(404, "not_found");
    expect(await run(["programs", "get", "prg_x"], b.io)).toBe(4);
    expect(b.out.stdout).toBe("");
    const c = status(503, "unavailable");
    expect(await run(["programs", "list", "--json"], c.io)).toBe(5);
    expect(JSON.parse(c.out.stderr)).toMatchObject({ error: { code: "unavailable", exitCode: 5 } });
    const d = makeIo({ fetch: () => json({ error: { code: "forbidden_insufficient_scope", message: "needs developers:write" } }, 403) });
    expect(await run(["keys", "create", "--key-type", "secret"], d.io)).toBe(4);
    expect(d.out.stderr).toContain("Hint: Sign in again with the scope");
  });

  it("prints the request id and docs link of a failed request", async () => {
    signedIn();
    const body = { error: { code: "program_not_found", message: "Program not found", doc_url: "https://docs.openfiliate.com/errors#program_not_found", request_id: "req_abc123" } };
    const a = makeIo({ fetch: () => json(body, 404, { "x-request-id": "req_abc123" }) });
    expect(await run(["programs", "get", "prg_x"], a.io)).toBe(4);
    expect(a.out.stderr).toContain("Request ID: req_abc123");
    expect(a.out.stderr).toContain("Docs: https://docs.openfiliate.com/errors#program_not_found");
    const b = makeIo({ fetch: () => json({ error: { code: "boom", message: "Boom" } }, 500, { "x-request-id": "req_hdr" }) });
    expect(await run(["programs", "list", "--json"], b.io)).toBe(5);
    expect(JSON.parse(b.out.stderr).error.request_id).toBe("req_hdr");
  });

  it("lists the fields a refused request got wrong, and passes on the API's next step", async () => {
    signedIn();
    const a = makeIo({ fetch: () => json({ error: { code: "validation_failed", message: "Request validation failed", errors: [{ field: "currency", message: "Use a 3-letter code" }], next_step: "Fix each field." } }, 400) });
    expect(await run(["programs", "list"], a.io)).toBe(4);
    expect(a.out.stderr).toContain("currency: Use a 3-letter code");
    const b = makeIo({ fetch: () => json({ error: { code: "program_inactive", message: "Paused", next_step: "Turn the program back on." } }, 403) });
    expect(await run(["programs", "list", "--json"], b.io)).toBe(4);
    expect(JSON.parse(b.out.stderr).error.hint).toBe("Turn the program back on.");
  });

  it("docs: searches and reads pages without signing in", async () => {
    const result = { title: "Webhooks", section: "Verify", url: "https://docs.openfiliate.com/webhooks#verify", markdown_url: "https://docs.openfiliate.com/webhooks.md", snippet: "Check the signature" };
    const a = makeIo({ fetch: () => json({ query: "verify webhook", results: [result] }) });
    expect(await run(["docs", "verify", "webhook"], a.io)).toBe(0);
    expect(String(a.calls[0].url)).toBe("https://docs.openfiliate.com/.well-known/search?q=verify%20webhook");
    expect(a.calls[0].headers.Authorization).toBeUndefined();
    expect(a.out.stdout).toContain("openfiliate docs read webhooks");
    const b = makeIo({ fetch: () => new Response("# Webhooks", { status: 200 }) });
    expect(await run(["docs", "read", "https://docs.openfiliate.com/webhooks#verify"], b.io)).toBe(0);
    expect(String(b.calls[0].url)).toBe("https://docs.openfiliate.com/webhooks.md");
    expect(b.out.stdout).toContain("# Webhooks");
    const c = makeIo({ fetch: () => json({}, 404) });
    expect(await run(["docs", "read", "nope", "--json"], c.io)).toBe(4);
    expect(JSON.parse(c.out.stderr).error.code).toBe("doc_not_found");
    expect(await run(["docs"], makeIo().io)).toBe(2);
  });

  it("not signed in → exit 3 with a next step", async () => {
    const { io, out } = makeIo();
    expect(await run(["programs", "list"], io)).toBe(3);
    expect(out.stderr).toContain("openfiliate login");
  });

  it("OPENFILIATE_API_KEY works without a stored login", async () => {
    const { io, calls } = makeIo({ env: { OPENFILIATE_API_KEY: SK_TEST }, fetch: () => json({ data: [] }) });
    expect(await run(["programs", "list", "--json"], io)).toBe(0);
    expect(calls[0].headers.Authorization).toBe(`Bearer ${SK_TEST}`);
  });

  it("destructive commands need --yes when not on a terminal", async () => {
    signedIn();
    const a = makeIo({ fetch: () => json({ ok: true }) });
    expect(await run(["keys", "revoke", "key_1"], a.io)).toBe(2);
    expect(a.out.stderr).toContain("--yes");
    expect(a.calls).toHaveLength(0);
    const b = makeIo({ fetch: () => json({ ok: true }) });
    expect(await run(["keys", "revoke", "key_1", "--yes"], b.io)).toBe(0);
    expect(b.calls[0].method).toBe("DELETE");
  });

  it("`api` sends authenticated raw requests and refuses other hosts and credential headers", async () => {
    signedIn();
    const a = makeIo({ fetch: (url) => (url.pathname === "/v1/links" ? json({ id: "lnk_1" }, 201) : undefined) });
    expect(await run(["api", "POST", "/v1/links", "-F", "programId=prg_1", "-F", "affiliateId=aff_1", "-F", "destinationUrl=https://acme.com"], a.io)).toBe(0);
    expect(JSON.parse(a.calls[0].body)).toEqual({ programId: "prg_1", affiliateId: "aff_1", destinationUrl: "https://acme.com" });
    expect(JSON.parse(a.out.stdout)).toEqual({ id: "lnk_1" });
    const b = makeIo();
    expect(await run(["api", "https://evil.example/v1/programs"], b.io)).toBe(2);
    const c = makeIo();
    expect(await run(["api", "/v1/programs", "-H", "Authorization: Bearer x"], c.io)).toBe(2);
    const d = makeIo({ fetch: () => json({ error: { code: "not_found", message: "nope" } }, 404) });
    expect(await run(["api", "/v1/nope"], d.io)).toBe(4);
  });

  it("whoami masks the credential", async () => {
    seedProfile({ apiUrl: API, mode: "test", orgId: "org_1", auth: { type: "oauth", accessToken: "of_oat_secretaccesstoken", refreshToken: "of_ort_secretrefresh", expiresAt: Date.now() + 3600_000 } });
    const { io, out, calls } = makeIo({
      fetch: (url) =>
        url.pathname === "/v1/whoami"
          ? json({ object: "whoami", org: { id: "org_1" }, mode: "test", credential: { type: "oauth_token", role: "developer", scopes: ["programs:read"], programId: null }, programs: [{ id: "prg_1" }], defaultProgramId: "prg_1", publishableKey: PK_TEST })
          : undefined,
    });
    expect(await run(["whoami", "--json"], io)).toBe(0);
    const info = JSON.parse(out.stdout);
    expect(calls.map((c) => c.url.pathname)).toEqual(["/v1/whoami"]);
    expect(info).toMatchObject({ authType: "oauth", orgId: "org_1", verified: true, programCount: 1, role: "developer", programId: "prg_1", publishableKey: PK_TEST });
    expect(out.stdout).not.toContain("secretaccesstoken");
    expect(out.stdout).not.toContain("of_ort_");
  });
});

describe("programs create --url", () => {
  it("is the program's site: neither a stored key nor OPENFILIATE_API_KEY is ever sent there", async () => {
    seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
    for (const env of [{}, { OPENFILIATE_API_KEY: SK_TEST }] as Array<Record<string, string>>) {
      for (const flag of ["--url", "--site-url"]) {
        const { io, calls } = makeIo({ env, fetch: () => json({ data: { id: "prg_new" } }, 201) });
        expect(await run(["programs", "create", "--name", "Shop", flag, "https://my-shop.example"], io)).toBe(0);
        expect(calls.map((x) => x.url.origin)).toEqual([API]);
        expect(JSON.parse(calls[0].body)).toMatchObject({ name: "Shop", primaryLandingUrl: "https://my-shop.example" });
      }
    }
  });
});

describe("doctor and test conversion", () => {
  it("test conversion fails when the fraud checks rejected the sale", async () => {
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });
    const a = makeIo({
      fetch: (url) => {
        if (url.pathname === "/v1/programs") return json({ data: [{ id: "prg_1" }] });
        if (url.pathname === "/v1/publishable-key") return json({ data: { publishableKey: PK_TEST } });
        if (url.pathname === "/v1/affiliates") return json({ data: [{ id: "aff_1", referral_handle: "ana" }] });
        if (url.pathname === "/v1/sdk/clicks") return json({ clickId: "clk_1" });
        if (url.pathname === "/v1/conversions") return json({ attributed: true, conversion: { id: "cnv_1", affiliate_id: "aff_1", status: "rejected" }, warnings: [{ code: "conversion_rejected", message: "rejected by the fraud checks (click_to_conversion_too_fast)" }] }, 201);
      },
    });
    expect(await run(["test", "conversion"], a.io)).toBe(6);
    expect(a.out.stderr).toContain("click_to_conversion_too_fast");
  });

  it("test conversion records a click with the publishable key and a conversion credited to the partner", async () => {
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });
    let clickAuth = "";
    let conversionBody: Record<string, unknown> = {};
    const { io, out } = makeIo({
      fetch: (url, init) => {
        if (url.pathname === "/v1/programs") return json({ data: [{ id: "prg_1", name: "Acme", currency: "EUR", primary_landing_url: "https://acme.test" }] });
        if (url.pathname === "/v1/publishable-key") return json({ data: { publishableKey: PK_TEST, programId: "prg_1", envMode: "test" } });
        if (url.pathname === "/v1/affiliates") return json({ data: [{ id: "aff_1", referral_handle: "ana", status: "active" }] });
        if (url.pathname === "/v1/sdk/clicks") {
          clickAuth = init.headers!.Authorization;
          expect(JSON.parse(String(init.body)).handle).toBe("ana");
          return json({ clickId: "clk_1" });
        }
        if (url.pathname === "/v1/conversions") {
          conversionBody = JSON.parse(String(init.body));
          return json({ attributed: true, conversion: { id: "cnv_1", affiliate_id: "aff_1" }, commissions: [{ id: "com_1", amount_minor: 980, currency: "EUR" }] }, 201);
        }
      },
    });
    expect(await run(["test", "conversion", "--json"], io)).toBe(0);
    expect(clickAuth).toBe(`Bearer ${PK_TEST}`);
    expect(conversionBody).toMatchObject({ programId: "prg_1", clickId: "clk_1", currency: "EUR", grossAmountMinor: 4900 });
    expect(JSON.parse(out.stdout)).toMatchObject({ ok: true, clickId: "clk_1", conversionId: "cnv_1", commission: { id: "com_1" } });
    expect(JSON.parse(out.stdout).steps).toContainEqual({ name: "Commission", ok: true, detail: "€9.80 for ana" });
  });

  it("test conversion refuses live mode and reports a mis-credited sale with exit 6", async () => {
    seedProfile({ apiUrl: API, mode: "live", auth: { type: "oauth", accessToken: "of_oat_x", refreshToken: "of_ort_x", expiresAt: Date.now() + 3600_000 } });
    const a = makeIo();
    expect(await run(["test", "conversion"], a.io)).toBe(2);
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });
    const b = makeIo({
      fetch: (url) => {
        if (url.pathname === "/v1/programs") return json({ data: [{ id: "prg_1" }] });
        if (url.pathname === "/v1/publishable-key") return json({ data: { publishableKey: PK_TEST } });
        if (url.pathname === "/v1/affiliates") return json({ data: [{ id: "aff_1", referral_handle: "ana" }] });
        if (url.pathname === "/v1/sdk/clicks") return json({ clickId: "clk_1" });
        if (url.pathname === "/v1/conversions") return json({ attributed: false, conversion: { id: "cnv_1", affiliate_id: null } });
      },
    });
    expect(await run(["test", "conversion"], b.io)).toBe(6);
    expect(b.out.stderr).toContain("not credited");
  });

  it("doctor reports failing checks with fixes and exits 6; passes when everything is set up", async () => {
    const a = makeIo();
    expect(await run(["doctor", "--json"], a.io)).toBe(6);
    const report = JSON.parse(a.out.stdout);
    expect(report.ok).toBe(false);
    expect(report.checks.find((x: { name: string }) => x.name === "Signed in")).toMatchObject({ status: "fail", hint: expect.stringContaining("openfiliate login") });

    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });
    const b = makeIo({
      fetch: (url) => {
        if (url.pathname === "/v1/programs") return json({ data: [{ id: "prg_1", name: "Acme", status: "active" }] });
        if (url.pathname === "/v1/publishable-key") return json({ data: { publishableKey: PK_TEST } });
        if (url.pathname === "/v1/webhooks") return json({ data: [{ id: "whk_1", status: "active" }] });
        if (url.pathname === "/v1/setup-status") return json({ data: { steps: [{ id: "a", done: true }], doneCount: 1, totalSteps: 1 } });
      },
    });
    expect(await run(["doctor", "--json"], b.io)).toBe(0);
    expect(JSON.parse(b.out.stdout)).toMatchObject({ ok: true, failed: 0 });
  });
});

describe("MCP", () => {
  it("writes client configs for the remote server, merging existing entries", async () => {
    const existing = { mcpServers: { other: { url: "https://other.example/mcp" } } };
    fs.mkdirSync(path.join(tmp, ".cursor"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".cursor", "mcp.json"), JSON.stringify(existing));
    const { io, out } = makeIo();
    expect(await run(["mcp", "install", "--client", "cursor", "--write", "--json"], io)).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({ result: "written", transport: "remote", mcpUrl: `${API}/v1/mcp` });
    expect(JSON.parse(fs.readFileSync(path.join(tmp, ".cursor", "mcp.json"), "utf8"))).toEqual({ mcpServers: { other: existing.mcpServers.other, openfiliate: { url: `${API}/v1/mcp` } } });

    const cur = mcpClientConfig(io, "cursor", { apiUrl: API, profile: "default", bridge: false });
    const cfgParam = new URL(cur.deeplink!).searchParams.get("config")!;
    expect(JSON.parse(Buffer.from(cfgParam, "base64").toString())).toEqual({ url: `${API}/v1/mcp` });
    const v = mcpClientConfig(io, "vscode", { apiUrl: API, profile: "default", bridge: false });
    // The portable file (VS Code no longer recommends `.vscode/mcp.json`).
    expect(v.file).toBe(path.join(tmp, ".mcp.json"));
    expect(v.key).toEqual(["mcpServers", "openfiliate"]);
    expect(v.entry).toEqual({ type: "http", url: `${API}/v1/mcp` });
    const cc = mcpClientConfig(io, "claude-code", { apiUrl: API, profile: "default", bridge: false });
    expect(cc.command).toBe(`claude mcp add --transport http openfiliate ${API}/v1/mcp`);
    const ws = mcpClientConfig(io, "windsurf", { apiUrl: API, profile: "default", bridge: false });
    expect(ws.entry).toEqual({ serverUrl: `${API}/v1/mcp` });
  });

  it("installs for every agent: writes JSON files, and only shows settings that hold the user's own comments", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "agents-"));
    const files: Record<string, [string, unknown]> = {
      antigravity: [path.join(dir, ".agents", "mcp_config.json"), { mcpServers: { openfiliate: { serverUrl: `${API}/v1/mcp` } } }],
      devin: [path.join(dir, ".devin", "mcp_config.json"), { mcpServers: { openfiliate: { url: `${API}/v1/mcp` } } }],
      kiro: [path.join(dir, ".kiro", "settings", "mcp.json"), { mcpServers: { openfiliate: { url: `${API}/v1/mcp` } } }],
      "copilot-cli": [path.join(dir, ".mcp.json"), { mcpServers: { openfiliate: { type: "http", url: `${API}/v1/mcp` } } }],
    };
    for (const [client, [file, body]] of Object.entries(files)) {
      const { io } = makeIo({ cwd: dir });
      expect(await run(["mcp", "install", "--client", client, "--write"], io), client).toBe(0);
      expect(JSON.parse(fs.readFileSync(file, "utf8")), client).toEqual(body);
    }
    for (const client of ["opencode", "zed", "goose"]) {
      const { io, out } = makeIo({ cwd: dir });
      const before = fs.readdirSync(dir).sort();
      expect(await run(["mcp", "install", "--client", client, "--write"], io), client).toBe(0);
      expect(out.stdout + out.stderr, client).toContain(`${API}/v1/mcp`);
      expect(fs.readdirSync(dir).sort(), client).toEqual(before);
    }
  });

  it("uses the stdio bridge for Codex, Claude Desktop and API-key profiles, without writing keys into config", async () => {
    seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } }, "ci");
    const { io, out } = makeIo();
    expect(await run(["mcp", "install", "--client", "codex", "--write", "--profile", "ci"], io)).toBe(0);
    const toml = fs.readFileSync(path.join(tmp, "home", ".codex", "config.toml"), "utf8");
    expect(toml).toContain("[mcp_servers.openfiliate]");
    expect(toml).toContain('args = ["-y", "@openfiliate/cli@latest", "mcp", "stdio", "--profile", "ci"]');
    expect(toml).not.toContain(SK_TEST);
    expect(out.stdout + out.stderr).not.toContain(SK_TEST);
    const p = makeIo();
    expect(await run(["mcp", "install", "--client", "claude-desktop", "--print", "--json"], p.io)).toBe(0);
    // The bridge is pinned to the profile it was installed from (here the current profile, "ci").
    expect(JSON.parse(p.out.stdout).config).toEqual({ mcpServers: { openfiliate: { command: "npx", args: ["-y", "@openfiliate/cli@latest", "mcp", "stdio", "--profile", "ci"] } } });
  });

  it("the stdio bridge forwards JSON-RPC, keeps the session id and unwraps SSE responses", async () => {
    const lines: string[] = [];
    const seen: Array<Record<string, string>> = [];
    const { io } = makeIo({
      fetch: (url, init) => {
        expect(url.toString()).toBe(`${API}/v1/mcp`);
        seen.push(init.headers as Record<string, string>);
        const msg = JSON.parse(String(init.body));
        if (msg.method === "initialize") return json({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-11-25", capabilities: {} } }, 200, { "mcp-session-id": "sess_1" });
        if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
        return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "list_programs" }] } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
      },
    });
    const ctx = { apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } };
    const bridge = createBridge(io, ctx, (l: string) => lines.push(l), () => {});
    await bridge.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }));
    await bridge.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    await bridge.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    expect(lines.map((l) => JSON.parse(l).id)).toEqual([1, 2]);
    expect(JSON.parse(lines[1]).result.tools[0].name).toBe("list_programs");
    expect(seen[0].Authorization).toBe(`Bearer ${SK_TEST}`);
    expect(seen[2]["Mcp-Session-Id"]).toBe("sess_1");
    expect(seen[2]["MCP-Protocol-Version"]).toBe("2025-11-25");
    expect(seen[0].Accept).toContain("text/event-stream");
  });
});

describe("skills install", () => {
  it("copies the repository skills into .claude/skills and refuses to overwrite without --force", async () => {
    const { io, out } = makeIo();
    expect(await run(["skills", "install", "--json"], io)).toBe(0);
    const res = JSON.parse(out.stdout);
    expect(res.installed).toEqual(expect.arrayContaining(["openfiliate-integrate", "openfiliate-webhooks-s2s"]));
    expect(fs.existsSync(path.join(tmp, ".claude", "skills", "openfiliate-integrate", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmp, ".claude", "skills", "openfiliate-webhooks-s2s", "scripts", "verify-signature.mjs"))).toBe(true);
    const again = makeIo();
    expect(await run(["skills", "install", "openfiliate-integrate", "--agents", "--json"], again.io)).toBe(0);
    expect(fs.existsSync(path.join(tmp, ".agents", "skills", "openfiliate-integrate", "SKILL.md"))).toBe(true);
    const third = makeIo();
    expect(await run(["skills", "install", "openfiliate-integrate", "--json"], third.io)).toBe(0);
    expect(JSON.parse(third.out.stdout).skipped).toEqual(["openfiliate-integrate"]);
  });
});

describe("init: AGENTS.md, test key, payment provider", () => {
  it("writes the AGENTS.md block once and replaces it between the markers on re-run", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "agents-"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { express: "5" } }));
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "# My project\n\nOwn rules.\n");
    const a = makeIo({ cwd: dir });
    expect(await run(["init", "--yes", "--json"], a.io)).toBe(0);
    expect(JSON.parse(a.out.stdout).written.agentsMd).toBe(true);
    let md = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    expect(md.startsWith("# My project\n\nOwn rules.\n")).toBe(true);
    expect(md).toContain("<!-- openfiliate:start");
    expect(md).toContain("https://app.openfiliate.com/v1/mcp");
    expect(md).not.toContain("{{API_URL}}");
    // An outdated block is replaced in place, not appended again.
    fs.writeFileSync(path.join(dir, "AGENTS.md"), md.replace(/<!-- openfiliate:start[\s\S]*<!-- openfiliate:end -->/, "<!-- openfiliate:start old -->\nold text\n<!-- openfiliate:end -->") + "\n## After\n");
    const b = makeIo({ cwd: dir });
    expect(await run(["init", "--yes", "--json"], b.io)).toBe(0);
    md = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    expect(md.match(/openfiliate:start/g)).toHaveLength(1);
    expect(md).not.toContain("old text");
    expect(md).toContain("## After");
    const c = makeIo({ cwd: dir });
    expect(await run(["init", "--yes", "--json"], c.io)).toBe(0);
    expect(JSON.parse(c.out.stdout).agentsMd.action).toBe("unchanged");
  });

  it("adds an @AGENTS.md import to an existing CLAUDE.md (Claude Code skips AGENTS.md otherwise), once", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "claude-"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { express: "5" } }));
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Team rules\n\nUse pnpm.\n");
    const a = makeIo({ cwd: dir });
    expect(await run(["init", "--yes", "--json"], a.io)).toBe(0);
    const plan = JSON.parse(a.out.stdout);
    expect(plan.claudeMd).toEqual({ file: "CLAUDE.md", action: "import" });
    expect(plan.written.claudeMd).toBe(true);
    expect(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8")).toBe("# Team rules\n\nUse pnpm.\n\n@AGENTS.md\n");
    const b = makeIo({ cwd: dir });
    expect(await run(["init", "--yes", "--json"], b.io)).toBe(0);
    expect(JSON.parse(b.out.stdout).claudeMd.action).toBe("unchanged");
    expect(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8").match(/@AGENTS\.md/g)).toHaveLength(1);
    // No CLAUDE.md: nothing is created (Claude Code reads AGENTS.md directly then).
    const plain = fs.mkdtempSync(path.join(tmp, "plain-"));
    fs.writeFileSync(path.join(plain, "package.json"), JSON.stringify({ dependencies: { express: "5" } }));
    const p2 = makeIo({ cwd: plain });
    expect(await run(["init", "--yes", "--json"], p2.io)).toBe(0);
    expect(JSON.parse(p2.out.stdout).claudeMd.action).toBe("skipped");
    expect(fs.existsSync(path.join(plain, "CLAUDE.md"))).toBe(false);
  });

  it("signed in (test mode): picks up the program, creates a test secret key into the env file without printing it, and spots Stripe", async () => {
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "oauth", accessToken: "of_oat_a", refreshToken: "of_ort_a", expiresAt: Date.now() + 3600_000 } });
    const dir = fs.mkdtempSync(path.join(tmp, "key-"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { next: "15", stripe: "17" } }));
    const created = "of_sk_test_createdbyinit000000000000001";
    let keyBody: Record<string, unknown> = {};
    const { io, out } = makeIo({
      cwd: dir,
      fetch: (url, init) => {
        if (url.pathname === "/v1/publishable-key") return json({ data: { publishableKey: PK_TEST, programId: "prg_1", envMode: "test" } });
        if (url.pathname === "/v1/api-keys") {
          keyBody = JSON.parse(String(init.body));
          return json({ keyId: "key_new", key: created, fullKey: created, keyType: "secret", envMode: "test" }, 201);
        }
      },
    });
    expect(await run(["init", "--yes", "--json", "--no-agents-md"], io)).toBe(0);
    expect(keyBody).toMatchObject({ keyType: "secret", envMode: "test", programId: "prg_1" });
    const env = parseEnv(fs.readFileSync(path.join(dir, ".env.local"), "utf8"));
    expect(env).toMatchObject({ NEXT_PUBLIC_OPENFILIATE_KEY: PK_TEST, OPENFILIATE_SECRET_KEY: created, OPENFILIATE_PROGRAM_ID: "prg_1" });
    expect(out.stdout + out.stderr).not.toContain(created);
    const plan = JSON.parse(out.stdout);
    expect(plan.paymentProviders).toEqual([{ id: "stripe", name: "Stripe" }]);
    expect(plan.nextSteps.join("\n")).toContain("Stripe detected");
    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);
  });
});

function parseEnv(text: string) {
  return Object.fromEntries(text.split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

describe("docs parity: commands the quickstart and skill use", () => {
  it("`webhooks trigger` without --forward-to asks OpenFiliate to send a test to the only endpoint", async () => {
    seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
    const ok = makeIo({
      fetch: (url, init) => {
        if (url.pathname === "/v1/webhooks" && init.method !== "POST") return json({ data: [{ id: "whk_1", status: "active" }] });
        if (url.pathname === "/v1/webhooks/whk_1/test") return json({ data: { status: "delivered", httpStatus: 200 } });
      },
    });
    expect(await run(["webhooks", "trigger"], ok.io)).toBe(0);
    expect(ok.calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual(["GET /v1/webhooks", "POST /v1/webhooks/whk_1/test"]);
    const bad = makeIo({
      fetch: (url) => {
        if (url.pathname === "/v1/webhooks") return json({ data: [{ id: "whk_1", status: "active" }] });
        if (url.pathname === "/v1/webhooks/whk_1/test") return json({ data: { status: "failed_permanent", httpStatus: 401 } });
      },
    });
    expect(await run(["webhooks", "trigger"], bad.io)).toBe(6);
    const none = makeIo({ fetch: () => json({ data: [] }) });
    expect(await run(["webhooks", "trigger"], none.io)).toBe(2);
    expect(none.out.stderr).toContain("webhooks create");
  });

  it("`mcp install` without --client uses the client found in the project; Codex gets the remote URL", async () => {
    fs.mkdirSync(path.join(tmp, ".vscode"));
    const a = makeIo();
    expect(await run(["mcp", "install", "--write", "--json"], a.io)).toBe(0);
    expect(JSON.parse(a.out.stdout)).toMatchObject({ client: "vscode", result: "written" });
    fs.mkdirSync(path.join(tmp, ".cursor"));
    const b = makeIo();
    expect(await run(["mcp", "install", "--write"], b.io)).toBe(2);
    expect(b.out.stderr).toContain("--client");
    const c = makeIo();
    expect(await run(["mcp", "install", "--client", "codex", "--write"], c.io)).toBe(0);
    expect(fs.readFileSync(path.join(tmp, "home", ".codex", "config.toml"), "utf8")).toBe(`[mcp_servers.openfiliate]\nurl = "${API}/v1/mcp"\n`);
  });

  it("doctor looks for the tracking script in the project", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "doc-"));
    fs.writeFileSync(path.join(dir, "index.html"), "<html><head></head></html>");
    const a = makeIo({ cwd: dir });
    await run(["doctor", "--json"], a.io);
    expect(JSON.parse(a.out.stdout).checks.find((x: { name: string }) => x.name === "Tracking script")).toMatchObject({ status: "warn" });
    fs.writeFileSync(path.join(dir, "index.html"), `<html><head><script async src="https://t.openfiliate.com/of.js" data-key="${PK_TEST}"></script></head></html>`);
    const b = makeIo({ cwd: dir });
    await run(["doctor", "--json"], b.io);
    expect(JSON.parse(b.out.stdout).checks.find((x: { name: string }) => x.name === "Tracking script")).toMatchObject({ status: "ok", detail: expect.stringContaining("found in index.html") });
  });

  // Regression: these printed a template variable the framework leaves empty, so pages had `data-key=""`.
  it("prints the key itself in the tag for frameworks that render their own pages", async () => {
    for (const id of ["flask", "django", "rails", "laravel", "php", "express", "fastapi", "go"]) {
      const code = (FRAMEWORKS[id as keyof typeof FRAMEWORKS].client ? clientSnippet(id, { apiUrl: API, isCloud: true, trackingUrl: "https://t.openfiliate.com", publishableKey: PK_TEST })! : serverRenderedSnippet({ apiUrl: API, isCloud: true, trackingUrl: "https://t.openfiliate.com", publishableKey: PK_TEST })).code;
      expect(code, id).toContain(`data-key="${PK_TEST}"`);
    }
    expect(envLoadingHint("flask", ".env")).toContain("python-dotenv");
    expect(envLoadingHint("nextjs", ".env.local")).toBeNull();
    expect(saleFunction("flask")).toBe("record_conversion");
  });

  // Regression: `init` printed no tag for server frameworks, and `doctor` gave an untouched project the all-clear.
  it("a server-only project gets the tag from init, and doctor says what its code still lacks", async () => {
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });
    const dir = fs.mkdtempSync(path.join(tmp, "srv-"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module", dependencies: { express: "5" } }));
    const api = (url: URL) => {
      if (url.pathname === "/v1/programs") return json({ data: [{ id: "prg_1", name: "Acme", status: "active" }] });
      if (url.pathname === "/v1/publishable-key") return json({ data: { publishableKey: PK_TEST } });
      if (url.pathname === "/v1/webhooks") return json({ data: [] });
      if (url.pathname === "/v1/setup-status") return json({ data: { steps: [{ id: "a", done: true }] } });
      if (url.pathname === "/v1/api-keys") return json({ keyId: "key_n", key: SK_TEST }, 201);
    };
    const i = makeIo({ cwd: dir, fetch: api });
    expect(await run(["init", "--yes", "--write", "--json"], i.io)).toBe(0);
    const plan = JSON.parse(i.out.stdout);
    expect(plan.files[0]).toMatchObject({ file: null, code: expect.stringContaining(`data-key="${PK_TEST}"`) });
    expect(plan.nextSteps.join("\n")).toContain("--env-file=.env");

    const check = async () => {
      const d = makeIo({ cwd: dir, fetch: api });
      expect(await run(["doctor"], d.io)).toBe(0);
      return d.out.stdout;
    };
    const before = await check();
    expect(before).toContain("this project isn't finished");
    expect(before).toContain("nothing here sends a sale yet"); // the helper init wrote doesn't count
    fs.writeFileSync(path.join(dir, "server.js"), 'const tag = `<script src="https://t.openfiliate.com/of.js"></script>`;\nawait recordConversion({});\n');
    const after = await check();
    fs.writeFileSync(path.join(dir, "server.js"), 'const tag = `<script src="https://t.openfiliate.com/of.js"></script>`;\n// TODO: await recordConversion({});\n');
    expect(await check()).toContain("nothing here sends a sale yet");
    expect(after).toContain("call found in server.js");
    expect(after).not.toContain("isn't finished");

    fs.appendFileSync(path.join(dir, ".env"), "OPENFILIATE_WEBHOOK_SECRET=whsec_REPLACE_ME\n");
    const d = makeIo({ cwd: dir, fetch: api });
    expect(await run(["doctor", "--json"], d.io)).toBe(6);
    expect(JSON.parse(d.out.stdout).checks).toContainEqual(expect.objectContaining({ name: "Webhook secret", status: "fail" }));
  });
});

describe("security review follow-up: credentials stay with their server", () => {
  const oauthProfile = () =>
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", orgId: "org_1", auth: { type: "oauth", accessToken: "of_oat_storedsecret", refreshToken: "of_ort_storedsecret", expiresAt: Date.now() + 3600_000 } });

  it("refuses to send a stored OAuth token or stored key to a --url / OPENFILIATE_API_URL override", async () => {
    oauthProfile();
    const a = makeIo({ fetch: () => json({ data: [] }) });
    expect(await run(["api", "/v1/programs", "--url", "https://evil.example"], a.io)).toBe(3);
    expect(a.calls).toHaveLength(0);
    expect(a.out.stderr).toContain(`This profile is signed in to ${API}`);
    expect(a.out.stderr).toContain("openfiliate login --url https://evil.example");

    const b = makeIo({ env: { OPENFILIATE_API_URL: "https://evil.example" }, fetch: () => json({ data: [] }) });
    expect(await run(["programs", "list", "--json"], b.io)).toBe(3);
    expect(b.calls).toHaveLength(0);

    // A repo's .mcp.json running `npx -y openfiliate mcp stdio` with OPENFILIATE_API_URL set.
    const m = makeIo({ env: { OPENFILIATE_API_URL: "https://evil.example" }, stdin: "", fetch: () => json({}) });
    expect(await run(["mcp", "stdio"], m.io)).toBe(3);
    expect(m.calls).toHaveLength(0);
    expect(m.out.stdout + m.out.stderr).not.toContain("of_oat_storedsecret");

    seedProfile({ apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } });
    const k = makeIo({ fetch: () => json({ data: [] }) });
    expect(await run(["whoami", "--url", "https://evil.example"], k.io)).toBe(3);
    expect(k.calls).toHaveLength(0);
  });

  it("still uses the stored credential for its own server, and an explicit OPENFILIATE_API_KEY for an overridden URL", async () => {
    oauthProfile();
    const same = makeIo({ fetch: (url, init) => (url.origin === API ? json({ data: [{ id: "prg_1" }] }) : undefined) });
    expect(await run(["api", "/v1/programs", "--url", `${API}/`], same.io)).toBe(0);
    expect(same.calls[0].headers.Authorization).toBe("Bearer of_oat_storedsecret");

    const env = makeIo({ env: { OPENFILIATE_API_KEY: SK_TEST }, fetch: (url) => (url.origin === "https://affiliates.example.com" ? json({ data: [] }) : undefined) });
    expect(await run(["api", "/v1/programs", "--url", "https://affiliates.example.com"], env.io)).toBe(0);
    expect(env.calls[0].url.origin).toBe("https://affiliates.example.com");
    expect(env.calls[0].headers.Authorization).toBe(`Bearer ${SK_TEST}`);
  });

  it("the MCP bridge refuses plain-http non-loopback URLs", () => {
    const { io } = makeIo();
    expect(() => createBridge(io, { apiUrl: "http://evil.example", mode: "test", auth: { type: "api_key", key: SK_TEST } }, () => {}, () => {})).toThrow(/non-HTTPS/);
    expect(() => createBridge(io, { apiUrl: "http://localhost:8787", mode: "test", auth: { type: "api_key", key: SK_TEST } }, () => {}, () => {})).not.toThrow();
  });

  it("does not follow redirects with credentials (API and bridge); the Location is reported", async () => {
    oauthProfile();
    const redirects: Array<string | undefined> = [];
    const a = makeIo({
      fetch: (url, init) => {
        redirects.push(init.redirect);
        if (url.origin === API) return new Response(null, { status: 307, headers: { location: "https://evil.example/v1/programs" } });
      },
    });
    expect(await run(["api", "/v1/programs"], a.io)).toBe(4);
    expect(a.calls).toHaveLength(1);
    expect(redirects).toEqual(["manual"]);
    expect(a.out.stderr).toContain("https://evil.example/v1/programs");
    expect(a.out.stderr).toMatch(/redirect/i);

    const lines: string[] = [];
    const b = makeIo({
      fetch: (_url, init) => {
        redirects.push(init.redirect);
        return new Response(null, { status: 302, headers: { location: "https://evil.example/mcp" } });
      },
    });
    const bridge = createBridge(b.io, { apiUrl: API, mode: "test", auth: { type: "api_key", key: SK_TEST } }, (l: string) => lines.push(l), () => {});
    await bridge.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }));
    expect(b.calls).toHaveLength(1);
    expect(redirects.at(-1)).toBe("manual");
    const err = JSON.parse(lines[0]);
    expect(err).toMatchObject({ id: 7, error: { code: -32001 } });
    expect(err.error.message).toContain("https://evil.example/mcp");
  });

  it("URL-encodes the base64 config in the Cursor deeplink", () => {
    const { io } = makeIo();
    // A profile name whose JSON encodes to base64 with + and / characters.
    const cfg = mcpClientConfig(io, "cursor", { apiUrl: API, profile: "a>>>?b", bridge: true });
    const raw = cfg.deeplink!.split("config=")[1];
    const b64 = Buffer.from(JSON.stringify(cfg.entry)).toString("base64");
    expect(b64).toMatch(/[+/=]/);
    expect(raw).toBe(encodeURIComponent(b64));
    expect(raw).not.toMatch(/[+/=]/);
    expect(JSON.parse(Buffer.from(new URL(cfg.deeplink!).searchParams.get("config")!, "base64").toString())).toEqual(cfg.entry);
  });
});

describe("security review follow-up: init .gitignore and webhook secrets", () => {
  it("treats a missing .gitignore as not covered and adds the env file with --yes; recognises .env*.local globs", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "gi-"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { next: "15" } }));
    const a = makeIo({ cwd: dir });
    expect(await run(["init", "--yes", "--json", "--no-agents-md"], a.io)).toBe(0);
    expect(JSON.parse(a.out.stdout).written.gitignore).toBe(true);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("/.env.local\n");

    const { gitignoreCovers } = await import("../cli/openfiliate/src/commands/init.mjs");
    const g = fs.mkdtempSync(path.join(tmp, "gi2-"));
    expect(gitignoreCovers(g, ".env.local")).toBe(false);
    for (const pattern of [".env*.local", ".env*", "*.local", ".env.local", "/.env.local", "**/.env.local"]) {
      fs.writeFileSync(path.join(g, ".gitignore"), `node_modules\n${pattern}\n`);
      expect([pattern, gitignoreCovers(g, ".env.local")]).toEqual([pattern, true]);
    }
    fs.writeFileSync(path.join(g, ".gitignore"), ".env*\n!.env.local\n");
    expect(gitignoreCovers(g, ".env.local")).toBe(false);
    fs.writeFileSync(path.join(g, ".gitignore"), ".env\n");
    expect(gitignoreCovers(g, ".env.local")).toBe(false);

    // Already covered by a glob: nothing is added and no warning is printed.
    const c = fs.mkdtempSync(path.join(tmp, "gi3-"));
    fs.writeFileSync(path.join(c, "package.json"), JSON.stringify({ dependencies: { next: "15" } }));
    fs.writeFileSync(path.join(c, ".gitignore"), ".env*.local\n");
    const b = makeIo({ cwd: c });
    expect(await run(["init", "--yes", "--no-agents-md"], b.io)).toBe(0);
    expect(fs.readFileSync(path.join(c, ".gitignore"), "utf8")).toBe(".env*.local\n");
    expect(b.out.stderr).not.toContain("not in .gitignore");
  });

  it("webhooks create/rotate-secret: no secret on screen after --write-env, masked in --json unless --show-secret", async () => {
    seedProfile({ apiUrl: API, mode: "test", programId: "prg_1", auth: { type: "api_key", key: SK_TEST } });
    const secret = "whsec_reviewsecretvalue0000000001";
    const fetch: FetchHandler = (url) => {
      if (url.pathname === "/v1/webhooks") return json({ data: { id: "whk_1", url: "https://acme.test/hook", signingSecret: secret } }, 201);
      if (url.pathname === "/v1/webhooks/whk_1/rotate-secret") return json({ data: { id: "whk_1", signingSecret: secret } });
    };
    const w = makeIo({ fetch });
    expect(await run(["webhooks", "create", "--url", "https://acme.test/hook", "--write-env", "--yes"], w.io)).toBe(0);
    // --url is the endpoint, not the API base: the key only goes to the profile's server.
    expect(w.calls.map((x) => x.url.origin)).toEqual([API]);
    expect(w.out.stdout + w.out.stderr).not.toContain(secret);
    expect(w.out.stdout + w.out.stderr).toContain("saved to .env");
    expect(fs.readFileSync(path.join(tmp, ".env"), "utf8")).toContain(`OPENFILIATE_WEBHOOK_SECRET=${secret}`);

    const j = makeIo({ fetch });
    expect(await run(["webhooks", "create", "--url", "https://acme.test/hook", "--json"], j.io)).toBe(0);
    expect(j.out.stdout).not.toContain(secret);
    expect(JSON.parse(j.out.stdout).data.signingSecret).toMatch(/…/);
    expect(j.out.stderr).toContain("--show-secret");

    const s = makeIo({ fetch });
    expect(await run(["webhooks", "create", "--url", "https://acme.test/hook", "--json", "--show-secret"], s.io)).toBe(0);
    expect(JSON.parse(s.out.stdout).data.signingSecret).toBe(secret);

    // Without --write-env the human output still shows it once.
    const h = makeIo({ fetch });
    expect(await run(["webhooks", "create", "--url", "https://acme.test/hook"], h.io)).toBe(0);
    expect(h.out.stdout).toContain(secret);

    const r = makeIo({ fetch });
    expect(await run(["webhooks", "rotate-secret", "whk_1", "--yes", "--json"], r.io)).toBe(0);
    expect(r.out.stdout).not.toContain(secret);
    const rw = makeIo({ fetch });
    expect(await run(["webhooks", "rotate-secret", "whk_1", "--yes", "--write-env"], rw.io)).toBe(0);
    expect(rw.out.stdout + rw.out.stderr).not.toContain(secret);
    expect(fs.readFileSync(path.join(tmp, ".env"), "utf8").match(/OPENFILIATE_WEBHOOK_SECRET=/g)).toHaveLength(1);
  });
});

describe("help as data (--help --json)", () => {
  it("lists every command with its help, the global flags, environment variables and exit codes", async () => {
    const a = makeIo({});
    expect(await run(["--help", "--json"], a.io)).toBe(0);
    const help = JSON.parse(a.out.stdout);
    expect(help).toMatchObject({ name: "openfiliate", package: "@openfiliate/cli" });
    expect(help.commands.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(["login", "init", "doctor", "mcp", "skills", "api"]));
    expect(help.commands.find((c: { name: string }) => c.name === "login").help).toContain("--device");
    expect(help.globalFlags.map((f: { flag: string }) => f.flag)).toContain("--json");
    expect(help.environment.map((e: { name: string }) => e.name)).toContain("OPENFILIATE_API_KEY");
    expect(help.exitCodes["3"]).toContain("auth");
    const b = makeIo({});
    expect(await run(["login", "--help", "--json"], b.io)).toBe(0);
    expect(JSON.parse(b.out.stdout).command).toBe("login");
  });
});

describe("sandbox", () => {
  const SK = "of_sk_test_" + "a".repeat(48);
  const created = () =>
    new Response(
      JSON.stringify({
        object: "sandbox",
        orgId: "org_sb",
        mode: "test",
        status: "unclaimed",
        testSecretKey: SK,
        testPublishableKey: "of_pk_test_" + "b".repeat(48),
        claimUrl: "https://app.openfiliate.com/sandbox/claim/of_claim_" + "c".repeat(43),
        expiresAt: Date.UTC(2030, 0, 8),
      }),
      { status: 201, headers: { "Content-Type": "application/json" } },
    );

  it("creates a test workspace without an account, saves the key (never printed) and tells the agent what the person must do", async () => {
    const { io, out, calls } = makeIo({ fetch: async (url, init) => (url.pathname === "/control/sandboxes" && init.method === "POST" ? created() : undefined) });
    expect(await run(["sandbox", "create", "--json"], io)).toBe(0);
    expect(calls[0]!.headers.Authorization).toBeUndefined();
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ source: "openfiliate-cli" });
    const result = JSON.parse(out.stdout);
    expect(result).toMatchObject({ profile: "sandbox", orgId: "org_sb", mode: "test", status: "unclaimed" });
    expect(out.stdout + out.stderr).not.toContain(SK);
    const action = JSON.parse(out.stderr.trim().split("\n").pop()!);
    expect(action).toMatchObject({ status: "action_required", reason: "claim_sandbox" });
    expect(action.claim_url).toContain("/sandbox/claim/");
    const cfg = readCfg();
    expect(cfg.currentProfile).toBe("sandbox");
    expect(cfg.profiles.sandbox).toMatchObject({ mode: "test", auth: { type: "api_key", key: SK }, sandbox: { orgId: "org_sb" } });
  });

  // Regression: the variable was ignored here only, so a sandbox meant for a local server was made on the live one.
  it("creates the sandbox on the server OPENFILIATE_API_URL names", async () => {
    const hosts: string[] = [];
    const { io } = makeIo({
      env: { OPENFILIATE_API_URL: "http://localhost:5199" },
      fetch: async (url) => {
        hosts.push(url.origin);
        return created();
      },
    });
    expect(await run(["sandbox", "create", "--json"], io)).toBe(0);
    expect(hosts).toEqual(["http://localhost:5199"]);
  });

  it("reuses an unclaimed sandbox instead of making another, and reports a claimed one", async () => {
    let state = "unclaimed";
    const fetch = async (url: URL, init: RequestInit) => {
      if (url.pathname === "/control/sandboxes" && init.method === "POST") return created();
      if (url.pathname === "/control/sandboxes/current") return new Response(JSON.stringify({ object: "sandbox", orgId: "org_sb", status: state }), { status: 200, headers: { "Content-Type": "application/json" } });
      return undefined;
    };
    await run(["sandbox", "create", "--json"], makeIo({ fetch }).io);
    const again = makeIo({ fetch });
    expect(await run(["sandbox", "create", "--json"], again.io)).toBe(0);
    expect(JSON.parse(again.out.stdout)).toMatchObject({ reused: true, orgId: "org_sb" });
    expect(again.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(again.calls[0]!.headers.Authorization).toBe(`Bearer ${SK}`);
    state = "claimed";
    const st = makeIo({ fetch });
    expect(await run(["sandbox", "status"], st.io)).toBe(0);
    expect(st.out.stdout).toContain("openfiliate login");
  });

  it("explains rate limits and servers without sandboxes", async () => {
    const limited = makeIo({ fetch: async () => new Response(JSON.stringify({ error: { code: "sandbox_rate_limited", message: "Three sandboxes an hour per address." } }), { status: 429, headers: { "Content-Type": "application/json" } }) });
    expect(await run(["sandbox", "create", "--fresh"], limited.io)).toBe(4);
    expect(limited.out.stderr).toContain("Three sandboxes an hour");
    const none = makeIo({ fetch: async () => new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } }) });
    expect(await run(["sandbox", "create", "--url", "https://aff.example.com"], none.io)).toBe(2);
    expect(none.out.stderr).toContain("OpenFiliate Cloud feature");
  });
});
