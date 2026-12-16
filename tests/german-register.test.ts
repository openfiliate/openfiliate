/**
 * German copy addresses the reader as "du" everywhere (console, partner portal, emails): one register,
 * never mixed. A capitalized Sie / Ihr… in the middle of a sentence is the formal register.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

export const FORMAL_GERMAN = /(?<=[a-zäöüß0-9,;:)] )(Sie|Ihr|Ihre|Ihnen|Ihren|Ihrem|Ihrer|Ihres)\b/;

it("German strings use du, never the formal Sie", () => {
  const hits: string[] = [];
  for (const file of ["packages/web-app/src/locales/de.json", "packages/core/src/locales/de.json"]) {
    const walk = (o: unknown, path: string) => {
      if (typeof o === "string") {
        if (FORMAL_GERMAN.test(o)) hits.push(`${file} ${path}: ${o}`);
      } else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
    };
    walk(JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")), "");
  }
  expect(hits).toEqual([]);
});
