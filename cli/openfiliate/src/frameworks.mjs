/**
 * Framework detection (from package files) and the integration snippets `openfiliate init` shows
 * or writes: the browser tracker, a server-side conversion call and webhook verification.
 *
 * The snippets call the REST API with fetch/stdlib HTTP so they work before the SDK packages are
 * published; they follow the same contract as @openfiliate/sdk-server (POST /v1/conversions,
 * OpenFiliate-Signature `t=…,v1=…`).
 */
import fs from "node:fs";
import path from "node:path";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const exists = (p) => {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
};

/** Framework catalogue: `lang` picks the server snippet, `client` the browser snippet. */
export const FRAMEWORKS = {
  nextjs: { name: "Next.js", lang: "node", client: "next", publicEnv: "NEXT_PUBLIC_OPENFILIATE_KEY", envFile: ".env.local" },
  remix: { name: "Remix / React Router", lang: "node", client: "html", publicEnv: "OPENFILIATE_PUBLISHABLE_KEY", envFile: ".env" },
  nuxt: { name: "Nuxt", lang: "node", client: "html", publicEnv: "NUXT_PUBLIC_OPENFILIATE_KEY", envFile: ".env" },
  sveltekit: { name: "SvelteKit", lang: "node", client: "html", publicEnv: "PUBLIC_OPENFILIATE_KEY", envFile: ".env" },
  astro: { name: "Astro", lang: "node", client: "html", publicEnv: "PUBLIC_OPENFILIATE_KEY", envFile: ".env" },
  "react-vite": { name: "React (Vite)", lang: null, client: "vite", publicEnv: "VITE_OPENFILIATE_KEY", envFile: ".env.local" },
  "vue-vite": { name: "Vue (Vite)", lang: null, client: "vite", publicEnv: "VITE_OPENFILIATE_KEY", envFile: ".env.local" },
  react: { name: "React", lang: null, client: "html", publicEnv: "REACT_APP_OPENFILIATE_KEY", envFile: ".env" },
  express: { name: "Express", lang: "node", client: null, envFile: ".env" },
  fastify: { name: "Fastify", lang: "node", client: null, envFile: ".env" },
  hono: { name: "Hono", lang: "node", client: null, envFile: ".env" },
  koa: { name: "Koa", lang: "node", client: null, envFile: ".env" },
  nestjs: { name: "NestJS", lang: "node", client: null, envFile: ".env" },
  node: { name: "Node.js", lang: "node", client: null, envFile: ".env" },
  django: { name: "Django", lang: "python", client: "html", publicEnv: "OPENFILIATE_PUBLISHABLE_KEY", envFile: ".env" },
  flask: { name: "Flask", lang: "python", client: "html", publicEnv: "OPENFILIATE_PUBLISHABLE_KEY", envFile: ".env" },
  fastapi: { name: "FastAPI", lang: "python", client: null, envFile: ".env" },
  python: { name: "Python", lang: "python", client: null, envFile: ".env" },
  rails: { name: "Ruby on Rails", lang: "ruby", client: "html", publicEnv: "OPENFILIATE_PUBLISHABLE_KEY", envFile: ".env" },
  laravel: { name: "Laravel", lang: "php", client: "html", publicEnv: "OPENFILIATE_PUBLISHABLE_KEY", envFile: ".env" },
  php: { name: "PHP", lang: "php", client: "html", publicEnv: "OPENFILIATE_PUBLISHABLE_KEY", envFile: ".env" },
  go: { name: "Go", lang: "go", client: null, envFile: ".env" },
  html: { name: "Static HTML", lang: null, client: "html", publicEnv: null, envFile: null },
};

/**
 * Detects frameworks in `dir`, most specific first.
 * @returns {Array<{ id: string, name: string, evidence: string }>}
 */
export function detectFrameworks(dir) {
  const found = [];
  const add = (id, evidence) => {
    if (!found.some((f) => f.id === id)) found.push({ id, name: FRAMEWORKS[id].name, evidence });
  };
  const pkg = readJson(path.join(dir, "package.json"));
  if (pkg) {
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const has = (n) => Object.prototype.hasOwnProperty.call(deps, n);
    if (has("next")) add("nextjs", "package.json: next");
    if (has("@remix-run/react") || has("@react-router/dev")) add("remix", "package.json: remix/react-router");
    if (has("nuxt")) add("nuxt", "package.json: nuxt");
    if (has("@sveltejs/kit")) add("sveltekit", "package.json: @sveltejs/kit");
    if (has("astro")) add("astro", "package.json: astro");
    if (has("vite") && has("react") && !has("next")) add("react-vite", "package.json: vite + react");
    if (has("vite") && has("vue") && !has("nuxt")) add("vue-vite", "package.json: vite + vue");
    if (has("react-scripts")) add("react", "package.json: react-scripts");
    if (has("@nestjs/core")) add("nestjs", "package.json: @nestjs/core");
    if (has("express")) add("express", "package.json: express");
    if (has("fastify")) add("fastify", "package.json: fastify");
    if (has("hono")) add("hono", "package.json: hono");
    if (has("koa")) add("koa", "package.json: koa");
    if (!found.length) add("node", "package.json");
  }
  const py = [readText(path.join(dir, "requirements.txt")), readText(path.join(dir, "pyproject.toml")), readText(path.join(dir, "Pipfile"))]
    .join("\n")
    .toLowerCase();
  if (py.trim() || exists(path.join(dir, "manage.py"))) {
    if (/\bdjango\b/.test(py) || exists(path.join(dir, "manage.py"))) add("django", "Django in Python requirements");
    else if (/\bfastapi\b/.test(py)) add("fastapi", "FastAPI in Python requirements");
    else if (/\bflask\b/.test(py)) add("flask", "Flask in Python requirements");
    else add("python", "Python project files");
  }
  const gemfile = readText(path.join(dir, "Gemfile"));
  if (/gem\s+["']rails["']/.test(gemfile)) add("rails", "Gemfile: rails");
  const composer = readJson(path.join(dir, "composer.json"));
  if (composer) {
    const req = { ...(composer.require || {}), ...(composer["require-dev"] || {}) };
    if (req["laravel/framework"]) add("laravel", "composer.json: laravel/framework");
    else add("php", "composer.json");
  }
  if (exists(path.join(dir, "go.mod"))) add("go", "go.mod");
  if (!found.length && (exists(path.join(dir, "index.html")) || exists(path.join(dir, "public", "index.html")))) add("html", "index.html");
  return found;
}

/** What the helper `init` writes calls the function that sends a sale. */
export const saleFunction = (frameworkId) => ({ python: "record_conversion", ruby: "record_conversion", go: "RecordConversion" })[(FRAMEWORKS[frameworkId] || {}).lang] || "recordConversion";

/** How to load the env file, for frameworks that don't do it themselves; null for those that do. */
export function envLoadingHint(frameworkId, envFile) {
  const fw = FRAMEWORKS[frameworkId];
  if (!fw) return null;
  if (["express", "fastify", "hono", "koa", "nestjs", "node"].includes(frameworkId)) return `Node doesn't read ${envFile} by itself: start the app with \`node --env-file=${envFile} …\` (Node 20.6 or newer) or load it with dotenv, unless it already does.`;
  if (fw.lang === "python") return `${fw.name} doesn't read ${envFile} by itself: load it when the app starts, for example with python-dotenv's load_dotenv(), unless it already does.`;
  if (fw.lang === "ruby") return `Rails doesn't read ${envFile} by itself: add the dotenv-rails gem, unless the app already loads it.`;
  if (frameworkId === "php" || fw.lang === "go") return `${fw.name} doesn't read ${envFile} by itself: load it when the app starts, unless it already does.`;
  return null;
}

/** Where `init` puts the webhook route for this framework. */
export const webhookPath = (serverFramework) => (serverFramework === "nextjs" ? "/api/openfiliate/webhook" : "/webhooks/openfiliate");

/** Environment variables the integration needs, in the order they are written to .env. */
export function envPlan(frameworkId, { publishableKey, secretKey, programId, webhookSecret, apiUrl, isCloud }) {
  const fw = FRAMEWORKS[frameworkId] || FRAMEWORKS.node;
  const vars = [];
  if (fw.client && fw.publicEnv) vars.push({ name: fw.publicEnv, value: publishableKey || "of_pk_test_REPLACE_ME", public: true, note: "Publishable key (safe in the browser)" });
  if (fw.lang) {
    // A server that renders its own pages needs the key for the script tag.
    if (!fw.client) vars.push({ name: "OPENFILIATE_PUBLISHABLE_KEY", value: publishableKey || "of_pk_test_REPLACE_ME", optional: true, note: "Publishable key for the script tag (safe in the browser)" });
    vars.push({ name: "OPENFILIATE_SECRET_KEY", value: secretKey || "of_sk_test_REPLACE_ME", note: "Secret key: server only, never in client code" });
    vars.push({ name: "OPENFILIATE_PROGRAM_ID", value: programId || "prg_REPLACE_ME", note: "Program the conversions belong to" });
    // Only once there is an endpoint: a made-up value would be a secret everyone knows, and the webhook
    // helper would accept events signed with it.
    if (webhookSecret) vars.push({ name: "OPENFILIATE_WEBHOOK_SECRET", value: webhookSecret, note: "Signing secret of your webhook endpoint" });
    if (!isCloud) vars.push({ name: "OPENFILIATE_API_URL", value: apiUrl, note: "Your self-hosted OpenFiliate URL" });
  }
  return vars;
}

function trackerSrc({ trackingUrl }) {
  return `${trackingUrl}/of.js`;
}

/** The plain tag, for a server framework whose templates init can't name. */
export function serverRenderedSnippet(opts) {
  return { ...clientSnippet("html", opts), title: "Tracker (if this project serves web pages: add to the <head> of every page)" };
}

/** Browser snippet. */
export function clientSnippet(frameworkId, opts) {
  const fw = FRAMEWORKS[frameworkId];
  if (!fw || !fw.client) return null;
  const src = trackerSrc(opts);
  const endpointAttr = opts.isCloud ? "" : `\n  data-endpoint="${opts.apiUrl}"`;
  const endpointJsx = opts.isCloud ? "" : `\n      data-endpoint="${opts.apiUrl}"`;
  if (fw.client === "next") {
    return {
      title: "Tracker (Next.js App Router)",
      file: "components/OpenFiliateScript.tsx",
      code: `import Script from "next/script";

/** Add <OpenFiliateScript /> inside <body> in app/layout.tsx. */
export function OpenFiliateScript() {
  return (
    <Script
      src="${src}"
      data-key={process.env.NEXT_PUBLIC_OPENFILIATE_KEY}${endpointJsx}
      strategy="afterInteractive"
    />
  );
}
`,
    };
  }
  if (fw.client === "vite") {
    return {
      title: "Tracker (index.html — Vite fills in %VITE_OPENFILIATE_KEY%)",
      file: null,
      code: `<script async src="${src}" data-key="%VITE_OPENFILIATE_KEY%"${endpointAttr.replace(/\n  /, " ")}></script>\n`,
    };
  }
  const key = fw.publicEnv ? `YOUR_${fw.publicEnv}` : "of_pk_test_YOUR_KEY";
  // The key itself, never a template variable: Flask, Django, plain PHP and a cached Laravel config all render a
  // missing variable as an empty key, which stops tracking without an error. Publishable keys are safe in pages.
  return {
    title: "Tracker (add to the <head> of every page)",
    file: null,
    code: `<script
  async
  src="${src}"
  data-key="${opts.publishableKey || key}"${endpointAttr}
></script>
`,
  };
}

const NODE_HELPER = (ts, apiUrl) => `import crypto from "node:crypto";

const API_URL = process.env.OPENFILIATE_API_URL || "${apiUrl}";

/** The click id the OpenFiliate tracker stored in the visitor's cookies (pass it into checkout). */
export function readClickId(cookieHeader${ts ? ": string | null" : ""})${ts ? ": string | null" : ""} {
  for (const part of (cookieHeader || "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "_of_clk" || name === "_of_clk_js") return decodeURIComponent(rest.join("="));
  }
  return null;
}

/** The partner's promo code the tracker stored, if the visitor came with one. */
export function readCouponCode(cookieHeader${ts ? ": string | null" : ""})${ts ? ": string | null" : ""} {
  for (const part of (cookieHeader || "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "_of_cpn") return decodeURIComponent(rest.join("="));
  }
  return null;
}

/**
 * Record a sale from your server, once it is paid. Amounts are integer minor units (4900 = $49.00).
 * Gross is what the buyer paid; taxAmountMinor is the part of it that is tax.
 * Use your order or billing event id as externalEventId so retries never double-count.
 * customerExternalId is your own user id; for a guest, something stable such as a hash of the email address.
 *
 * A payment provider's callback carries no visitor cookies: read the click id and code when checkout
 * starts, save them on the order, and pass them here.
 *
 *   await recordConversion({
 *     externalEventId: order.id, externalOrderId: order.id, customerExternalId: user.id,
 *     grossAmountMinor: 4900, currency: "USD", clickId: order.clickId, couponCode: order.couponCode,
 *   });
 */
export async function recordConversion(input${ts
  ? `: {
  externalEventId: string;
  externalOrderId: string;
  customerExternalId: string;
  grossAmountMinor: number;
  taxAmountMinor?: number;
  currency: string;
  clickId?: string | null;
  couponCode?: string | null;
  eventKind?: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
}`
  : ""}) {
  const res = await fetch(\`\${API_URL}/v1/conversions\`, {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.OPENFILIATE_SECRET_KEY}\`,
      "Content-Type": "application/json",
      "Idempotency-Key": input.externalEventId,
    },
    body: JSON.stringify({ programId: process.env.OPENFILIATE_PROGRAM_ID, eventKind: "initial", ...input }),
  });
  if (!res.ok) throw new Error(\`OpenFiliate \${res.status}: \${await res.text()}\`);
  return res.json();
}

/** Verify OpenFiliate-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>. */
export function verifyOpenFiliateWebhook(
  rawBody${ts ? ": string" : ""},
  header${ts ? ": string | null" : ""},
  secret = process.env.OPENFILIATE_WEBHOOK_SECRET || "",
  toleranceSec = 300,
)${ts ? ": boolean" : ""} {
  if (!header || !secret) return false;
  let t = NaN;
  const sigs${ts ? ": string[]" : ""} = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && Number.isNaN(t)) t = Number(v);
    else if (k === "v1" && v) sigs.push(v);
  }
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(\`\${t}.\${rawBody}\`).digest("hex"));
  return sigs.some((s) => {
    const b = Buffer.from(s);
    return b.length === expected.length && crypto.timingSafeEqual(b, expected);
  });
}
`;

const NEXT_WEBHOOK_ROUTE = (importPath) => `import { verifyOpenFiliateWebhook } from "${importPath}";

// POST /api/openfiliate/webhook — register this URL with \`openfiliate webhooks create --url …\`
export async function POST(req: Request) {
  const raw = await req.text(); // verify the raw body, before JSON.parse
  if (!verifyOpenFiliateWebhook(raw, req.headers.get("openfiliate-signature"))) {
    return new Response("invalid signature", { status: 401 });
  }
  const event = JSON.parse(raw) as { id: string; type: string; envMode: "test" | "live"; data: Record<string, unknown> };
  switch (event.type) {
    case "conversion.created":
      // e.g. mark the order as referred
      break;
    case "affiliate.approved":
      break;
  }
  return Response.json({ received: true });
}
`;

const EXPRESS_WEBHOOK = (importPath) => `import express from "express";
import { verifyOpenFiliateWebhook } from "${importPath}";

// Mount BEFORE app.use(express.json()) so the raw body is kept for verification.
export const openfiliateWebhook = express.Router();
openfiliateWebhook.post("/webhooks/openfiliate", express.text({ type: "application/json" }), (req, res) => {
  if (!verifyOpenFiliateWebhook(req.body, req.get("openfiliate-signature") ?? null)) {
    return res.status(401).send("invalid signature");
  }
  const event = JSON.parse(req.body);
  console.log("OpenFiliate event", event.type, event.id);
  res.json({ received: true });
});
`;

const PYTHON_HELPER = (apiUrl) => `"""OpenFiliate helpers: record conversions and verify webhooks (stdlib only)."""
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.request


def record_conversion(external_event_id, external_order_id, customer_external_id,
                      gross_amount_minor, currency, click_id=None, coupon_code=None, event_kind="initial",
                      tax_amount_minor=0):
    """Record a sale from your server, once it is paid.

    Amounts are integer minor units (4900 = $49.00): gross is what the buyer paid, tax the part of it that is tax.
    Use your order id as external_event_id, so retries never double-count. customer_external_id is your own user
    id; for a guest, use something stable such as a hash of the email address.

    A payment callback carries no visitor cookies: read _of_clk (click_id) and _of_cpn (coupon_code) when checkout
    starts, save them on the order, and pass them here.
    """
    api_url = os.environ.get("OPENFILIATE_API_URL", "${apiUrl}")
    body = json.dumps({
        "programId": os.environ["OPENFILIATE_PROGRAM_ID"],
        "externalEventId": external_event_id,
        "externalOrderId": external_order_id,
        "customerExternalId": customer_external_id,
        "grossAmountMinor": gross_amount_minor,
        "taxAmountMinor": tax_amount_minor,
        "currency": currency,
        "clickId": click_id,
        "couponCode": coupon_code,
        "eventKind": event_kind,
    }).encode()
    req = urllib.request.Request(f"{api_url}/v1/conversions", data=body, method="POST", headers={
        "Authorization": f"Bearer {os.environ['OPENFILIATE_SECRET_KEY']}",
        "Content-Type": "application/json",
        "Idempotency-Key": external_event_id,
    })
    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            return json.load(res)
    except urllib.error.HTTPError as err:
        # The body says what went wrong and what to do next.
        raise RuntimeError(f"OpenFiliate {err.code}: {err.read().decode(errors='replace')}") from err


def verify_openfiliate_webhook(raw_body: bytes, header: str, secret: str = None, tolerance_sec: int = 300) -> bool:
    """OpenFiliate-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>."""
    secret = secret or os.environ.get("OPENFILIATE_WEBHOOK_SECRET", "")
    if not header or not secret:
        return False
    t, sigs = None, []
    for part in header.split(","):
        k, _, v = part.strip().partition("=")
        if k == "t" and t is None:
            t = v
        elif k == "v1" and v:
            sigs.append(v)
    try:
        ts = int(t)
    except (TypeError, ValueError):
        return False
    if abs(time.time() - ts) > tolerance_sec:
        return False
    expected = hmac.new(secret.encode(), f"{ts}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, s) for s in sigs)
`;

const RUBY_HELPER = (apiUrl) => `# OpenFiliate helpers: record conversions and verify webhooks.
require "json"
require "net/http"
require "openssl"

module OpenFiliateClient
  API_URL = ENV.fetch("OPENFILIATE_API_URL", "${apiUrl}")

  # Amounts are integer minor units (4900 = $49.00). external_event_id makes retries safe.
  def self.record_conversion(external_event_id:, external_order_id:, customer_external_id:, gross_amount_minor:, currency:, click_id: nil, coupon_code: nil, event_kind: "initial")
    uri = URI("#{API_URL}/v1/conversions")
    req = Net::HTTP::Post.new(uri, "Content-Type" => "application/json",
                                    "Authorization" => "Bearer #{ENV.fetch('OPENFILIATE_SECRET_KEY')}",
                                    "Idempotency-Key" => external_event_id)
    req.body = {
      programId: ENV.fetch("OPENFILIATE_PROGRAM_ID"), externalEventId: external_event_id,
      externalOrderId: external_order_id, customerExternalId: customer_external_id,
      grossAmountMinor: gross_amount_minor, currency: currency, clickId: click_id,
      couponCode: coupon_code, eventKind: event_kind
    }.to_json
    res = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https") { |http| http.request(req) }
    raise "OpenFiliate #{res.code}: #{res.body}" unless res.is_a?(Net::HTTPSuccess)
    JSON.parse(res.body)
  end

  # OpenFiliate-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
  def self.verify_webhook(raw_body, header, secret = ENV["OPENFILIATE_WEBHOOK_SECRET"], tolerance = 300)
    return false if header.to_s.empty? || secret.to_s.empty?
    parts = header.split(",").map { |p| p.strip.split("=", 2) }
    t = parts.find { |k, _| k == "t" }&.last.to_i
    sigs = parts.select { |k, v| k == "v1" && v }.map(&:last)
    return false if t.zero? || (Time.now.to_i - t).abs > tolerance
    expected = OpenSSL::HMAC.hexdigest("SHA256", secret, "#{t}.#{raw_body}")
    sigs.any? { |s| ActiveSupport::SecurityUtils.secure_compare(expected, s) }
  end
end
`;

const PHP_HELPER = (apiUrl) => `<?php

namespace App\\Services;

/** OpenFiliate helpers: record conversions and verify webhooks. */
class OpenFiliate
{
    /** Amounts are integer minor units (4900 = $49.00). $externalEventId makes retries safe. */
    public static function recordConversion(array $input): array
    {
        $apiUrl = getenv('OPENFILIATE_API_URL') ?: '${apiUrl}';
        $payload = array_merge(['programId' => getenv('OPENFILIATE_PROGRAM_ID'), 'eventKind' => 'initial'], $input);
        $ch = curl_init($apiUrl . '/v1/conversions');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . getenv('OPENFILIATE_SECRET_KEY'),
                'Content-Type: application/json',
                'Idempotency-Key: ' . $input['externalEventId'],
            ],
            CURLOPT_POSTFIELDS => json_encode($payload),
        ]);
        $body = curl_exec($ch);
        $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($status >= 300) {
            throw new \\RuntimeException("OpenFiliate $status: $body");
        }
        return json_decode($body, true);
    }

    /** OpenFiliate-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")> */
    public static function verifyWebhook(string $rawBody, ?string $header, ?string $secret = null, int $tolerance = 300): bool
    {
        $secret = $secret ?? (getenv('OPENFILIATE_WEBHOOK_SECRET') ?: '');
        if (!$header || !$secret) {
            return false;
        }
        $t = null;
        $sigs = [];
        foreach (explode(',', $header) as $part) {
            [$k, $v] = array_pad(explode('=', trim($part), 2), 2, '');
            if ($k === 't' && $t === null) $t = (int) $v;
            elseif ($k === 'v1' && $v !== '') $sigs[] = $v;
        }
        if (!$t || abs(time() - $t) > $tolerance) {
            return false;
        }
        $expected = hash_hmac('sha256', $t . '.' . $rawBody, $secret);
        foreach ($sigs as $s) {
            if (hash_equals($expected, $s)) return true;
        }
        return false;
    }
}
`;

const GO_HELPER = (apiUrl) => `// Package openfiliate records conversions and verifies OpenFiliate webhooks.
package openfiliate

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

func apiURL() string {
	if u := os.Getenv("OPENFILIATE_API_URL"); u != "" {
		return u
	}
	return "${apiUrl}"
}

// Conversion amounts are integer minor units (4900 = $49.00).
type Conversion struct {
	ProgramID          string  \`json:"programId"\`
	ExternalEventID    string  \`json:"externalEventId"\`
	ExternalOrderID    string  \`json:"externalOrderId"\`
	CustomerExternalID string  \`json:"customerExternalId"\`
	GrossAmountMinor   int64   \`json:"grossAmountMinor"\`
	Currency           string  \`json:"currency"\`
	ClickID            *string \`json:"clickId,omitempty"\`
	CouponCode         *string \`json:"couponCode,omitempty"\`
	EventKind          string  \`json:"eventKind,omitempty"\`
}

func RecordConversion(c Conversion) error {
	if c.ProgramID == "" {
		c.ProgramID = os.Getenv("OPENFILIATE_PROGRAM_ID")
	}
	body, _ := json.Marshal(c)
	req, _ := http.NewRequest(http.MethodPost, apiURL()+"/v1/conversions", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+os.Getenv("OPENFILIATE_SECRET_KEY"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", c.ExternalEventID)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		b, _ := io.ReadAll(res.Body)
		return fmt.Errorf("openfiliate %d: %s", res.StatusCode, b)
	}
	return nil
}

// VerifyWebhook checks OpenFiliate-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>.
func VerifyWebhook(rawBody []byte, header, secret string) bool {
	if secret == "" {
		secret = os.Getenv("OPENFILIATE_WEBHOOK_SECRET")
	}
	if header == "" || secret == "" {
		return false
	}
	var ts int64
	var sigs []string
	for _, part := range strings.Split(header, ",") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) != 2 {
			continue
		}
		if kv[0] == "t" && ts == 0 {
			ts, _ = strconv.ParseInt(kv[1], 10, 64)
		} else if kv[0] == "v1" {
			sigs = append(sigs, kv[1])
		}
	}
	if ts == 0 || math.Abs(float64(time.Now().Unix()-ts)) > 300 {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strconv.FormatInt(ts, 10) + "."))
	mac.Write(rawBody)
	expected := hex.EncodeToString(mac.Sum(nil))
	for _, s := range sigs {
		if hmac.Equal([]byte(expected), []byte(s)) {
			return true
		}
	}
	return false
}
`;

function hasDir(dir, rel) {
  try {
    return fs.statSync(path.join(dir, rel)).isDirectory();
  } catch {
    return false;
  }
}

function relImport(fromFile, toFile) {
  let rel = path.relative(path.dirname(fromFile), toFile).replace(/\\/g, "/").replace(/\.(ts|tsx|js|mjs)$/, "");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/**
 * Server-side files for the framework: helper (conversion + verification) and, where the
 * framework has an obvious place for it, a webhook route.
 * @returns {Array<{ title: string, file: string, code: string }>}
 */
export function serverFiles(frameworkId, dir, opts) {
  const fw = FRAMEWORKS[frameworkId];
  if (!fw || !fw.lang) return [];
  const apiUrl = opts.apiUrl;
  const files = [];
  if (fw.lang === "node") {
    const ts = fs.existsSync(path.join(dir, "tsconfig.json"));
    const pkg = readJson(path.join(dir, "package.json")) || {};
    const ext = ts ? "ts" : pkg.type === "module" ? "js" : "mjs";
    const base = hasDir(dir, "src") ? "src/" : "";
    const helper = frameworkId === "nextjs" ? `${base}lib/openfiliate.${ext}` : `${base}openfiliate.${ext}`;
    files.push({ title: "Server helper: record conversions + verify webhooks", file: helper, code: NODE_HELPER(ts, apiUrl) });
    if (frameworkId === "nextjs") {
      const appDir = hasDir(dir, "src/app") ? "src/app" : hasDir(dir, "app") ? "app" : null;
      if (appDir) {
        const route = `${appDir}/api/openfiliate/webhook/route.${ts ? "ts" : "js"}`;
        const code = NEXT_WEBHOOK_ROUTE(relImport(route, helper));
        files.push({ title: "Webhook route (App Router)", file: route, code: ts ? code : code.replace("(req: Request)", "(req)").replace(/ as \{[^}]+\}/, "") });
      }
    } else if (frameworkId === "express") {
      const route = `${base}openfiliate-webhook.${ext}`;
      files.push({ title: "Webhook route (Express)", file: route, code: EXPRESS_WEBHOOK(`${relImport(route, helper)}${ext === "ts" ? "" : `.${ext}`}`) });
    }
  } else if (fw.lang === "python") {
    files.push({ title: "Server helper: record conversions + verify webhooks", file: "openfiliate_client.py", code: PYTHON_HELPER(apiUrl) });
  } else if (fw.lang === "ruby") {
    files.push({ title: "Server helper: record conversions + verify webhooks", file: "app/services/openfiliate_client.rb", code: RUBY_HELPER(apiUrl) });
  } else if (fw.lang === "php") {
    files.push({ title: "Server helper: record conversions + verify webhooks", file: "app/Services/OpenFiliate.php", code: PHP_HELPER(apiUrl) });
  } else if (fw.lang === "go") {
    files.push({ title: "Server helper: record conversions + verify webhooks", file: "openfiliate/openfiliate.go", code: GO_HELPER(apiUrl) });
  }
  return files;
}

/** Parses KEY=value lines (no interpolation); used to avoid overwriting existing .env entries. */
export function parseEnvFile(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/**
 * Payment providers with an OpenFiliate connector that records sales by itself (then the server
 * must not also send the same sale). Detected from dependencies.
 */
const PROVIDER_DEPS = [
  { id: "stripe", name: "Stripe", deps: ["stripe", "@stripe/stripe-js"], py: /\bstripe\b/, gem: /gem\s+["']stripe["']/, composer: "stripe/stripe-php", go: "github.com/stripe/stripe-go" },
  { id: "paddle", name: "Paddle", deps: ["@paddle/paddle-node-sdk", "@paddle/paddle-js"], py: /\bpaddle-python-sdk\b/ },
  { id: "lemonsqueezy", name: "Lemon Squeezy", deps: ["@lemonsqueezy/lemonsqueezy.js"] },
  { id: "polar", name: "Polar", deps: ["@polar-sh/sdk", "@polar-sh/nextjs"], py: /\bpolar-sdk\b/ },
  { id: "shopify", name: "Shopify", deps: ["@shopify/shopify-api", "@shopify/hydrogen", "@shopify/shopify-app-remix"] },
  { id: "revenuecat", name: "RevenueCat", deps: ["react-native-purchases", "@revenuecat/purchases-js", "purchases_flutter"] },
  { id: "woocommerce", name: "WooCommerce", deps: ["@woocommerce/woocommerce-rest-api"] },
];

export function detectPaymentProviders(dir) {
  const pkg = readJson(path.join(dir, "package.json")) || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const py = [readText(path.join(dir, "requirements.txt")), readText(path.join(dir, "pyproject.toml"))].join("\n").toLowerCase();
  const gem = readText(path.join(dir, "Gemfile"));
  const composer = readText(path.join(dir, "composer.json"));
  const gomod = readText(path.join(dir, "go.mod"));
  return PROVIDER_DEPS.filter(
    (p) =>
      p.deps.some((d) => Object.prototype.hasOwnProperty.call(deps, d)) ||
      (p.py && p.py.test(py)) ||
      (p.gem && p.gem.test(gem)) ||
      (p.composer && composer.includes(p.composer)) ||
      (p.go && gomod.includes(p.go)),
  ).map(({ id, name }) => ({ id, name }));
}

export const AGENTS_START = "<!-- openfiliate:start";
export const AGENTS_END = "<!-- openfiliate:end -->";

/** The AGENTS.md block template: bundled in the package at publish time, or read from the repo checkout. */
export function readAgentsTemplate(pkgRoot) {
  for (const p of [path.join(pkgRoot, "templates", "AGENTS.openfiliate.md"), path.join(pkgRoot, "..", "templates", "AGENTS.openfiliate.md")]) {
    const t = readText(p);
    if (t.includes(AGENTS_START) && t.includes(AGENTS_END)) return t;
  }
  return null;
}

export function renderAgentsBlock(template, { apiUrl, docsUrl }) {
  return template.replace(/\{\{API_URL\}\}/g, apiUrl).replace(/\{\{DOCS_URL\}\}/g, docsUrl).trim();
}

/** Replaces the block between the markers, or appends it. Returns the new file text. */
export function upsertAgentsBlock(existing, block) {
  const text = existing || "";
  const start = text.indexOf(AGENTS_START);
  const endIdx = start === -1 ? -1 : text.indexOf(AGENTS_END, start);
  if (start !== -1 && endIdx !== -1) {
    return `${text.slice(0, start)}${block}${text.slice(endIdx + AGENTS_END.length)}`;
  }
  if (!text.trim()) return `${block}\n`;
  return `${text.replace(/\s*$/, "")}\n\n${block}\n`;
}

/**
 * Claude Code reads AGENTS.md only when the project has no CLAUDE.md; with one, it must import it
 * (`@AGENTS.md`) for the OpenFiliate block to reach Claude. True when the file already does.
 */
export function claudeMdImportsAgents(text) {
  return /(^|\s)@(\.\/)?AGENTS\.md\b/m.test(String(text || ""));
}

/** Appends the `@AGENTS.md` import to a CLAUDE.md (unchanged when it is already there). */
export function addAgentsImport(text) {
  const t = String(text || "");
  if (claudeMdImportsAgents(t)) return t;
  return `${t.replace(/\s*$/, "")}\n\n@AGENTS.md\n`;
}
