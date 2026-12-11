import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "../../components/DataTable";
import { apiFetch } from "../../lib/auth-client";
import { getLocaleMeta, useI18n } from "../../lib/i18n";

interface RequestLogRow {
  id: string;
  credential_kind: "api_key" | "oauth" | "other";
  actor_id: string;
  method: string;
  path: string;
  status: number;
  duration_ms: number;
  created_at: number;
}

interface KeyRef {
  key_id: string;
  label?: string | null;
  key_prefix: string;
}

type StatusFilter = "all" | "4xx" | "5xx";

/**
 * Recent calls made with secret API keys and OAuth tokens (agents, integrations), so the merchant
 * can see what each credential did. Kept 30 days; no IP addresses or request bodies.
 */
export function ApiActivityPanel({ keys }: { keys: KeyRef[] }) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<StatusFilter>("all");
  const query = useQuery({
    queryKey: ["request-logs", filter],
    queryFn: () =>
      apiFetch<{ data: RequestLogRow[]; hasMore: boolean }>(
        `/v1/request-logs?limit=50${filter === "all" ? "" : `&status=${filter}`}`,
      ),
  });
  const keyNames = useMemo(() => new Map(keys.map((k) => [k.key_id, k.label || k.key_prefix])), [keys]);
  const timeFmt = useMemo(
    () => new Intl.DateTimeFormat(getLocaleMeta(locale).intlLocale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );

  const columns = useMemo<ColumnDef<RequestLogRow, unknown>[]>(
    () => [
      {
        accessorKey: "created_at",
        header: t("console.apiActivityColTime", undefined, "When"),
        cell: (i) => <span style={{ whiteSpace: "nowrap" }}>{timeFmt.format(new Date(Number(i.getValue())))}</span>,
      },
      {
        id: "credential",
        accessorFn: (r) => keyNames.get(r.actor_id) ?? r.actor_id,
        header: t("console.apiActivityColCredential", undefined, "Key or app"),
        cell: (i) => {
          const row = i.row.original;
          return (
            <span>
              {String(i.getValue())}
              {row.credential_kind === "oauth" && (
                <span className="of-badge" style={{ marginInlineStart: 6, fontSize: 10 }}>
                  {t("console.apiActivityOauth", undefined, "Connected app")}
                </span>
              )}
            </span>
          );
        },
      },
      {
        id: "request",
        accessorFn: (r) => `${r.method} ${r.path}`,
        header: t("console.apiActivityColRequest", undefined, "Request"),
        cell: (i) => <span className="of-mono" style={{ fontSize: 12 }}>{String(i.getValue())}</span>,
      },
      {
        accessorKey: "status",
        header: t("console.apiActivityColResult", undefined, "Result"),
        cell: (i) => {
          const code = Number(i.getValue());
          const cls = code >= 500 ? "of-badge-err" : code >= 400 ? "of-badge-warn" : "of-badge-ok";
          return <span className={`of-badge ${cls}`}>{code}</span>;
        },
      },
      {
        accessorKey: "duration_ms",
        header: t("console.apiActivityColDuration", undefined, "Time taken"),
        cell: (i) => <span>{t("console.apiActivityMs", { ms: Number(i.getValue()) }, "{{ms}} ms")}</span>,
      },
    ],
    [t, keyNames, timeFmt],
  );

  const filters: Array<[StatusFilter, string]> = [
    ["all", t("console.apiActivityAll", undefined, "All requests")],
    ["4xx", t("console.apiActivityClientErrors", undefined, "Rejected (4xx)")],
    ["5xx", t("console.apiActivityServerErrors", undefined, "Server errors (5xx)")],
  ];

  return (
    <section className="of-card" style={{ background: "var(--bg)", padding: 10 }} aria-labelledby="api-activity-title">
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <div>
          <h4 id="api-activity-title" style={{ margin: 0 }}>
            {t("console.apiActivityTitle", undefined, "Recent API activity")}
          </h4>
          <p className="of-muted" style={{ margin: "4px 0 0", fontSize: 12 }}>
            {t(
              "console.apiActivityDesc",
              undefined,
              "Calls made with secret keys and connected apps (like AI assistants) in the last 30 days. Request contents and IP addresses are not stored.",
            )}
          </p>
        </div>
        <div className="of-row" role="group" aria-label={t("console.apiActivityFilterAria", undefined, "Filter by result")} style={{ gap: 6 }}>
          {filters.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`of-btn of-btn-sm ${filter === value ? "of-btn-primary" : ""}`}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <DataTable
        data={query.data?.data ?? []}
        columns={columns}
        pageSize={10}
        loading={query.isLoading}
        error={query.isError ? query.error : undefined}
        onRetry={() => void query.refetch()}
        emptyMessage={
          filter === "all"
            ? t("console.apiActivityEmpty", undefined, "No API calls yet. Calls made with a secret key or a connected app show up here.")
            : t("console.apiActivityEmptyFiltered", undefined, "No requests with this result.")
        }
      />
      {query.data?.hasMore && (
        <p className="of-muted" style={{ fontSize: 12, margin: "6px 0 0" }}>
          {t("console.apiActivityLatest", undefined, "Showing the latest 50. Use GET /v1/request-logs with a cursor to see more.")}
        </p>
      )}
    </section>
  );
}
