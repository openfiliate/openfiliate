import { createId } from "@openfiliate/core";

/**
 * Trademark-bidding monitoring: once a day, search each monitored program's brand keywords and look at
 * the paid ads. An ad whose link carries one of the program's partner referrals means that partner is
 * bidding on the brand's name, which most programs forbid. Findings are stored once per ad per day and
 * the brand is emailed about new ones.
 *
 * Providers:
 * - DataForSEO SERP API, standard (queued) method — preferred: `DATAFORSEO_LOGIN` + `DATAFORSEO_PASSWORD`.
 *   Tasks are posted once a day and collected on later runs (results are kept 30 days; only posting is charged).
 * - SerpAPI (live) — fallback: `SERPAPI_API_KEY`.
 * Without either, nothing runs.
 */

export interface SearchAd {
  title: string;
  link: string;
  trackingLink?: string;
  displayedLink?: string;
  /** Sitelinks under the ad (they can carry a referral too). */
  extraLinks?: string[];
}

/** A live search: keyword in, ads out. */
export type AdSearch = (keyword: string) => Promise<SearchAd[]>;

/** A queued search: post now, collect later. */
export interface QueuedAdSearch {
  /** Posts one task per keyword; returns the provider task id for each (same order), or null where posting failed. */
  post(tasks: Array<{ keyword: string; tag: string }>): Promise<Array<string | null>>;
  /** Collects one task: done with ads, still pending, or failed (gone/errored). */
  collect(taskId: string): Promise<{ state: "done"; ads: SearchAd[] } | { state: "pending" } | { state: "failed"; reason: string }>;
}

const clip = (v: unknown, max: number): string => String(v ?? "").slice(0, max);

/** SerpAPI Google search: the `ads` block of the results page. */
export function serpApiAdSearch(apiKey: string, opts: { country?: string; fetchImpl?: typeof fetch } = {}): AdSearch {
  const doFetch = opts.fetchImpl ?? fetch;
  return async (keyword) => {
    const url = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(keyword)}&gl=${encodeURIComponent(opts.country ?? "us")}&hl=en&num=10&api_key=${encodeURIComponent(apiKey)}`;
    const res = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`search failed (HTTP ${res.status})`);
    const json = (await res.json()) as { ads?: Array<{ title?: string; link?: string; tracking_link?: string; displayed_link?: string }> };
    return (json.ads ?? [])
      .filter((a) => typeof a.link === "string" && a.link)
      .map((a) => ({ title: clip(a.title, 300), link: clip(a.link, 2000), trackingLink: a.tracking_link?.slice(0, 2000), displayedLink: a.displayed_link?.slice(0, 300) }));
  };
}

/** DataForSEO ids are UUID-like; anything else is never put into a request path. */
const DFS_TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Paid items of a DataForSEO advanced SERP result. */
export function dataForSeoAdsFromResult(result: unknown): SearchAd[] {
  const items = (Array.isArray(result) ? result : []).flatMap((r) => {
    const its = (r as { items?: unknown })?.items;
    return Array.isArray(its) ? its : [];
  }) as Array<Record<string, unknown>>;
  return items
    .filter((it) => it && it.type === "paid" && typeof it.url === "string" && it.url)
    .map((it) => {
      const extra = (it.extra && typeof it.extra === "object" ? it.extra : {}) as { links?: unknown };
      const links = (Array.isArray(extra.links) ? extra.links : [])
        .map((l) => (l && typeof l === "object" ? (l as { url?: unknown }).url : null))
        .filter((u): u is string => typeof u === "string" && u.length > 0)
        .slice(0, 10)
        .map((u) => u.slice(0, 2000));
      return {
        title: clip(it.title, 300),
        link: clip(it.url, 2000),
        displayedLink: typeof it.breadcrumb === "string" ? it.breadcrumb.slice(0, 300) : typeof it.domain === "string" ? it.domain.slice(0, 300) : undefined,
        extraLinks: links,
      };
    });
}

/**
 * DataForSEO Google SERP, standard method: `task_post` (up to 100 tasks per call) and
 * `task_get/advanced/{id}`. Status 20100 = task created, 20000 = done, 406xx = still queued or running.
 */
export function dataForSeoQueuedSearch(
  login: string,
  password: string,
  opts: { locationCode?: number; languageCode?: string; fetchImpl?: typeof fetch } = {},
): QueuedAdSearch {
  const doFetch = opts.fetchImpl ?? fetch;
  const auth = `Basic ${btoa(`${login}:${password}`)}`;
  const base = "https://api.dataforseo.com/v3/serp/google/organic";
  return {
    async post(tasks) {
      const out: Array<string | null> = [];
      for (let i = 0; i < tasks.length; i += 100) {
        const chunk = tasks.slice(i, i + 100);
        const body = chunk.map((t) => ({
          // DataForSEO asks for % and + in keywords to be encoded.
          keyword: t.keyword.replace(/%/g, "%25").replace(/\+/g, "%2B"),
          location_code: opts.locationCode ?? 2840,
          language_code: opts.languageCode ?? "en",
          device: "desktop",
          depth: 10,
          tag: t.tag.slice(0, 255),
        }));
        try {
          const res = await doFetch(`${base}/task_post`, {
            method: "POST",
            headers: { Authorization: auth, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            redirect: "manual",
            signal: AbortSignal.timeout(20_000),
          });
          const json = (res.ok ? await res.json() : null) as { tasks?: Array<{ id?: string; status_code?: number }> } | null;
          for (let j = 0; j < chunk.length; j++) {
            const task = json?.tasks?.[j];
            out.push(task && task.status_code === 20100 && typeof task.id === "string" && DFS_TASK_ID.test(task.id) ? task.id : null);
          }
        } catch {
          for (let j = 0; j < chunk.length; j++) out.push(null);
        }
      }
      return out;
    },
    async collect(taskId) {
      if (!DFS_TASK_ID.test(taskId)) return { state: "failed", reason: "bad task id" };
      let res: Response;
      try {
        res = await doFetch(`${base}/task_get/advanced/${taskId}`, {
          headers: { Authorization: auth },
          redirect: "manual",
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        return { state: "pending" };
      }
      if (res.status >= 500 || res.status === 429) return { state: "pending" };
      if (!res.ok) return { state: "failed", reason: `HTTP ${res.status}` };
      const json = (await res.json().catch(() => null)) as { tasks?: Array<{ status_code?: number; status_message?: string; result?: unknown }> } | null;
      const task = json?.tasks?.[0];
      if (!task) return { state: "pending" };
      if (task.status_code === 20000) return { state: "done", ads: dataForSeoAdsFromResult(task.result) };
      if (typeof task.status_code === "number" && task.status_code >= 40600 && task.status_code < 40700) return { state: "pending" };
      return { state: "failed", reason: clip(`${task.status_code ?? ""} ${task.status_message ?? ""}`.trim(), 200) };
    },
  };
}

/** Query parameters that carry a partner handle (the ones of.js reads). */
const HANDLE_PARAMS = new Set(["via", "ref", "aff", "fpr", "dub_id", "am_id", "tap_s"]);
/** Query parameters that carry a promo code. */
const CODE_PARAMS = new Set(["promo", "coupon", "discount", "code"]);

/** Where a partner can be identified in a link: referral handles, `/r/<slug>` links and promo codes. */
export interface PartnerIndex {
  handles: Map<string, string>;
  slugs: Map<string, string>;
  codes: Map<string, string>;
}

/**
 * The partner a link points to. Only real referral positions count (a referral parameter, a
 * `/r/<slug>` short link, a promo parameter or `/c/<code>`), so an unrelated value such as
 * `utm_medium=ads` never matches a partner whose handle happens to be "ads". A tracking link that
 * wraps the destination in a parameter is followed one level deep.
 */
function partnerInUrl(raw: string | undefined, idx: PartnerIndex, depth = 0): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const params: Array<[string, string]> = [];
  u.searchParams.forEach((v, k) => params.push([k.toLowerCase(), v]));
  for (const [k, v] of params) {
    const val = v.trim().toLowerCase();
    if (HANDLE_PARAMS.has(k) && idx.handles.get(val)) return idx.handles.get(val)!;
    if (CODE_PARAMS.has(k) && idx.codes.get(val)) return idx.codes.get(val)!;
  }
  const segs = u.pathname
    .split("/")
    .filter(Boolean)
    .map((seg) => {
      try {
        return decodeURIComponent(seg).toLowerCase();
      } catch {
        return seg.toLowerCase();
      }
    });
  for (let i = 0; i + 1 < segs.length; i++) {
    if (segs[i] === "r" && segs[i + 1] !== "c" && idx.slugs.get(segs[i + 1]!)) return idx.slugs.get(segs[i + 1]!)!;
    if (segs[i] === "c" && idx.codes.get(segs[segs.length - 1]!)) return idx.codes.get(segs[segs.length - 1]!)!;
  }
  if (depth === 0) {
    for (const [, v] of params) {
      if (/^https?:\/\//i.test(v)) {
        const inner = partnerInUrl(v, idx, 1);
        if (inner) return inner;
      }
    }
  }
  return null;
}

/** The partner whose referral appears in the ad's links, if any. */
export function matchPartnerInAd(ad: SearchAd, idx: PartnerIndex): string | null {
  for (const link of [ad.link, ad.trackingLink, ...(ad.extraLinks ?? [])]) {
    const hit = partnerInUrl(link, idx);
    if (hit) return hit;
  }
  return null;
}

export function parseKeywords(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(v) ? v.map((k) => String(k).trim()).filter(Boolean).slice(0, 5) : [];
  } catch {
    return [];
  }
}

interface MonitoredProgram {
  program_id: string;
  org_id: string;
  trademark_keywords_json: string | null;
  name: string;
}

export interface TrademarkFinding {
  affiliateId: string;
  handle: string;
  keyword: string;
  title: string;
  url: string;
}

export type TrademarkReport = Array<{ orgId: string; programId: string; programName: string; findings: TrademarkFinding[] }>;

/** The program's partners, their links and their promo codes, for matching ads. */
async function loadPartnerIndex(db: D1Database, programId: string, orgId: string): Promise<{ index: PartnerIndex; handleOf: Map<string, string> }> {
  const partners = (
    await db
      .prepare("SELECT id, referral_handle FROM affiliates WHERE program_id = ? AND org_id = ? AND status IN ('active', 'paused') AND referral_handle IS NOT NULL")
      .bind(programId, orgId)
      .all<{ id: string; referral_handle: string }>()
  ).results;
  const handleOf = new Map(partners.map((p) => [p.id, p.referral_handle]));
  const lower = (rows: Array<{ k: string; id: string }>) => new Map(rows.filter((r) => handleOf.has(r.id) && r.k.length >= 3).map((r) => [r.k.toLowerCase(), r.id]));
  const rows = async (sql: string) =>
    (
      await db
        .prepare(sql)
        .bind(programId, orgId)
        .all<{ k: string; id: string }>()
        .catch(() => ({ results: [] as Array<{ k: string; id: string }> }))
    ).results;
  const slugs = await rows("SELECT short_slug AS k, affiliate_id AS id FROM referral_links WHERE program_id = ? AND org_id = ?");
  const codes = await rows("SELECT code AS k, affiliate_id AS id FROM coupons WHERE program_id = ? AND org_id = ?");
  return { index: { handles: lower(partners.map((p) => ({ k: p.referral_handle, id: p.id }))), slugs: lower(slugs), codes: lower(codes) }, handleOf };
}

/** Stores new findings for one keyword's ads (one row per ad per day); returns the new ones. */
async function recordFindings(
  db: D1Database,
  prog: { org_id: string; program_id: string },
  keyword: string,
  ads: SearchAd[],
  partners: { index: PartnerIndex; handleOf: Map<string, string> },
  now: number,
): Promise<TrademarkFinding[]> {
  const day = new Date(now).toISOString().slice(0, 10);
  const out: TrademarkFinding[] = [];
  for (const ad of ads) {
    const affiliateId = matchPartnerInAd(ad, partners.index);
    if (!affiliateId) continue;
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO trademark_ad_findings (id, org_id, program_id, affiliate_id, keyword, ad_title, ad_url, displayed_url, found_day, found_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(createId("tmf", now), prog.org_id, prog.program_id, affiliateId, keyword, ad.title, ad.link, ad.displayedLink ?? null, day, now)
      .run();
    if (res.meta?.changes) out.push({ affiliateId, handle: partners.handleOf.get(affiliateId) ?? "", keyword, title: ad.title, url: ad.link });
  }
  return out;
}

const DAY_SLOT_MS = 20 * 3_600_000;

/**
 * Programs whose daily check is due: not checked in the last 20 hours, least recently checked first
 * (so every program gets its turn however many there are). Each slot is claimed atomically, so
 * overlapping runs never search the same program twice.
 */
async function dueMonitoredPrograms(db: D1Database, now: number, limit = 50): Promise<Array<MonitoredProgram & { keywords: string[] }>> {
  const programs = (
    await db
      .prepare(
        `SELECT g.program_id, g.org_id, g.trademark_keywords_json, p.name
         FROM program_guardrails g
         JOIN programs p ON p.id = g.program_id AND p.org_id = g.org_id
         LEFT JOIN maintenance_cursors m ON m.name = 'trademark:' || g.program_id
         WHERE g.trademark_monitoring = 1 AND p.status = 'active' AND (m.updated_at IS NULL OR m.updated_at <= ?)
         ORDER BY COALESCE(m.updated_at, 0) ASC
         LIMIT ?`,
      )
      .bind(now - DAY_SLOT_MS, limit)
      .all<MonitoredProgram>()
      .catch(() => ({ results: [] as MonitoredProgram[] }))
  ).results;
  const due = [];
  for (const prog of programs) {
    const claimed = await db
      .prepare(
        `INSERT INTO maintenance_cursors (name, value, updated_at) VALUES (?, NULL, ?)
         ON CONFLICT(name) DO UPDATE SET updated_at = excluded.updated_at WHERE maintenance_cursors.updated_at <= ?`,
      )
      .bind(`trademark:${prog.program_id}`, now, now - DAY_SLOT_MS)
      .run();
    if (!claimed.meta?.changes) continue;
    const keywords = parseKeywords(prog.trademark_keywords_json);
    if (keywords.length) due.push({ ...prog, keywords });
  }
  return due;
}

/** Live provider: searches each due program's keywords now. */
export async function runTrademarkMonitoring(db: D1Database, search: AdSearch, now = Date.now()): Promise<TrademarkReport> {
  const report: TrademarkReport = [];
  for (const prog of await dueMonitoredPrograms(db, now)) {
    const partners = await loadPartnerIndex(db, prog.program_id, prog.org_id);
    const findings: TrademarkFinding[] = [];
    for (const keyword of prog.keywords) {
      const ads = await search(keyword).catch(() => [] as SearchAd[]);
      findings.push(...(await recordFindings(db, prog, keyword, ads, partners, now)));
    }
    if (findings.length) report.push({ orgId: prog.org_id, programId: prog.program_id, programName: prog.name, findings });
  }
  return report;
}

/**
 * Queued provider: posts today's tasks for due programs, then collects every task of ours that is
 * ready (tasks older than 3 days are given up). Only task ids this deployment stored are fetched, and
 * each result is applied to the program the task was posted for (never to anything the provider echoes).
 */
export async function runQueuedTrademarkMonitoring(db: D1Database, search: QueuedAdSearch, now = Date.now()): Promise<TrademarkReport> {
  const due = await dueMonitoredPrograms(db, now);
  const toPost = due.flatMap((prog) => prog.keywords.map((keyword) => ({ prog, keyword })));
  if (toPost.length) {
    const ids = await search.post(toPost.map((t) => ({ keyword: t.keyword, tag: `of:${t.prog.program_id}` })));
    for (let i = 0; i < toPost.length; i++) {
      const id = ids[i];
      if (!id) continue;
      await db
        .prepare("INSERT OR IGNORE INTO trademark_search_tasks (task_id, org_id, program_id, keyword, provider, posted_at, status) VALUES (?, ?, ?, ?, 'dataforseo', ?, 'pending')")
        .bind(id, toPost[i]!.prog.org_id, toPost[i]!.prog.program_id, toPost[i]!.keyword, now)
        .run();
    }
  }

  await db
    .prepare("UPDATE trademark_search_tasks SET status = 'expired', collected_at = ? WHERE status = 'pending' AND posted_at < ?")
    .bind(now, now - 3 * 86_400_000)
    .run();
  const pending = (
    await db
      .prepare(
        `SELECT t.task_id, t.org_id, t.program_id, t.keyword, p.name
         FROM trademark_search_tasks t JOIN programs p ON p.id = t.program_id AND p.org_id = t.org_id
         WHERE t.status = 'pending' AND t.posted_at <= ? ORDER BY t.posted_at LIMIT 60`,
      )
      .bind(now - 60_000)
      .all<{ task_id: string; org_id: string; program_id: string; keyword: string; name: string }>()
  ).results;
  const byProgram = new Map<string, TrademarkReport[number]>();
  const indexes = new Map<string, Awaited<ReturnType<typeof loadPartnerIndex>>>();
  for (const task of pending) {
    const r = await search.collect(task.task_id);
    if (r.state === "pending") continue;
    // Claim the task so an overlapping run never applies it twice.
    const claimed = await db
      .prepare("UPDATE trademark_search_tasks SET status = ?, collected_at = ?, error = ? WHERE task_id = ? AND status = 'pending'")
      .bind(r.state === "done" ? "done" : "failed", now, r.state === "failed" ? r.reason : null, task.task_id)
      .run();
    if (!claimed.meta?.changes || r.state !== "done") continue;
    let partners = indexes.get(task.program_id);
    if (!partners) {
      partners = await loadPartnerIndex(db, task.program_id, task.org_id);
      indexes.set(task.program_id, partners);
    }
    const found = await recordFindings(db, task, task.keyword, r.ads, partners, now);
    if (!found.length) continue;
    const entry = byProgram.get(task.program_id) ?? { orgId: task.org_id, programId: task.program_id, programName: task.name, findings: [] };
    entry.findings.push(...found);
    byProgram.set(task.program_id, entry);
  }
  return [...byProgram.values()];
}
