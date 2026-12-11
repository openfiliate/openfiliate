import React, { useMemo } from "react";
import { DataTableDefaultsProvider, setDefaultStatusLabelTranslator } from "@openfiliate/ui";
import { useI18n } from "./i18n";

/**
 * Gives every DataTable and status badge in the app translated labels, unless a call site passes
 * its own. Status codes map to `statusLabel.<code>`; unknown codes keep the English fallback.
 */
export function TranslatedTableDefaults({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  // Set during render (before children render) so the first paint is already translated.
  useMemo(() => {
    setDefaultStatusLabelTranslator((code: string, english: string) => t(`statusLabel.${code}`, undefined, english));
  }, [t]);
  const value = useMemo(
    () => ({
      searchPlaceholder: t("table.filterPlaceholder"),
      emptyMessage: t("table.empty"),
      loadingMessage: t("table.loading"),
      errorMessage: t("table.loadError"),
      retryLabel: t("table.retry"),
      labels: {
        clearFilterAria: t("table.clearFilter"),
        selectAllAria: t("table.selectAll"),
        selectRowAria: (key: string) => t("table.selectRow", { key }),
        rowsSummary: (shown: number, total: number) => t("table.rowsSummary", { shown, total }),
        pageSummary: (page: number, total: number) => t("table.pageSummary", { page, total }),
        prevLabel: t("table.prev"),
        nextLabel: t("table.next"),
        exportCsvLabel: t("table.exportCsv"),
        selectedSummary: (count: number) => t("table.selectedCount", { count }),
        clearSelectionLabel: t("table.clearSelection"),
        rowsPerPageLabel: t("table.rowsPerPage"),
      },
    }),
    [t],
  );
  return <DataTableDefaultsProvider value={value}>{children}</DataTableDefaultsProvider>;
}
