import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useI18n } from "../../lib/i18n";
import { apiFetch } from "../../lib/auth-client";

/** One page of a newest-first list: `nextCursor` fetches the next (older) page. */
export interface ListPage<T> {
  data: T[];
  hasMore?: boolean;
  nextCursor?: string | null;
}

function withCursor(path: string, cursor: string | null): string {
  return cursor ? `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}` : path;
}

/**
 * A server-paged list: the first page loads, `fetchNextPage` appends older rows. Uses its own cache
 * key (`…, "paged"`) so it never collides with plain queries on the same list elsewhere.
 */
export function usePagedList<T>(queryKey: readonly unknown[], enabled: boolean, path: string) {
  const query = useInfiniteQuery({
    queryKey: [...queryKey, "paged"],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => apiFetch<ListPage<T>>(withCursor(path, pageParam)),
    // While a new search or filter loads, the rows of the previous one stay instead of flashing empty.
    placeholderData: keepPreviousData,
    getNextPageParam: (last: ListPage<T>) => (last.hasMore && last.nextCursor ? last.nextCursor : undefined),
  });
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.data ?? []) ?? [], [query.data]);
  return { query, rows };
}

/** Pages every row of a list (for exports), up to a safety cap. */
export async function fetchAllPages<T>(path: string, maxPages = 200): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i++) {
    const page: ListPage<T> = await apiFetch<ListPage<T>>(withCursor(path, cursor));
    out.push(...(page.data ?? []));
    if (!page.hasMore || !page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

/** "Showing the latest N — Load more" under a list the server returns in pages. */
export function LoadMoreRow({
  shown,
  hasMore,
  loading,
  onLoadMore,
  testId,
}: {
  shown: number;
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
  testId?: string;
}) {
  const { t } = useI18n();
  if (!hasMore) return null;
  return (
    <div className="of-row" style={{ gap: 8, flexWrap: "wrap", fontSize: 12.5 }} data-testid={testId}>
      <span className="of-muted">{t("payoutsUi.showingLatest", { count: shown }, "Showing the latest {{count}}.")}</span>
      <button type="button" className="of-btn of-btn-sm" disabled={loading} onClick={onLoadMore}>
        {loading ? t("console.tableLoading", undefined, "Loading…") : t("payoutsUi.loadMore", undefined, "Load more")}
      </button>
    </div>
  );
}

/** The text to ask the server for: what was typed, once the person pauses. */
export function useDebounced(value: string, ms = 300): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** `path` with the given parameters; empty ones are left out. */
export function withQuery(path: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
