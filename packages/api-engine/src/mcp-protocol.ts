/**
 * MCP protocol eras on one endpoint ("dual-era" server).
 *
 * - Legacy (2024-11-05 … 2025-11-25): an `initialize` handshake picks the version; the transport may
 *   use `Mcp-Session-Id`. Handled by `handleMcpRequest` / `handlePartnerMcpRequest` as before.
 * - Modern (2026-07-28 and later): stateless. Every request carries its version and capabilities in
 *   `params._meta`, the HTTP request mirrors `method` / `params.name|uri` into `Mcp-Method` /
 *   `Mcp-Name`, servers answer `server/discover`, every result has `resultType`, and list/read
 *   results carry `ttlMs` + `cacheScope`.
 *
 * A request is served in the modern era when its `_meta` names a protocol version, when it is
 * `server/discover`, or when its `MCP-Protocol-Version` header names a modern version. Anything else
 * keeps the legacy behaviour unchanged.
 */
import type { McpJsonRpcRequest } from "./mcp.js";

/** Stateless revisions this server implements (newest first). */
export const MODERN_MCP_PROTOCOL_VERSIONS = ["2026-07-28"] as const;
/** Handshake-based revisions, still served after `initialize`. */
export const LEGACY_MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
/** Every revision this server answers, newest first (server cards, version errors). */
export const ALL_MCP_PROTOCOL_VERSIONS: readonly string[] = [...MODERN_MCP_PROTOCOL_VERSIONS, ...LEGACY_MCP_PROTOCOL_VERSIONS];

export const MCP_META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const MCP_META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
export const MCP_META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
export const MCP_META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/** Error codes defined by the 2026-07-28 revision (all answered with HTTP 400). */
export const MCP_HEADER_MISMATCH = -32020;
export const MCP_MISSING_REQUIRED_CLIENT_CAPABILITY = -32021;
export const MCP_UNSUPPORTED_PROTOCOL_VERSION = -32022;

/**
 * Methods a modern client may call here. `ping`, `logging/setLevel`, `resources/subscribe` and the
 * initialize handshake do not exist in the stateless revision; this server sends no change
 * notifications, so it has no `subscriptions/listen` stream either.
 */
export const MODERN_MCP_METHODS = new Set([
  "server/discover",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "prompts/list",
  "prompts/get",
  "completion/complete",
]);

/** Results that are cacheable in the modern revision (they carry `ttlMs` and `cacheScope`). */
const CACHEABLE_METHODS = new Set(["server/discover", "tools/list", "prompts/list", "resources/list", "resources/templates/list", "resources/read"]);

/**
 * Error codes this server used before the 2026-07-28 revision reserved `-32000…-32019` (legacy,
 * implementation-defined) and retired `-32002`. Modern responses use application codes outside the
 * JSON-RPC reserved range instead; legacy responses keep the old numbers.
 */
const MODERN_APP_ERROR_CODES: Record<number, number> = {
  [-32001]: -31001, // authentication required or refused
  [-32002]: -31002, // workspace is read-only (billing)
  [-32003]: -31003, // forbidden: permission, scope or program restriction
  [-32000]: -31000, // other server-side refusal
};

export function modernMcpErrorCode(code: number): number {
  return MODERN_APP_ERROR_CODES[code] ?? code;
}

function metaOf(req: McpJsonRpcRequest): Record<string, unknown> | null {
  const meta = req.params && typeof req.params === "object" ? (req.params as Record<string, unknown>)._meta : undefined;
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : null;
}

/** The protocol version a modern request declares in `_meta`, or null. */
export function declaredMcpVersion(req: McpJsonRpcRequest): string | null {
  const v = metaOf(req)?.[MCP_META_PROTOCOL_VERSION];
  return typeof v === "string" ? v : null;
}

/**
 * True when this request (and its HTTP protocol header) selects the stateless revision. A request
 * that declares a legacy version in `_meta` (a client that picked one from our supported list) is
 * served with legacy semantics, which need no handshake state on this server.
 */
export function isModernMcpRequest(req: McpJsonRpcRequest, headerVersion?: string | null): boolean {
  if (req.method === "initialize") return false; // `initialize` always selects legacy semantics
  if (req.method === "server/discover") return true;
  const declared = declaredMcpVersion(req);
  if (declared !== null) return !(LEGACY_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(declared);
  const h = (headerVersion ?? "").trim();
  return h !== "" && (MODERN_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(h);
}

/**
 * Decodes an `Mcp-Name` / `Mcp-Param-*` header value: plain visible ASCII as-is, or the Base64
 * sentinel form `=?base64?…?=` (UTF-8). Returns null for a value with invalid characters.
 */
export function decodeMcpHeaderValue(raw: string): string | null {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(raw);
  if (m) {
    try {
      const bin = atob(m[1] ?? "");
      const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }
  // RFC 9110 field values: visible ASCII, space and tab. (Leading/trailing whitespace is trimmed by
  // HTTP stacks, which is why clients must Base64-encode such values.)
  return /^[\x20-\x7e\t]*$/.test(raw) ? raw : null;
}

export interface McpProtocolRejection {
  status: 400 | 404;
  body: Record<string, unknown>;
}

function rejection(status: 400 | 404, id: unknown, code: number, message: string, data?: unknown): McpProtocolRejection {
  return { status, body: { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } } };
}

/**
 * Validates one modern request against the 2026-07-28 Streamable HTTP rules before it runs:
 * supported version, required `_meta` fields, and the mirrored `MCP-Protocol-Version`,
 * `Mcp-Method` and `Mcp-Name` headers (which must match the body). Returns the 400/404 answer to
 * send, or null when the request may proceed.
 */
export function checkModernMcpRequest(req: McpJsonRpcRequest, headers: Headers): McpProtocolRejection | null {
  const id = req.id ?? null;
  const headerVersion = headers.get("MCP-Protocol-Version")?.trim() ?? "";
  const meta = metaOf(req);
  const bodyVersion = declaredMcpVersion(req);
  const requested = bodyVersion ?? headerVersion;
  // `server/discover` answers whichever supported version the client asked with.
  const acceptable: readonly string[] = req.method === "server/discover" ? ALL_MCP_PROTOCOL_VERSIONS : MODERN_MCP_PROTOCOL_VERSIONS;
  if (requested && !acceptable.includes(requested)) {
    return rejection(400, id, MCP_UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
      supported: [...ALL_MCP_PROTOCOL_VERSIONS],
      requested,
    });
  }
  if (!bodyVersion || !meta) {
    return rejection(
      400,
      id,
      -32602,
      `Invalid params: params._meta["${MCP_META_PROTOCOL_VERSION}"] is required (protocol ${MODERN_MCP_PROTOCOL_VERSIONS[0]}). Send it with "${MCP_META_CLIENT_CAPABILITIES}" on every request, or start with initialize for an earlier protocol version.`,
    );
  }
  const caps = meta[MCP_META_CLIENT_CAPABILITIES];
  if (!caps || typeof caps !== "object" || Array.isArray(caps)) {
    return rejection(400, id, -32602, `Invalid params: params._meta["${MCP_META_CLIENT_CAPABILITIES}"] is required (an empty object means no optional capabilities).`);
  }
  if (!headerVersion) {
    return rejection(400, id, MCP_HEADER_MISMATCH, "Header mismatch: the MCP-Protocol-Version header is required");
  }
  if (headerVersion !== bodyVersion) {
    return rejection(400, id, MCP_HEADER_MISMATCH, `Header mismatch: MCP-Protocol-Version header value '${headerVersion.slice(0, 40)}' does not match body value '${bodyVersion}'`);
  }
  const methodHeader = headers.get("Mcp-Method");
  if (methodHeader === null) {
    return rejection(400, id, MCP_HEADER_MISMATCH, "Header mismatch: the Mcp-Method header is required");
  }
  if (methodHeader.trim() !== req.method) {
    return rejection(400, id, MCP_HEADER_MISMATCH, `Header mismatch: Mcp-Method header value '${methodHeader.slice(0, 60)}' does not match body value '${req.method.slice(0, 60)}'`);
  }
  if (req.method === "tools/call" || req.method === "prompts/get" || req.method === "resources/read") {
    const field = req.method === "resources/read" ? "uri" : "name";
    const bodyName = req.params && typeof (req.params as Record<string, unknown>)[field] === "string" ? String((req.params as Record<string, unknown>)[field]) : "";
    const nameHeader = headers.get("Mcp-Name");
    if (nameHeader === null) {
      return rejection(400, id, MCP_HEADER_MISMATCH, `Header mismatch: the Mcp-Name header is required for ${req.method}`);
    }
    const decoded = decodeMcpHeaderValue(nameHeader.trim());
    if (decoded === null) {
      return rejection(400, id, MCP_HEADER_MISMATCH, "Header mismatch: the Mcp-Name header contains invalid characters");
    }
    if (decoded !== bodyName) {
      return rejection(400, id, MCP_HEADER_MISMATCH, `Header mismatch: Mcp-Name header value '${decoded.slice(0, 80)}' does not match body value '${bodyName.slice(0, 80)}'`);
    }
  }
  if (!MODERN_MCP_METHODS.has(req.method) && !req.method.startsWith("notifications/")) {
    return rejection(404, id, -32601, `Method not found: ${req.method.slice(0, 80)}${req.method === "ping" || req.method === "logging/setLevel" ? ` (removed in protocol ${MODERN_MCP_PROTOCOL_VERSIONS[0]})` : ""}`);
  }
  return null;
}

export interface McpServerIdentity {
  name: string;
  title?: string;
  version: string;
  websiteUrl?: string;
  icons?: Array<{ src: string; mimeType?: string; sizes?: string[] }>;
}

export interface McpCachePolicy {
  ttlMs: number;
  cacheScope: "public" | "private";
}

/**
 * Turns a JSON-RPC response produced by the legacy handler into its modern form: `resultType`,
 * `serverInfo` in the result's `_meta`, `ttlMs`/`cacheScope` on cacheable results, and application
 * error codes outside the retired ranges.
 */
export function toModernMcpResponse(
  method: string,
  response: Record<string, unknown>,
  server: McpServerIdentity,
  cache: (method: string, params: Record<string, unknown> | undefined) => McpCachePolicy,
  params?: Record<string, unknown>,
): Record<string, unknown> {
  const err = response.error as { code?: unknown } | undefined;
  if (err && typeof err === "object") {
    const code = typeof err.code === "number" ? modernMcpErrorCode(err.code) : err.code;
    return { ...response, error: { ...err, code } };
  }
  const result = (response.result && typeof response.result === "object" ? response.result : {}) as Record<string, unknown>;
  const existingMeta = result._meta && typeof result._meta === "object" ? (result._meta as Record<string, unknown>) : {};
  const modern: Record<string, unknown> = {
    resultType: typeof result.resultType === "string" ? result.resultType : "complete",
    ...result,
    _meta: { ...existingMeta, [MCP_META_SERVER_INFO]: server },
  };
  if (CACHEABLE_METHODS.has(method)) {
    const policy = cache(method, params);
    modern.ttlMs = policy.ttlMs;
    modern.cacheScope = policy.cacheScope;
  }
  return { ...response, result: modern };
}

/** The `server/discover` result (identical for every caller, so publicly cacheable). */
export function buildMcpDiscoverResult(opts: {
  server: McpServerIdentity;
  capabilities: Record<string, unknown>;
  instructions?: string;
}): Record<string, unknown> {
  return {
    resultType: "complete",
    supportedVersions: [...ALL_MCP_PROTOCOL_VERSIONS],
    capabilities: opts.capabilities,
    ...(opts.instructions ? { instructions: opts.instructions } : {}),
    _meta: { [MCP_META_SERVER_INFO]: opts.server },
    ttlMs: 3_600_000,
    cacheScope: "public",
  };
}

/** HTTP status for a modern JSON-RPC error answer (only "method not found" changes it). */
export function modernMcpHttpStatus(response: Record<string, unknown>): 200 | 404 {
  const code = (response.error as { code?: unknown } | undefined)?.code;
  return code === -32601 ? 404 : 200;
}
