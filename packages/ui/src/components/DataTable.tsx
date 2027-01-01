import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";
import { neutralizeCsvFormula } from "@openfiliate/core";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Download, Search, X } from "lucide-react";

/**
 * OWASP spreadsheet formula-injection guard (the shared `neutralizeCsvFormula`: `=`, `+`, `-`, `@`,
 * `|`, tab, CR, LF, also after leading whitespace) + RFC 4180 CSV escaping (`4.4.4`).
 */
export function escapeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  const str = neutralizeCsvFormula(typeof raw === "object" ? JSON.stringify(raw) : String(raw));
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export interface CsvExportColumn<TData> {
  header: string;
  accessor: (row: TData) => unknown;
}

export function buildRecordsCsv<TData>(rows: TData[], columns: CsvExportColumn<TData>[]): string {
  const headerLine = columns.map((c) => escapeCsvCell(c.header)).join(",");
  const bodyLines = rows.map((row) => columns.map((c) => escapeCsvCell(c.accessor(row))).join(","));
  return `\uFEFF${[headerLine, ...bodyLines].join("\r\n")}\r\n`;
}

export function downloadRecordsCsv<TData>(
  filename: string,
  rows: TData[],
  columns: CsvExportColumn<TData>[],
): void {
  const g = globalThis as unknown as {
    document?: {
      createElement: (tag: string) => {
        href: string;
        download: string;
        style: { display: string };
        click: () => void;
        remove: () => void;
      };
      body?: { appendChild: (el: unknown) => void };
    };
    URL?: {
      createObjectURL: (blob: Blob) => string;
      revokeObjectURL: (url: string) => void;
    };
  };
  if (!g.document || !g.URL) return;
  const csv = buildRecordsCsv(rows, columns);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = g.URL.createObjectURL(blob);
  const link = g.document.createElement("a");
  link.href = url;
  link.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  link.style.display = "none";
  g.document.body?.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => g.URL?.revokeObjectURL(url), 1000);
}

export interface DataTableLabels {
  clearFilterAria?: string;
  /** Accessible name for the filter input (defaults to the search placeholder). */
  filterAria?: string;
  /** Accessible name for the "select all visible rows" checkbox. */
  selectAllAria?: string;
  /** Accessible name for a row checkbox. */
  selectRowAria?: (rowKey: string) => string;
  rowsSummary?: (filteredCount: number, totalCount: number) => string;
  pageSummary?: (pageNumber: number, pageCount: number) => string;
  prevLabel?: string;
  nextLabel?: string;
  exportCsvLabel?: string;
  selectedSummary?: (selectedCount: number) => string;
  clearSelectionLabel?: string;
  rowsPerPageLabel?: string;
}

/** App-wide translated defaults, so each table does not have to pass its own labels. */
export interface DataTableDefaults {
  labels?: DataTableLabels;
  searchPlaceholder?: string;
  emptyMessage?: string;
  loadingMessage?: string;
  errorMessage?: string;
  retryLabel?: string;
}

const DataTableDefaultsContext = createContext<DataTableDefaults>({});

export function DataTableDefaultsProvider({ value, children }: { value: DataTableDefaults; children: React.ReactNode }) {
  return <DataTableDefaultsContext.Provider value={value}>{children}</DataTableDefaultsContext.Provider>;
}

export interface DataTableProps<TData> {
  data: TData[];
  columns: ColumnDef<TData, unknown>[];
  searchPlaceholder?: string;
  emptyMessage?: string;
  pageSize?: number;
  pageSizeOptions?: readonly number[];
  showPageSizeSelector?: boolean;
  toolbarRight?: React.ReactNode;
  selectable?: boolean;
  getRowId?: (row: TData, index: number) => string;
  selectedIds?: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  bulkActions?:
    | React.ReactNode
    | ((selectedRows: TData[], clearSelection: () => void) => React.ReactNode);
  exportCsvFilename?: string;
  exportCsvColumns?: CsvExportColumn<TData>[];
  /** For a list loaded in parts: fetches every row of the current search and filter, so the file is complete. */
  exportCsvAllRows?: () => Promise<TData[]>;
  onRowClick?: (row: TData) => void;
  labels?: DataTableLabels;
  /** While true the body shows a loading row instead of "no records". */
  loading?: boolean;
  /** When set the body shows an error row (with Retry if `onRetry` is given) instead of "no records". */
  error?: unknown;
  onRetry?: () => void;
  loadingMessage?: string;
  errorMessage?: string;
  retryLabel?: string;
  /** Optional call to action rendered under the empty message (e.g. "Invite partner"). */
  emptyAction?: React.ReactNode;
  /**
   * Controlled search (e.g. bound to `?q=`). When `onSearchChange` is set the search box shows
   * `searchValue` and the caller filters `data` itself; the table applies no filter of its own.
   */
  searchValue?: string;
  onSearchChange?: (value: string) => void;
}

export function DataTable<TData>({
  data,
  columns,
  searchPlaceholder: searchPlaceholderProp,
  emptyMessage: emptyMessageProp,
  pageSize = 10,
  pageSizeOptions = [10, 25, 50, 100],
  showPageSizeSelector,
  toolbarRight,
  selectable = false,
  getRowId,
  selectedIds: controlledSelectedIds,
  onSelectedIdsChange,
  bulkActions,
  exportCsvFilename,
  exportCsvColumns,
  exportCsvAllRows,
  onRowClick,
  labels: labelsProp,
  loading = false,
  error,
  onRetry,
  loadingMessage: loadingMessageProp,
  errorMessage: errorMessageProp,
  retryLabel: retryLabelProp,
  emptyAction,
  searchValue,
  onSearchChange,
}: DataTableProps<TData>) {
  const defaults = useContext(DataTableDefaultsContext);
  const labels: DataTableLabels | undefined =
    defaults.labels || labelsProp ? { ...defaults.labels, ...labelsProp } : undefined;
  const searchPlaceholder = searchPlaceholderProp ?? defaults.searchPlaceholder ?? "Filter rows...";
  const emptyMessage = emptyMessageProp ?? defaults.emptyMessage ?? "No records found.";
  const loadingMessage = loadingMessageProp ?? defaults.loadingMessage ?? "Loading…";
  const errorMessage = errorMessageProp ?? defaults.errorMessage ?? "Couldn't load this list.";
  const retryLabel = retryLabelProp ?? defaults.retryLabel ?? "Try again";
  const [sorting, setSorting] = useState<SortingState>([]);
  const [internalGlobalFilter, setInternalGlobalFilter] = useState("");
  const externalSearch = onSearchChange !== undefined;
  const globalFilter = externalSearch ? "" : internalGlobalFilter;
  const searchText = externalSearch ? (searchValue ?? "") : internalGlobalFilter;
  const setGlobalFilter = (next: string) => {
    if (externalSearch) onSearchChange?.(next);
    else setInternalGlobalFilter(next);
  };
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize });
  const [internalSelectedIds, setInternalSelectedIds] = useState<string[]>([]);

  const selectedIds = controlledSelectedIds ?? internalSelectedIds;
  const setSelectedIds = (next: string[]) => {
    if (onSelectedIdsChange) onSelectedIdsChange(next);
    if (controlledSelectedIds === undefined) setInternalSelectedIds(next);
  };

  const resolveRowKey = (row: TData, index: number): string => {
    if (getRowId) return getRowId(row, index);
    const rec = row as Record<string, unknown> | null;
    if (rec && (typeof rec.id === "string" || typeof rec.id === "number")) {
      return String(rec.id);
    }
    return String(index);
  };

  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter, pagination },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    onGlobalFilterChange: (nextFilter) => {
      setGlobalFilter(String(nextFilter ?? ""));
      setPagination((prev) => ({ ...prev, pageIndex: 0 }));
    },
    autoResetPageIndex: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const pageCount = table.getPageCount();
  useEffect(() => {
    if (pageCount > 0 && pagination.pageIndex >= pageCount) {
      setPagination((prev) => ({ ...prev, pageIndex: Math.max(0, pageCount - 1) }));
    }
  }, [pageCount, pagination.pageIndex]);

  const filteredRows = table.getFilteredRowModel().rows;
  const visibleRows = table.getRowModel().rows;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedDataRows = useMemo(() => {
    if (!selectable || selectedSet.size === 0) return [];
    return data.filter((item, idx) => selectedSet.has(resolveRowKey(item, idx)));
  }, [data, selectable, selectedSet]);

  const visibleRowKeys = visibleRows.map((r) => resolveRowKey(r.original, r.index));
  const allVisibleSelected =
    selectable && visibleRowKeys.length > 0 && visibleRowKeys.every((k) => selectedSet.has(k));

  const toggleAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleRowKeys);
      setSelectedIds(selectedIds.filter((id) => !visibleSet.has(id)));
    } else {
      const merged = new Set(selectedIds);
      for (const k of visibleRowKeys) merged.add(k);
      setSelectedIds(Array.from(merged));
    }
  };

  const toggleOneRow = (key: string) => {
    if (selectedSet.has(key)) {
      setSelectedIds(selectedIds.filter((id) => id !== key));
    } else {
      setSelectedIds([...selectedIds, key]);
    }
  };

  const clearSelection = () => setSelectedIds([]);

  const resolvedCsvColumns: CsvExportColumn<TData>[] = useMemo(() => {
    if (exportCsvColumns && exportCsvColumns.length > 0) return exportCsvColumns;
    const auto: CsvExportColumn<TData>[] = [];
    for (const col of columns) {
      const c = col as {
        id?: string;
        accessorKey?: string;
        accessorFn?: (row: TData, idx: number) => unknown;
        header?: unknown;
      };
      const key = c.accessorKey;
      const fn = c.accessorFn;
      if (!key && !fn) continue;
      const headerStr =
        typeof c.header === "string" ? c.header : key ?? c.id ?? "column";
      auto.push({
        header: headerStr,
        accessor: (row) =>
          fn ? fn(row, 0) : key ? (row as Record<string, unknown>)[key] : "",
      });
    }
    return auto;
  }, [exportCsvColumns, columns]);

  const canExportCsv = Boolean(exportCsvFilename) && resolvedCsvColumns.length > 0;
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const exportCsv = async () => {
    setExportFailed(false);
    if (selectedDataRows.length > 0 || !exportCsvAllRows) {
      downloadRecordsCsv(exportCsvFilename!, selectedDataRows.length > 0 ? selectedDataRows : filteredRows.map((r) => r.original), resolvedCsvColumns);
      return;
    }
    setExporting(true);
    try {
      downloadRecordsCsv(exportCsvFilename!, await exportCsvAllRows(), resolvedCsvColumns);
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(false);
    }
  };
  const displayPageSizeSelector = showPageSizeSelector ?? data.length > 10;

  return (
    <div className="of-stack" style={{ gap: 10 }}>
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <div style={{ position: "relative", maxWidth: 290, flex: 1, minWidth: 200 }}>
          <Search
            size={14}
            style={{
              position: "absolute",
              insetInlineStart: 10,
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--muted)",
            }}
          />
          <input
            className="of-input"
            style={{ paddingInlineStart: 32, paddingInlineEnd: searchText ? 28 : 12 }}
            placeholder={searchPlaceholder}
            aria-label={labels?.filterAria ?? searchPlaceholder}
            value={searchText}
            onChange={(e) => {
              setGlobalFilter((e.target as unknown as { value: string }).value);
              setPagination((prev) => ({ ...prev, pageIndex: 0 }));
            }}
          />
          {searchText && (
            <button
              type="button"
              aria-label={labels?.clearFilterAria ?? "Clear filter"}
              onClick={() => {
                setGlobalFilter("");
                setPagination((prev) => ({ ...prev, pageIndex: 0 }));
              }}
              style={{
                position: "absolute",
                insetInlineEnd: 8,
                top: "50%",
                transform: "translateY(-50%)",
                background: "none",
                border: "none",
                cursor: "pointer",
                color: "var(--muted)",
                padding: 2,
                display: "inline-flex",
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          {toolbarRight}
          {canExportCsv && (
            <button
              type="button"
              className="of-btn of-btn-sm"
              data-testid="datatable-export-csv"
              disabled={filteredRows.length === 0 || exporting}
              aria-busy={exporting || undefined}
              onClick={() => void exportCsv()}
            >
              <Download size={13} /> {labels?.exportCsvLabel ?? "Export CSV"}
            </button>
          )}
          {exportFailed && (
            <span role="alert" style={{ color: "var(--err)", fontSize: 12.5 }}>
              {errorMessage}
            </span>
          )}
          <span className="of-muted" style={{ fontSize: 12.5 }}>
            {labels?.rowsSummary
              ? labels.rowsSummary(filteredRows.length, data.length)
              : `${filteredRows.length} of ${data.length} row(s)`}
          </span>
        </div>
      </div>

      {selectable && selectedDataRows.length > 0 && (
        <div
          className="of-row"
          data-testid="datatable-bulk-bar"
          style={{
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 10,
            padding: "8px 14px",
            borderRadius: 14,
            background: "var(--brand-tint, #eef3d2)",
            border: "1px solid var(--border-strong, rgba(91,111,0,0.28))",
          }}
        >
          <strong style={{ fontSize: 13 }}>
            {labels?.selectedSummary
              ? labels.selectedSummary(selectedDataRows.length)
              : `${selectedDataRows.length} selected`}
          </strong>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            {typeof bulkActions === "function"
              ? bulkActions(selectedDataRows, clearSelection)
              : bulkActions}
            <button type="button" className="of-btn of-btn-sm" onClick={clearSelection}>
              {labels?.clearSelectionLabel ?? "Clear"}
            </button>
          </div>
        </div>
      )}

      <div className="of-table-wrap">
        <table className="of-table of-table-cards">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {selectable && (
                  <th style={{ width: 38, textAlign: "center" }}>
                    <input
                      type="checkbox"
                      aria-label={labels?.selectAllAria ?? "Select all visible rows"}
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                    />
                  </th>
                )}
                {hg.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  const sortDir = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      className={canSort ? "sortable" : ""}
                      style={{ textAlign: "start" }}
                      aria-sort={
                        canSort
                          ? sortDir === "asc"
                            ? "ascending"
                            : sortDir === "desc"
                              ? "descending"
                              : "none"
                          : undefined
                      }
                      onClick={canSort ? header.column.getToggleSortingHandler() : undefined}
                      tabIndex={canSort ? 0 : undefined}
                      onKeyDown={
                        canSort
                          ? (e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                header.column.toggleSorting();
                              }
                            }
                          : undefined
                      }
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                        {canSort &&
                          (sortDir === "asc" ? (
                            <ArrowUp size={11} style={{ color: "var(--brand)" }} />
                          ) : sortDir === "desc" ? (
                            <ArrowDown size={11} style={{ color: "var(--brand)" }} />
                          ) : (
                            <ArrowUpDown size={11} style={{ opacity: 0.55 }} />
                          ))}
                      </span>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {error && visibleRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length + (selectable ? 1 : 0)} style={{ textAlign: "center", padding: 28 }} role="alert">
                  <div style={{ color: "var(--err, #b42318)", marginBottom: onRetry ? 8 : 0 }}>
                    {errorMessage}
                    {error instanceof Error && error.message ? ` ${error.message}` : ""}
                  </div>
                  {onRetry ? (
                    <button type="button" className="of-btn of-btn-sm" onClick={onRetry}>
                      {retryLabel}
                    </button>
                  ) : null}
                </td>
              </tr>
            ) : loading && visibleRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + (selectable ? 1 : 0)}
                  style={{ textAlign: "center", padding: 28, color: "var(--muted)" }}
                  aria-busy="true"
                >
                  {loadingMessage}
                </td>
              </tr>
            ) : visibleRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + (selectable ? 1 : 0)}
                  style={{ textAlign: "center", padding: 28, color: "var(--muted)" }}
                >
                  <div className="of-table-message">
                    <div>{emptyMessage}</div>
                    {emptyAction ? <div style={{ marginTop: 10 }}>{emptyAction}</div> : null}
                  </div>
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => {
                const rowKey = resolveRowKey(row.original, row.index);
                const isSelected = selectable && selectedSet.has(rowKey);
                return (
                  <tr
                    key={row.id}
                    onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onKeyDown={
                      onRowClick
                        ? (e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onRowClick(row.original);
                            }
                          }
                        : undefined
                    }
                    style={{
                      ...(onRowClick ? { cursor: "pointer" } : {}),
                      ...(isSelected ? { background: "rgba(91, 111, 0, 0.06)" } : {}),
                    }}
                  >
                    {selectable && (
                      <td
                        className="of-table-pick"
                        style={{ width: 38, textAlign: "center" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          aria-label={labels?.selectRowAria ? labels.selectRowAria(rowKey) : `Select row ${rowKey}`}
                          checked={isSelected}
                          onChange={() => toggleOneRow(rowKey)}
                        />
                      </td>
                    )}
                    {row.getVisibleCells().map((cell) => {
                      // Names and other phrases keep a readable width: the table scrolls sideways instead of
                      // breaking them into one word per line.
                      const value = cell.getValue();
                      const header = cell.column.columnDef.header;
                      const phrase = typeof value === "string" && value.length > 12 && value.trim().includes(" ");
                      return (
                        <td key={cell.id} data-label={typeof header === "string" ? header : undefined} style={phrase ? { minWidth: 140 } : undefined}>
                          <div className="of-table-cell">{flexRender(cell.column.columnDef.cell, cell.getContext())}</div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {(table.getPageCount() > 1 || displayPageSizeSelector) && (
        <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <div className="of-row" style={{ gap: 6 }}>
            {displayPageSizeSelector && (
              <>
                <span className="of-muted" style={{ fontSize: 12 }}>
                  {labels?.rowsPerPageLabel ?? "Rows:"}
                </span>
                <select
                  className="of-input"
                  aria-label={labels?.rowsPerPageLabel ?? "Rows per page"}
                  style={{ width: "auto", padding: "4px 24px 4px 10px", fontSize: 12.5, height: 30 }}
                  value={pagination.pageSize}
                  onChange={(e) => {
                    const nextSize = Number((e.target as unknown as { value: string }).value) || 10;
                    setPagination({ pageIndex: 0, pageSize: nextSize });
                  }}
                >
                  {pageSizeOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
          {table.getPageCount() > 1 && (
            <div className="of-row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <span className="of-muted" style={{ fontSize: 12.5 }}>
                {labels?.pageSummary
                  ? labels.pageSummary(table.getState().pagination.pageIndex + 1, table.getPageCount())
                  : `Page ${table.getState().pagination.pageIndex + 1} / ${table.getPageCount()}`}
              </span>
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() => table.previousPage()}
                disabled={!table.getCanPreviousPage()}
              >
                <ChevronLeft size={14} className="of-rtl-flip" /> {labels?.prevLabel ?? "Prev"}
              </button>
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() => table.nextPage()}
                disabled={!table.getCanNextPage()}
              >
                {labels?.nextLabel ?? "Next"} <ChevronRight size={14} className="of-rtl-flip" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
