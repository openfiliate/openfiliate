import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { preloadFontsPlugin } from "./preload-fonts-plugin";

export default defineConfig({
  plugins: [react(), preloadFontsPlugin(), cloudflare()],
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "@tanstack/react-router",
      "@tanstack/react-query",
      "@tanstack/react-table",
      "lucide-react",
    ],
  },
  environments: {
    client: {
      build: {
        rollupOptions: {
          output: {
            manualChunks(id) {
              if (id.includes("node_modules/react") || id.includes("node_modules/scheduler")) {
                return "vendor-react";
              }
              if (id.includes("node_modules/@tanstack/")) {
                return "vendor-tanstack";
              }
              if (id.includes("node_modules/lucide-react")) {
                return "vendor-icons";
              }
            },
          },
        },
      },
    },
  },
});
