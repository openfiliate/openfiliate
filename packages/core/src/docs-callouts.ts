import type { DocCallout } from "./docs-catalog.js";

/**
 * Shown once at the top of every page with SDK install commands. The registry packages are not
 * published yet, so every page also gives the script-tag or plain REST path.
 */
export const SDK_PUBLISHING_CALLOUT: DocCallout = {
  kind: "info",
  title: "Package publishing is in progress",
  body: "The npm, PyPI, Go, Maven, NuGet, RubyGems, crates.io, Swift and Flutter packages, `create-openfiliate` and the public GitHub repository aren't published yet, so their install commands don't work today. Use the script tag and the REST examples in the meantime: [Start here](guide:quickstart), [API reference](guide:api-reference).",
};
