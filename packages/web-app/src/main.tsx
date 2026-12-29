import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { loadFirstPage } from "@openfiliate/ui";
import { applyBootTheme, getBootConfig } from "./lib/boot";
import { ensureLocaleLoaded, getActiveLocale, I18nProvider, syncDomLocale } from "./lib/i18n";
import { bindOssRouterLocaleSync, queryClient, router } from "./router";
import { TranslatedTableDefaults } from "./lib/table-defaults";
import "./styles.css";

// After a deploy, a tab opened on the previous version asks for page chunks that no longer exist.
// Reload once to pick up the new version (guarded so a real outage can't cause a reload loop).
// https://vite.dev/guide/build#load-error-handling
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    try {
      const last = Number(sessionStorage.getItem("of_chunk_reload_at") || "0");
      if (Date.now() - last < 30_000) return;
      sessionStorage.setItem("of_chunk_reload_at", String(Date.now()));
    } catch {
      // storage unavailable: still reload once
    }
    event.preventDefault();
    window.location.reload();
  });
}

export async function mountOpenFiliateApp(containerId = "root") {
  const boot = getBootConfig();
  applyBootTheme(boot);
  // Load the visitor's language before the first paint (no flash of English).
  await ensureLocaleLoaded(getActiveLocale());
  bindOssRouterLocaleSync(router);
  const el = document.getElementById(containerId);
  if (!el) return;
  // Prerendered pages: keep the page on screen until the app can replace it in one step (no white flash).
  await loadFirstPage(router);
  // Only now: a saved language can differ from the page's, and turning an English page right-to-left
  // before its Arabic text is there makes everything jump.
  syncDomLocale(getActiveLocale());
  createRoot(el).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <TranslatedTableDefaults>
            <RouterProvider router={router} context={{ queryClient }} />
          </TranslatedTableDefaults>
        </I18nProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
