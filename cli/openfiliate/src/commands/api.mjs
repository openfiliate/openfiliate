/** `openfiliate api [METHOD] <path>` — authenticated raw request, like `gh api`. */
import crypto from "node:crypto";
import { resolveContext } from "../config.mjs";
import { readJsonArg } from "../common.mjs";
import { request } from "../http.mjs";
import { listFlag, parseFields } from "../args.mjs";
import { EXIT, usageError } from "../output.mjs";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);

export async function api(c) {
  const a = c.args._.slice(1);
  let method = c.flags.method ? String(c.flags.method).toUpperCase() : null;
  let path;
  if (a.length >= 2 && METHODS.has(a[0].toUpperCase())) {
    method = a[0].toUpperCase();
    path = a[1];
  } else {
    path = a[0];
  }
  if (!path) throw usageError("Missing <path>", "Example: openfiliate api GET /v1/programs");
  if (method && !METHODS.has(method)) throw usageError(`Unknown HTTP method "${method}"`);
  const fields = parseFields(listFlag(c.flags, "field"));
  let body = await readJsonArg(c, c.flags.data);
  if (Object.keys(fields).length) body = { ...(body && typeof body === "object" ? body : {}), ...fields };
  if (!method) method = body !== undefined ? "POST" : "GET";
  const headers = {};
  for (const h of listFlag(c.flags, "header")) {
    const i = h.indexOf(":");
    if (i <= 0) throw usageError(`Header "${h}" must look like "Name: value"`);
    const name = h.slice(0, i).trim();
    if (/^(authorization|cookie)$/i.test(name)) throw usageError(`Set credentials with \`openfiliate login\`, not -H ${name}`);
    headers[name] = h.slice(i + 1).trim();
  }
  const query = {};
  for (const pair of listFlag(c.flags, "query")) {
    const i = pair.indexOf("=");
    if (i <= 0) throw usageError(`--query "${pair}" must look like key=value`);
    query[pair.slice(0, i)] = pair.slice(i + 1);
  }
  const ctx = resolveContext(c.io, c.flags);
  if (ctx.mode === "live" && method !== "GET" && method !== "HEAD") c.out.warn(`LIVE mode: ${method} ${path} changes real data.`);
  const idempotencyKey = method === "POST" && !Object.keys(headers).some((h) => /^idempotency-key$/i.test(h)) && c.flags.idempotent ? `cli_${crypto.randomUUID()}` : undefined;
  const res = await request(c.io, ctx, method, path, { body, headers, query, idempotencyKey, allowError: true });
  if (c.flags.include) {
    c.io.stderr.write(`HTTP ${res.status}\n`);
    res.headers.forEach((v, k) => {
      if (!/^set-cookie$/i.test(k)) c.io.stderr.write(`${k}: ${v}\n`);
    });
    c.io.stderr.write("\n");
  }
  if (res.body !== null && res.body !== undefined && res.body !== "") {
    if (typeof res.body === "string") c.out.data(res.body);
    else c.io.stdout.write(`${JSON.stringify(res.body, null, c.out.tty || c.out.json ? 2 : 0)}\n`);
  }
  if (res.status >= 400) {
    const e = (res.body && res.body.error && typeof res.body.error === "object" && res.body.error) || {};
    const requestId = e.request_id || res.headers.get("x-request-id");
    c.io.stderr.write(`${c.out.paintErr.red(`HTTP ${res.status}`)}${e.code ? ` ${e.code}` : ""}${requestId ? c.out.paintErr.dim(` (request ${requestId})`) : ""}\n`);
    return res.status === 401 ? EXIT.AUTH : res.status >= 500 ? EXIT.NETWORK : EXIT.API;
  }
  return EXIT.OK;
}
