import type { Plugin } from "vite";

/** The two fonts every page shows first; the rest load when a page uses them. */
const FIRST_FONTS = [/\/?plus-jakarta-sans-latin-[\w-]{8}\.woff2$/, /\/?newsreader-latin-[\w-]{8}\.woff2$/];

/**
 * Asks for the main fonts together with the stylesheet instead of after it, so text doesn't change
 * its look a moment after it appears. Build only: file names carry a content hash.
 */
export function preloadFontsPlugin(): Plugin {
  return {
    name: "openfiliate-preload-fonts",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {});
        return FIRST_FONTS.flatMap((re) => files.filter((f) => re.test(f) && !f.includes("-latin-ext-"))).map((file) => ({
          tag: "link",
          attrs: { rel: "preload", as: "font", type: "font/woff2", href: `/${file}`, crossorigin: "" },
          injectTo: "head-prepend" as const,
        }));
      },
    },
  };
}
