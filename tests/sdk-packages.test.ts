import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as core from "../packages/core/src/crypto.js";
import { DOC_GUIDES_CATALOG } from "../packages/core/src/docs-catalog.js";
import { isSdkCallout, SDK_RELEASES } from "../packages/core/src/docs-callouts.js";
import { getLocalizedDocsCatalog } from "../packages/core/src/docs-locales/index.js";
import { sha256Hex } from "../sdks/sdk-mobile/src/sha256.js";
import * as signing from "../sdks/sdk-server/src/signing.js";

const sdk = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../sdks", file), "utf8");

describe("published SDK packages", () => {
  it("sdk-server signs and verifies exactly like the server", async () => {
    const body = '{"type":"conversion.created","name":"Zoë"}';
    const now = Math.floor(Date.now() / 1000);
    const good = await core.signWebhookHeader(body, "whsec_new", { timestampSec: now, previousSecret: "whsec_old" });
    const stale = await core.signWebhookHeader(body, "whsec_new", now - 301);
    const cases: Array<[string, string | null, string, boolean]> = [
      [body, good, "whsec_new", true],
      [body, good, "whsec_old", true],
      [body, good, "whsec_other", false],
      [`${body} `, good, "whsec_new", false],
      [body, stale, "whsec_new", false],
      [body, null, "whsec_new", false],
      [body, good, "", false],
      [body, "t=abc,v1=00", "whsec_new", false],
    ];
    for (const [raw, header, secret, ok] of cases) {
      expect(await signing.verifyWebhookHeader(raw, header, secret)).toBe(ok);
      expect(await core.verifyWebhookHeader(raw, header, secret)).toBe(ok);
    }
    const payload = { scope: "signed_client_conversion", exp: Date.now() + 60_000, note: "naïve ✓" };
    const token = await signing.signPayloadToken(payload, "secret");
    expect(token).toBe(await core.signPayloadToken(payload, "secret"));
    expect(await core.verifyPayloadToken(token, "secret")).toEqual(payload);
    for (const code of [" maya-20 ", "a b$c_d", "é1"]) {
      expect(signing.normalizeCouponCode(code)).toBe(core.normalizeCouponCode(code));
    }
  });

  it("sdk-mobile's own SHA-256 is right at every padding length", () => {
    const inputs = Array.from({ length: 200 }, (_, n) => "a".repeat(n));
    inputs.push("openfiliate:gplay:maya@example.com", "Zoë ✓ 👩‍🚀", "\ud800x");
    for (const input of inputs) {
      expect(sha256Hex(input)).toBe(createHash("sha256").update(input).digest("hex"));
    }
  });

  it("can be installed on their own: built files, public access, no workspace dependencies", () => {
    for (const name of ["sdk-web", "sdk-server", "sdk-mobile"]) {
      const pkg = JSON.parse(sdk(`${name}/package.json`));
      expect(pkg.dependencies).toBeUndefined();
      expect(pkg.publishConfig).toEqual({ access: "public" });
      expect(pkg.files).toEqual(["dist", "README.md", "LICENSE"]);
      expect(JSON.stringify(pkg.exports)).not.toContain("src/");
    }
  });

  it("the React and Next.js entry points run in the browser when used from a server component", () => {
    for (const file of ["react", "next"]) expect(sdk(`sdk-web/src/${file}.ts`).startsWith('"use client";')).toBe(true);
  });

  it("an SDK's docs page says it is not published exactly while it is not", () => {
    for (const [id, { published }] of Object.entries(SDK_RELEASES)) {
      const page = DOC_GUIDES_CATALOG.find((g) => g.id === id);
      expect(page, id).toBeDefined();
      expect((page!.callouts ?? []).some(isSdkCallout), id).toBe(!published);
    }
  });

  it("the note is translated, and the other notes keep their own translation", () => {
    for (const locale of ["de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"]) {
      const translated = getLocalizedDocsCatalog(locale);
      for (const guide of DOC_GUIDES_CATALOG) {
        const callouts = translated.find((g) => g.id === guide.id)?.callouts ?? [];
        guide.callouts?.forEach((c, i) => {
          expect(callouts[i]!.body, `${locale} ${guide.id}`).not.toBe(c.body);
          expect(callouts[i]!.body.includes("`sdks/`"), `${locale} ${guide.id}`).toBe(isSdkCallout(c));
        });
      }
    }
  });
});
