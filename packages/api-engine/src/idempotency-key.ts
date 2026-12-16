/**
 * The request's `Idempotency-Key`. The IETF draft (draft-ietf-httpapi-idempotency-key-header) makes the
 * value a Structured Field string, `Idempotency-Key: "8e03978e-…"`; most clients send it bare. Both
 * forms name the same key.
 */
export function readIdempotencyKey(request: Request): string | undefined {
  const raw = request.headers.get("Idempotency-Key");
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(trimmed);
  return quoted ? quoted[1]!.replace(/\\(.)/g, "$1") : trimmed;
}
