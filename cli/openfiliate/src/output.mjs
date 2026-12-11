/**
 * Output helpers: stable exit codes, errors with next-step hints, colour that respects NO_COLOR
 * and TTY detection, JSON output, and plain tables.
 *
 * Data goes to stdout; messages, progress and errors go to stderr.
 */

/** Exit codes are part of the CLI's contract (documented in README and `--help`). */
export const EXIT = Object.freeze({
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  API: 4,
  NETWORK: 5,
  CHECK_FAILED: 6,
  CANCELLED: 130,
});

export class CliError extends Error {
  /**
   * @param {string} message plain-English description of what went wrong
   * @param {{ exitCode?: number, hint?: string, code?: string, status?: number, details?: unknown, requestId?: string, docUrl?: string }} [opts]
   */
  constructor(message, opts = {}) {
    super(message);
    this.name = "CliError";
    this.exitCode = opts.exitCode ?? EXIT.ERROR;
    this.hint = opts.hint;
    this.code = opts.code ?? "error";
    this.status = opts.status;
    this.details = opts.details;
    this.requestId = opts.requestId;
    this.docUrl = opts.docUrl;
  }
}

export const usageError = (message, hint) => new CliError(message, { exitCode: EXIT.USAGE, code: "usage", hint });

/** Whether ANSI colour may be written to `stream`. */
export function colorEnabled(stream, env) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== "0") return true;
  if (env.TERM === "dumb") return false;
  return Boolean(stream && stream.isTTY);
}

export function makePainter(enabled) {
  const wrap = (open, close) => (s) => (enabled ? `\u001b[${open}m${s}\u001b[${close}m` : String(s));
  return {
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    blue: wrap(34, 39),
    cyan: wrap(36, 39),
  };
}

/** Masks a credential for display: keeps the type prefix and the last 4 characters. */
export function maskSecret(value) {
  const v = String(value ?? "");
  if (!v) return "";
  const m = /^(of_(?:sk|pk|oat|ort)_(?:(?:live|test)_)?)/.exec(v);
  const prefix = m ? m[1] : v.slice(0, 3);
  if (v.length <= prefix.length + 4) return `${prefix}…`;
  return `${prefix}…${v.slice(-4)}`;
}

/** Removes anything that looks like an OpenFiliate credential from text before it is shown. */
export function redact(text) {
  return String(text ?? "").replace(/\b(of_(?:sk|oat|ort)_[A-Za-z0-9_]+|whsec_[A-Za-z0-9+/=_-]{8,})/g, (m) => maskSecret(m));
}

function cell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v).replace(/[\r\n\t]+/g, " ");
}

/**
 * Renders rows as an aligned table (TTY) or tab-separated lines with a header (pipes).
 * @param {Array<Record<string, unknown>>} rows
 * @param {string[]} [columns]
 */
export function formatTable(rows, columns, { tty = true, paint } = {}) {
  if (!rows.length) return "";
  const cols = columns && columns.length ? columns : Object.keys(rows[0]).slice(0, 8);
  const matrix = rows.map((r) => cols.map((c) => cell(getPath(r, c))));
  if (!tty) {
    return [cols.join("\t"), ...matrix.map((r) => r.join("\t"))].join("\n") + "\n";
  }
  const maxW = 60;
  const widths = cols.map((c, i) => Math.min(maxW, Math.max(c.length, ...matrix.map((r) => r[i].length))));
  const clip = (s, w) => (s.length > w ? `${s.slice(0, w - 1)}…` : s.padEnd(w));
  const header = cols.map((c, i) => clip(c.toUpperCase(), widths[i])).join("  ");
  const lines = matrix.map((r) => r.map((v, i) => clip(v, widths[i])).join("  ").trimEnd());
  return [paint ? paint.bold(header.trimEnd()) : header.trimEnd(), ...lines].join("\n") + "\n";
}

export function getPath(obj, dotted) {
  let cur = obj;
  for (const part of String(dotted).split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

/** Output context bound to one invocation. */
export function makeOutput(io, opts) {
  const paintOut = makePainter(colorEnabled(io.stdout, io.env));
  const paintErr = makePainter(colorEnabled(io.stderr, io.env));
  const quiet = Boolean(opts.quiet);
  const json = Boolean(opts.json);
  return {
    json,
    tty: Boolean(io.stdout.isTTY),
    paint: paintOut,
    paintErr,
    /** Primary data to stdout. */
    data(text) {
      io.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
    },
    printJson(value) {
      io.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    },
    table(rows, columns) {
      if (!rows.length) {
        if (!quiet) io.stderr.write(`${paintErr.dim("No results.")}\n`);
        return;
      }
      io.stdout.write(formatTable(rows, columns, { tty: Boolean(io.stdout.isTTY), paint: paintOut }));
    },
    /** Human messages to stderr (suppressed by --quiet). */
    info(text) {
      if (!quiet) io.stderr.write(`${text}\n`);
    },
    success(text) {
      if (!quiet) io.stderr.write(`${paintErr.green("✓")} ${text}\n`);
    },
    warn(text) {
      io.stderr.write(`${paintErr.yellow("!")} ${text}\n`);
    },
  };
}

/** Prints an error to stderr (JSON when --json) and returns the exit code. */
export function reportError(io, err, { json = false } = {}) {
  const paint = makePainter(colorEnabled(io.stderr, io.env));
  const isCli = err instanceof CliError;
  const message = redact(err && err.message ? err.message : String(err));
  const exitCode = isCli ? err.exitCode : EXIT.ERROR;
  const hint = isCli && err.hint ? redact(err.hint) : undefined;
  if (json) {
    const body = { error: { code: isCli ? err.code : "internal_error", message, exitCode } };
    if (hint) body.error.hint = hint;
    if (isCli && err.status) body.error.status = err.status;
    if (isCli && err.requestId) body.error.request_id = err.requestId;
    if (isCli && err.docUrl) body.error.doc_url = err.docUrl;
    io.stderr.write(`${JSON.stringify(body)}\n`);
  } else {
    io.stderr.write(`${paint.red("Error:")} ${message}${isCli && err.status ? paint.dim(` (HTTP ${err.status}${err.code && err.code !== "error" ? ` ${err.code}` : ""})`) : ""}\n`);
    if (hint) io.stderr.write(`${paint.dim("Hint:")} ${hint}\n`);
    if (isCli && err.docUrl) io.stderr.write(`${paint.dim("Docs:")} ${err.docUrl}\n`);
    if (isCli && err.requestId) io.stderr.write(`${paint.dim("Request ID:")} ${err.requestId}\n`);
    if (!isCli && io.env.OPENFILIATE_DEBUG && err && err.stack) io.stderr.write(`${redact(err.stack)}\n`);
  }
  return exitCode;
}
