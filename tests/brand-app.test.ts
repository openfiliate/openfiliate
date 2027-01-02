import { describe, expect, it } from "vitest";
import { brandAppFile, brandHeadHtml, brandInitials, renderBrandIconSvg } from "../packages/core/src/index.js";

describe("the brand's icon", () => {
  const brand = { name: 'Say "Hi" <b>', primaryColorHex: "#FFEA00", logoUrl: null };

  it("takes the initials of any script and never lets a name into the markup", () => {
    expect(["Acme", "Acme Partners", "小米 商城", "🚀"].map(brandInitials)).toEqual(["AC", "AP", "小商", "🚀"]);
    expect(renderBrandIconSvg(brand)).toContain("<title>Say &quot;Hi&quot; &lt;b&gt;</title>");
    const html = brandHeadHtml('<meta name="theme-color" content="#5b6f00" /><link rel="manifest" href="/site.webmanifest" />', brand, "?program=prg_1");
    expect(html).toContain('content="Say &quot;Hi&quot; &lt;b&gt;"');
    expect(html).toContain('href="/site.webmanifest?program=prg_1"');
  });

  it("answers an iPhone with the logo or nothing, never with the platform's icon", () => {
    expect(brandAppFile("/apple-touch-icon.png", brand, "").status).toBe(404);
    expect(brandAppFile("/apple-touch-icon.png", { ...brand, logoUrl: "https://a.example/l.png" }, "").headers.get("Location")).toBe("https://a.example/l.png");
  });
});
