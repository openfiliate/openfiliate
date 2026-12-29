/**
 * First load (fonts from our own domain, no white flash) and text forms ("1 partner", "3 partners").
 * The React side is tested in the Cloud repository, where React resolves from the root.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { centerActiveTab, interpolateTemplate } from "../packages/ui/src/index.js";

const root = path.resolve(__dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

describe("first page", () => {
  it("the app waits for the first page before it replaces the HTML, and reloads once after a deploy", () => {
    const main = read("packages/web-app/src/main.tsx");
    expect(main.indexOf("await loadFirstPage(router)")).toBeGreaterThan(0);
    expect(main.indexOf("await loadFirstPage(router)")).toBeLessThan(main.indexOf("createRoot(el).render"));
    // The page's direction changes together with its text, not before.
    expect(main.indexOf("await loadFirstPage(router)")).toBeLessThan(main.indexOf("syncDomLocale(getActiveLocale())"));
    expect(main).toContain("vite:preloadError");
    expect(read("packages/web-app/src/router.tsx")).not.toMatch(/\blazy\(/);
  });
});

describe("fonts", () => {
  it("come from our own domain: no page, style or security rule names Google", () => {
    for (const file of ["apps/self-host/index.html", "apps/self-host/src/index.ts", "packages/web-app/src/styles.css", "packages/web-app/src/lib/auth-client.ts", "packages/ui/src/fonts/fonts.css"]) {
      expect([file, /fonts\.(googleapis|gstatic)\.com/.test(read(file))]).toEqual([file, false]);
    }
    const css = read("packages/ui/src/fonts/fonts.css");
    const files = [...css.matchAll(/url\(["']?\.\/([^"')]+)/g)].map((m) => m[1]!);
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) expect(fs.existsSync(path.join(root, "packages/ui/src/fonts", file))).toBe(true);
  });
});

describe("singular and plural", () => {
  it("uses each language's own rule", () => {
    const text = "{{count}} {{count|partner|partners}}";
    expect(interpolateTemplate(text, { count: 1 }, "en")).toBe("1 partner");
    expect(interpolateTemplate(text, { count: 0 }, "en")).toBe("0 partners");
    expect(interpolateTemplate("{{count}} {{count|partenaire|partenaires}}", { count: 0 }, "fr")).toBe("0 partenaire");
    expect(interpolateTemplate(text, { count: "1,204" }, "en")).toBe("1,204 partners");
    expect(interpolateTemplate("Hi {{name}}{{missing}}", { name: "Ada" }, "en")).toBe("Hi Ada");
  });

  it("no English text falls back to \"partner(s)\"", () => {
    for (const file of ["packages/web-app/src/locales/en.json", "packages/core/src/locales/en.json"]) {
      expect(read(file).match(/[a-z]\((?:s|es)\)/g)).toBeNull();
    }
  });
});

describe("phone menu", () => {
  it("scrolls sideways to the open page's tab, and not at all when everything fits", () => {
    const strip = (scrollWidth: number) => {
      const moves: number[] = [];
      centerActiveTab({
        scrollWidth,
        clientWidth: 390,
        querySelector: () => ({ getBoundingClientRect: () => ({ left: 900, width: 100 }) }),
        getBoundingClientRect: () => ({ left: 0, width: 390 }),
        scrollBy: ({ left }) => void moves.push(left),
      });
      return moves;
    };
    expect(strip(1375)).toEqual([755]);
    expect(strip(390)).toEqual([]);
    centerActiveTab(null);
  });
});
