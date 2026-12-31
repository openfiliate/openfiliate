/** The caller's request body isn't valid JSON: a 400, unlike a parse error in data of our own. */
export class InvalidJsonBodyError extends SyntaxError {
  readonly code = "invalid_json";
}

const asObject = (value: unknown): object => (value !== null && typeof value === "object" ? value : {});

const invalid = (err: unknown): never => {
  throw err instanceof SyntaxError ? new InvalidJsonBodyError(err.message) : err;
};

/**
 * Makes `req.json()` answer `{}` for a JSON body that isn't an object or a list (`null`, `"text"`, `12`).
 * Such a body is valid JSON, so handlers that read fields from it would throw and answer 500; as an
 * empty object it gets each route's own "this field is required" answer. Invalid JSON still rejects.
 */
export function readJsonBodyAsObject(req: { json: () => Promise<unknown> }): void {
  const read = req.json.bind(req);
  req.json = async () => asObject(await read().catch(invalid));
}

/** The same for routes that read the raw text first (to check a signature). Throws on invalid JSON. */
export function parseJsonBodyAsObject<T extends object = Record<string, unknown>>(text: string): T {
  try {
    return asObject(JSON.parse(text || "{}")) as T;
  } catch (err) {
    return invalid(err);
  }
}
