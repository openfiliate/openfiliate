import { useEffect, useState } from "react";

type T = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

/** The answer of `GET /v1/search`. */
interface SearchAnswer {
  partners: Array<{ id: string; name: string; handle: string; email: string; programId: string; programName: string }>;
  orders: Array<{ id: string; orderId: string; amountMinor: number; currency: string; partnerName: string | null; programId: string; programName: string }>;
}

/** A found partner or order, ready for the quick-search list. */
export interface SearchHit {
  id: string;
  kind: "partner" | "order";
  /** The partner's or the order's ID. */
  target: string;
  programId: string;
  label: string;
  hint: string;
}

/**
 * Partners and orders for the quick search (⌘K), from every program the signed-in person may see.
 * `searching` is true while an answer for the current text is on its way.
 */
export function useWorkspaceSearch({
  open,
  query,
  scope,
  apiFetch,
  formatMoney,
  showProgram,
  t,
}: {
  open: boolean;
  query: string;
  /** Changes with the workspace and the test / live mode, so an old answer is never shown for a new one. */
  scope: string;
  apiFetch: <R = unknown>(path: string) => Promise<R>;
  formatMoney: (minor: number, currency: string) => string;
  /** Name the program next to each hit: only useful with more than one. */
  showProgram: boolean;
  t: T;
}): { hits: SearchHit[]; searching: boolean } {
  const q = query.trim();
  const asks = open && q.replace(/^[@#]/, "").length >= 2;
  const key = `${scope}\n${q}`;
  const [answer, setAnswer] = useState<{ key: string; data: SearchAnswer } | null>(null);

  useEffect(() => {
    if (!asks) return;
    let current = true;
    const timer = setTimeout(() => {
      apiFetch<SearchAnswer>(`/v1/search?q=${encodeURIComponent(q)}`)
        .then((data) => current && setAnswer({ key, data }))
        // Pages and actions still work without it.
        .catch(() => current && setAnswer({ key, data: { partners: [], orders: [] } }));
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The parent may pass new functions on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks, key]);

  if (!asks) return { hits: [], searching: false };
  if (answer?.key !== key) return { hits: [], searching: true };
  const named = (text: string, program: string) => (showProgram ? `${text} · ${program}` : text);
  return {
    searching: false,
    hits: [
      ...answer.data.partners.map(
        (p): SearchHit => ({
          id: `partner_${p.id}`,
          kind: "partner",
          target: p.id,
          programId: p.programId,
          label: named(`${p.name} (@${p.handle}) · ${p.email}`, p.programName),
          hint: t("shell.cmdkHintPartner", undefined, "Partner"),
        }),
      ),
      ...answer.data.orders.map(
        (o): SearchHit => ({
          id: `order_${o.id}`,
          kind: "order",
          target: o.id,
          programId: o.programId,
          label: named([o.orderId, formatMoney(o.amountMinor, o.currency), o.partnerName].filter(Boolean).join(" · "), o.programName),
          hint: t("shell.cmdkHintOrder", undefined, "Order"),
        }),
      ),
    ],
  };
}
