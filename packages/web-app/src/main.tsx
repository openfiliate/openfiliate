import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { applyBootTheme, getBootConfig } from "./lib/boot";
import { ensureLocaleLoaded, getActiveLocale, I18nProvider, syncDomLocale } from "./lib/i18n";
import { bindOssRouterLocaleSync, queryClient, router } from "./router";
import { TranslatedTableDefaults } from "./lib/table-defaults";
import "./styles.css";

export async function mountOpenFiliateApp(containerId = "root") {
  const boot = getBootConfig();
  applyBootTheme(boot);
  syncDomLocale(getActiveLocale());
  // Load the visitor's language before the first paint (no flash of English).
  await ensureLocaleLoaded(getActiveLocale());
  bindOssRouterLocaleSync(router);
  const el = document.getElementById(containerId);
  if (!el) return;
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
