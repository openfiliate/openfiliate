/**
 * Vitest setup used only by `pnpm openapi:responses`: wraps the self-hosted app's fetch so every 2xx
 * JSON response from /v1/* and /portal/api/* is appended to $OF_RECORD_DIR as JSON lines.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { vi } from "vitest";

vi.mock("../../apps/self-host/src/index.ts", async (importOriginal) => {
  const mod = (await importOriginal()) as { default: { fetch: (req: Request, ...rest: unknown[]) => Promise<Response> } };
  const dir = process.env.OF_RECORD_DIR;
  if (!dir) return mod;
  mkdirSync(dir, { recursive: true });
  const out = `${dir}/responses-${process.pid}.jsonl`;
  const orig = mod.default.fetch.bind(mod.default);
  return {
    ...mod,
    default: {
      ...mod.default,
      fetch: async (req: Request, ...rest: unknown[]) => {
        const path = new URL(req.url).pathname;
        const res = await orig(req, ...rest);
        try {
          if (res.status >= 200 && res.status < 300 && /^\/(v1|portal\/api)\//.test(path) && (res.headers.get("Content-Type") ?? "").includes("application/json")) {
            appendFileSync(out, `${JSON.stringify({ method: req.method, path, status: res.status, body: await res.clone().json() })}\n`);
          }
        } catch {
          // recording is best effort
        }
        return res;
      },
    },
  };
});
