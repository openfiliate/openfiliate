import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { setupFiles: ["./tests/setup/d1-limits.ts"] },
});
