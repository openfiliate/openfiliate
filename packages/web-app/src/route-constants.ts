import { DOC_GUIDE_IDS, type DocGuideId } from "@openfiliate/ui";

export const OSS_CONSOLE_SECTIONS = [
  "overview",
  "programs",
  "partners",
  "conversions",
  "customers",
  "ledger",
  "workflows",
  "analytics",
  "creatives",
  "developers",
] as const;
export type ConsoleSection = (typeof OSS_CONSOLE_SECTIONS)[number];

export interface ConsoleSectionMeta {
  /** URL slug under `/app` ("" is the console home). */
  slug: string;
  /** Short, plain sidebar label (translation key + English fallback). */
  labelKey: string;
  label: string;
  /** One-line plain description shown under the page title. */
  descriptionKey: string;
  description: string;
  /** `main` items are the everyday list; `more` items sit under the "Settings & more" divider. */
  group: "main" | "more";
}

/**
 * Single source of truth for every console page: its URL slug under `/app`, its sidebar label and
 * its one-line description. Section ids are internal (tabs call `onNavigate("ledger")`); the slug
 * and label are what people see.
 */
export const OSS_CONSOLE_SECTION_META: Readonly<Record<ConsoleSection, ConsoleSectionMeta>> = {
  overview: {
    slug: "",
    labelKey: "nav.homeShort",
    label: "Home",
    descriptionKey: "navDesc.home",
    description: "Finish setup, see what needs your attention and how your program is doing.",
    group: "main",
  },
  programs: {
    slug: "programs",
    labelKey: "nav.programsShort",
    label: "Programs",
    descriptionKey: "navDesc.programs",
    description: "What partners earn, how long a click counts and when commissions are paid.",
    group: "main",
  },
  partners: {
    slug: "partners",
    labelKey: "nav.partnersShort",
    label: "Partners",
    descriptionKey: "navDesc.partners",
    description: "Invite, approve and manage the people who promote you.",
    group: "main",
  },
  conversions: {
    slug: "orders",
    labelKey: "nav.ordersShort",
    label: "Orders",
    descriptionKey: "navDesc.orders",
    description: "Sales credited to partners. Review anything that looks suspicious.",
    group: "main",
  },
  customers: {
    slug: "customers",
    labelKey: "nav.customersShort",
    label: "Customers",
    descriptionKey: "navDesc.customers",
    description: "How each customer found you: every partner click, code, sign-up and sale.",
    group: "main",
  },
  ledger: {
    slug: "payouts",
    labelKey: "nav.payoutsShort",
    label: "Payouts",
    descriptionKey: "navDesc.payouts",
    description: "Pay partners what they've earned.",
    group: "main",
  },
  workflows: {
    slug: "automations",
    labelKey: "nav.automationsShort",
    label: "Automations",
    descriptionKey: "navDesc.automations",
    description: "Tasks that run on their own, like paying partners every month.",
    group: "main",
  },
  analytics: {
    slug: "reports",
    labelKey: "nav.reportsShort",
    label: "Reports",
    descriptionKey: "navDesc.reports",
    description: "See which partners, links and promo codes bring in sales.",
    group: "main",
  },
  creatives: {
    slug: "brand",
    labelKey: "nav.brandShort",
    label: "Brand",
    descriptionKey: "navDesc.brand",
    description: "Logos, images and copy partners can use to promote you.",
    group: "main",
  },
  developers: {
    slug: "settings",
    labelKey: "nav.settingsShort",
    label: "Settings",
    descriptionKey: "navDesc.settingsOss",
    description: "Billing connections, team, API keys, webhooks and imports.",
    group: "more",
  },
};

/** Sidebar order: everyday pages first, then the "Settings & more" group. */
export const OSS_CONSOLE_NAV_ORDER: readonly ConsoleSection[] = [
  "overview",
  "partners",
  "conversions",
  "customers",
  "ledger",
  "programs",
  "analytics",
  "workflows",
  "creatives",
  "developers",
];

/**
 * Partners sub-pages. The self-hosted Partners page is one stacked page, so these paths scroll to
 * the matching section (`id="partners-<view>"`) instead of switching tabs.
 */
export const OSS_PARTNERS_VIEWS = ["directory", "codes", "campaigns", "vip"] as const;
export type PartnersView = (typeof OSS_PARTNERS_VIEWS)[number];
export const OSS_PARTNERS_VIEW_SLUGS: Readonly<Record<PartnersView, string>> = {
  directory: "",
  codes: "promo-codes",
  campaigns: "briefs",
  vip: "bonuses",
};

/** Partner drawer tabs (`/app/partners/$partnerId/$tab`). `overview` has no path segment. */
export const OSS_PARTNER_DRAWER_TABS = ["overview", "links", "referrals", "payouts", "network", "messages"] as const;
export type PartnerDrawerTab = (typeof OSS_PARTNER_DRAWER_TABS)[number];

/** Settings sub-pages (`/app/settings/$sub`). `/app/settings` shows the first one (API keys & webhooks). */
export const OSS_SETTINGS_SUBTABS = ["api", "team", "migration", "ai"] as const;
export type SettingsSubtab = (typeof OSS_SETTINGS_SUBTABS)[number];
export const OSS_SETTINGS_SUBTAB_SLUGS: Readonly<Record<SettingsSubtab, string>> = {
  api: "developers",
  team: "team",
  migration: "migration",
  ai: "ai",
};

/** Date range presets shared by Home and Reports (`?range=`). */
export const OSS_DATE_RANGE_PRESETS = ["7d", "30d", "90d", "mtd", "ytd", "all"] as const;

/** One addressable place in the console. Everything except `section` is optional. */
export interface ConsoleTarget {
  section: ConsoleSection;
  partnersView?: PartnersView;
  partnerId?: string;
  partnerTab?: PartnerDrawerTab;
  settingsSub?: SettingsSubtab;
  /** Customers → one customer's journey (`/app/customers/$customerId`). */
  customerId?: string;
}

/**
 * Old and guessable console URLs (`/app/ledger`, `/app/api-keys`, `?section=conversions`) mapped to
 * the page that shows them today. Canonical slugs are not listed here.
 */
export const OSS_CONSOLE_SECTION_ALIASES: Readonly<Record<string, ConsoleTarget>> = {
  overview: { section: "overview" },
  home: { section: "overview" },
  conversions: { section: "conversions" },
  fraud: { section: "conversions" },
  ledger: { section: "ledger" },
  finance: { section: "ledger" },
  workflows: { section: "workflows" },
  analytics: { section: "analytics" },
  attribution: { section: "analytics" },
  journeys: { section: "customers" },
  leads: { section: "customers" },
  creatives: { section: "creatives" },
  "media-kit": { section: "creatives" },
  developers: { section: "developers" },
  "api-keys": { section: "developers", settingsSub: "api" },
  webhooks: { section: "developers", settingsSub: "api" },
  team: { section: "developers", settingsSub: "team" },
  migration: { section: "developers", settingsSub: "migration" },
  creators: { section: "partners" },
  affiliates: { section: "partners" },
  "promo-codes": { section: "partners", partnersView: "codes" },
  coupons: { section: "partners", partnersView: "codes" },
  deals: { section: "partners", partnersView: "vip" },
  bonuses: { section: "partners", partnersView: "vip" },
  rules: { section: "programs" },
};

const SECTION_BY_SLUG: ReadonlyMap<string, ConsoleSection> = new Map(
  OSS_CONSOLE_SECTIONS.filter((s) => OSS_CONSOLE_SECTION_META[s].slug).map((s) => [OSS_CONSOLE_SECTION_META[s].slug, s]),
);

function findKey<K extends string>(record: Readonly<Record<K, string>>, slug: string): K | undefined {
  return (Object.keys(record) as K[]).find((k) => record[k] === slug);
}

/** `{ section: "partners", partnerId: "aff_1", partnerTab: "payouts" }` → `/app/partners/aff_1/payouts`. */
export function consolePath(target: ConsoleTarget): string {
  const slug = OSS_CONSOLE_SECTION_META[target.section].slug;
  if (!slug) return "/app";
  const base = `/app/${slug}`;
  if (target.section === "partners") {
    if (target.partnerId) {
      const id = `${base}/${encodeURIComponent(target.partnerId)}`;
      return target.partnerTab && target.partnerTab !== "overview" ? `${id}/${target.partnerTab}` : id;
    }
    const view = target.partnersView ? OSS_PARTNERS_VIEW_SLUGS[target.partnersView] : "";
    return view ? `${base}/${view}` : base;
  }
  if (target.section === "developers" && target.settingsSub) {
    return `${base}/${OSS_SETTINGS_SUBTAB_SLUGS[target.settingsSub]}`;
  }
  if (target.section === "customers" && target.customerId) return `${base}/${encodeURIComponent(target.customerId)}`;
  return base;
}

function splitConsolePath(pathname: string): string[] | null {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean !== "/app" && !clean.startsWith("/app/")) return null;
  return clean
    .slice(4)
    .split("/")
    .filter(Boolean)
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    });
}

/** Reads a canonical console path. Returns null for anything that is not one (legacy or unknown). */
export function parseConsolePath(pathname: string): ConsoleTarget | null {
  const segs = splitConsolePath(pathname);
  if (!segs) return null;
  if (segs.length === 0) return { section: "overview" };
  const section = SECTION_BY_SLUG.get(segs[0]!);
  if (!section) return null;
  if (segs.length === 1) return { section };
  if (section === "partners") {
    if (segs.length === 2) {
      const view = findKey(OSS_PARTNERS_VIEW_SLUGS, segs[1]!);
      if (view) return { section, partnersView: view };
      return { section, partnerId: segs[1]! };
    }
    if (segs.length === 3 && !findKey(OSS_PARTNERS_VIEW_SLUGS, segs[1]!)) {
      const tab = segs[2] as PartnerDrawerTab;
      if (tab !== "overview" && (OSS_PARTNER_DRAWER_TABS as readonly string[]).includes(tab)) {
        return { section, partnerId: segs[1]!, partnerTab: tab };
      }
    }
    return null;
  }
  if (section === "developers" && segs.length === 2) {
    const sub = findKey(OSS_SETTINGS_SUBTAB_SLUGS, segs[1]!);
    return sub ? { section, settingsSub: sub } : null;
  }
  if (section === "customers" && segs.length === 2) return { section, customerId: segs[1]! };
  return null;
}

/** Search keys that follow you from page to page; everything else belongs to the page it was set on. */
export const CONSOLE_PERSISTENT_SEARCH_KEYS = ["program", "env", "lang", "range"] as const;

/**
 * Callback params that must not survive a navigation: OAuth codes are scrubbed from the address bar
 * on arrival, and toasts such as `billing=upgraded` should show once.
 */
export const CONSOLE_ONE_SHOT_SEARCH_KEYS = [
  "code",
  "state",
  "oauth_connected",
  "oauth_fast_connect",
  "oauth_error",
  "billing",
  "payout_funded",
  "session",
  "portal",
] as const;

/** `prev` minus one-shot callback params, for navigations that stay on the same page. */
export function withoutOneShotSearch(prev: Record<string, unknown> | undefined): Record<string, unknown> {
  const next: Record<string, unknown> = { ...prev };
  for (const key of CONSOLE_ONE_SHOT_SEARCH_KEYS) delete next[key];
  return next;
}

export function keepConsoleSearch(prev: Record<string, unknown> | undefined): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of CONSOLE_PERSISTENT_SEARCH_KEYS) {
    if (prev?.[key] !== undefined) next[key] = prev[key];
  }
  return next;
}

function lookupAlias(raw: unknown): ConsoleTarget | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const key = raw.toLowerCase();
  const canonical = SECTION_BY_SLUG.get(key);
  if (canonical) return { section: canonical };
  if ((OSS_CONSOLE_SECTIONS as readonly string[]).includes(key)) return { section: key as ConsoleSection };
  return OSS_CONSOLE_SECTION_ALIASES[key];
}

/** Old `?subtab=` values (`api`, `team`, `migration`, `ai`). */
function legacySubtab(raw: unknown): SettingsSubtab | undefined {
  return typeof raw === "string" && (OSS_SETTINGS_SUBTABS as readonly string[]).includes(raw)
    ? (raw as SettingsSubtab)
    : undefined;
}

/**
 * Where an old or non-canonical console URL should go now (`/app/ledger` → `/app/payouts`,
 * `/app?section=conversions` → `/app/orders`, `/app/partners?partner=x` → `/app/partners/x`,
 * `/app/developers?subtab=team` → `/app/settings/team`). `pathname` is the router's internal
 * (locale-free) path; `/` is the console root. Returns null when the URL is already canonical.
 * All other search params are kept as they are.
 */
export function resolveConsoleRedirect(
  pathname: string,
  search: Record<string, unknown>,
): { pathname: string; search: Record<string, unknown> } | null {
  const segs = pathname === "/" ? [] : splitConsolePath(pathname);
  if (!segs) return null;
  const rest: Record<string, unknown> = { ...search };
  let target: ConsoleTarget | null;

  if (segs.length === 0) {
    target = lookupAlias(search.section) ?? null;
    if (typeof search.section === "string") delete rest.section;
    if (!target && (typeof search.section === "string" || typeof search.partner === "string" || legacySubtab(search.subtab))) {
      // `/app?partner=x` and `/app?subtab=team` meant the partners and settings pages respectively.
      target =
        typeof search.partner === "string"
          ? { section: "partners" }
          : legacySubtab(search.subtab)
            ? { section: "developers" }
            : { section: "overview" };
    }
  } else {
    target = parseConsolePath(pathname);
    if (!target) {
      const section = SECTION_BY_SLUG.get(segs[0]!);
      if (section === "partners") {
        const view = findKey(OSS_PARTNERS_VIEW_SLUGS, segs[1] ?? "");
        target = view ? { section, partnersView: view } : { section, partnerId: segs[1]! };
      } else if (section) {
        target = { section };
      } else {
        const alias = lookupAlias(segs[0]);
        if (alias) target = alias;
        else if (segs.length === 1) target = { section: "overview" };
        else return null;
      }
    }
  }
  if (!target) return null;

  // Self-hosted `?partner=` (drawer) and `?subtab=` (settings) now live in the path.
  if (target.section === "partners" && !target.partnerId && typeof search.partner === "string" && search.partner) {
    target = { section: "partners", partnerId: search.partner };
    delete rest.partner;
  }
  const sub = legacySubtab(search.subtab);
  if (target.section === "developers" && !target.settingsSub && sub) {
    target = { ...target, settingsSub: sub };
    delete rest.subtab;
  }

  const nextPath = consolePath(target);
  if (nextPath === (pathname.replace(/\/+$/, "") || "/") && Object.keys(rest).length === Object.keys(search).length) {
    return null;
  }
  return { pathname: nextPath, search: rest };
}

export const OSS_DOC_GUIDES = DOC_GUIDE_IDS;
export type OssDocGuide = DocGuideId;

export const OSS_PORTAL_TABS = ["home", "share", "campaigns", "kit", "earnings", "recruit", "account"] as const;
export type PortalTab = (typeof OSS_PORTAL_TABS)[number];
