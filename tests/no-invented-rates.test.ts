import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// What partners and shoppers are shown must be what the program actually offers: a program without a
// default commission rule credits nothing, so no page or widget may advertise a fallback rate, and a
// buyer discount the merchant never set is never displayed.
describe("no invented commission rate or buyer discount on public surfaces", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

  it("public program and referral widget fall back to nothing, not 20%", () => {
    for (const rel of ["packages/api-engine/src/routes.ts", "packages/api-engine/src/extended-routes.ts"]) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/initial_rate_bps \?\? 2000\) \/ 100/);
      expect(src, rel).not.toMatch(/\?\? "Partner Offer"/);
    }
  });

  it("the portal OpenAPI schema documents a nullable rate", () => {
    expect(read("packages/core/src/openapi-portal-operations.ts")).not.toContain("20 when no rule is set");
  });
});
