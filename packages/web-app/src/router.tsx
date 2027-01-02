import React, { Suspense } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  type ParsedLocation,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  asEnumValue,
  asOptionalString,
  createTanStackLocaleRewrite,
  DefaultRouteErrorBoundary,
  DefaultRouteNotFound,
  lazyPage,
  localizeHref,
  localizePathname,
  resolveDocGuideSlug,
  routePage,
  resolveOssDocGuideSlug,
  RouterPendingBar,
  sanitizeInternalRedirectPath,
  syncDocumentHreflangTags,
  type DateRangePreset,
  type DocGuideId,
  type DocsEdition,
  type OssDocGuideId,
} from "@openfiliate/ui";
import { apiFetch } from "./lib/auth-client";
import { applyBootTheme, getBootConfig } from "./lib/boot";
import { getActiveLocale, LOCALE_CONFIG, registerLocaleRouterSync, useI18n } from "./lib/i18n";
import {
  OSS_DATE_RANGE_PRESETS,
  OSS_DOC_GUIDES,
  OSS_PORTAL_TABS,
  OSS_SETTINGS_SUBTABS,
  resolveConsoleRedirect,
  type OssDocGuide,
  type PortalTab,
  type SettingsSubtab,
} from "./route-constants";

const AuthPage = lazyPage(() => import("./pages/AuthPage").then((m) => m.AuthPage));
const ConsolePage = lazyPage(() => import("./pages/console/ConsolePage").then((m) => m.ConsolePage));
const DocsPage = lazyPage(() => import("./pages/DocsPage").then((m) => m.DocsPage));
const PortalPage = lazyPage(() => import("./pages/PortalPage").then((m) => m.PortalPage));
const AccountSecurityPage = lazyPage(() => import("./pages/AccountSecurityPage").then((m) => m.AccountSecurityPage));

export interface OssRouterContext {
  queryClient: QueryClient;
}

export { OSS_DATE_RANGE_PRESETS, OSS_SETTINGS_SUBTABS };
export type OssSettingsSubtab = SettingsSubtab;

export interface OssConsoleSearch {
  /** Legacy `?section=` (redirected to a path). */
  section?: string;
  program?: string;
  env?: "live" | "test";
  /** Legacy `?partner=` (redirected to `/app/partners/$partnerId`). */
  partner?: string;
  /** Legacy `?subtab=` (redirected to `/app/settings/$sub`). */
  subtab?: OssSettingsSubtab;
  range?: DateRangePreset;
  report?: string;
  status?: string;
  /** Payout runs filter on the Payouts page. */
  batchStatus?: string;
  /** Payouts page view (`ready`, `history`, `requests`, `tax`, `transactions`). */
  view?: string;
  q?: string;
  lang?: string;
}

export interface OssDocsSearch {
  guide?: OssDocGuide | OssDocGuideId | DocGuideId;
  edition?: DocsEdition;
  lang?: string;
}

export interface OssAuthSearch {
  invite?: string;
  reset?: string;
  next?: string;
  error?: string;
  oauth_google?: string;
  lang?: string;
  /** "1" after a correct password / Google sign-in when the account needs its two-factor code. */
  two_factor?: string;
}

export interface OssPortalSearch {
  tab?: PortalTab;
  program?: string;
  programId?: string;
  slug?: string;
  recruiter?: string;
  invite?: string;
  sso?: string;
  reset?: string;
  oauth_google?: string;
  lang?: string;
  preview?: string;
}

export type OssRootSearch = OssConsoleSearch & OssDocsSearch & OssAuthSearch & OssPortalSearch;

export function validateOssConsoleSearch(raw: Record<string, unknown>): OssConsoleSearch {
  const section = asOptionalString(raw.section, 64);
  const program = asOptionalString(raw.program, 128);
  const env = asEnumValue(raw.env, ["live", "test"] as const);
  const partner = asOptionalString(raw.partner, 128);
  const subtab = asEnumValue(raw.subtab, OSS_SETTINGS_SUBTABS);
  const range = asEnumValue(raw.range, OSS_DATE_RANGE_PRESETS);
  const report = asOptionalString(raw.report, 64);
  const status = asOptionalString(raw.status, 32);
  const batchStatus = asOptionalString(raw.batchStatus, 32);
  const view = asOptionalString(raw.view, 32);
  const q = asOptionalString(raw.q, 160);
  const lang = asOptionalString(raw.lang, 16);
  return {
    ...(section ? { section } : {}),
    ...(program ? { program } : {}),
    ...(env ? { env } : {}),
    ...(partner ? { partner } : {}),
    ...(subtab ? { subtab } : {}),
    ...(range ? { range } : {}),
    ...(report ? { report } : {}),
    ...(status ? { status } : {}),
    ...(batchStatus ? { batchStatus } : {}),
    ...(view ? { view } : {}),
    ...(q ? { q } : {}),
    ...(lang ? { lang } : {}),
  };
}

export function validateOssDocsSearch(raw: Record<string, unknown>): OssDocsSearch {
  const rawGuide = typeof raw.guide === "string" ? raw.guide : typeof raw.section === "string" ? raw.section : undefined;
  const guide =
    resolveOssDocGuideSlug(rawGuide) ??
    resolveDocGuideSlug(rawGuide) ??
    asEnumValue(rawGuide, OSS_DOC_GUIDES);
  const edition = asEnumValue(raw.edition, ["oss", "cloud"] as const);
  const lang = asOptionalString(raw.lang, 16);
  return {
    ...(guide ? { guide } : {}),
    ...(edition ? { edition } : {}),
    ...(lang ? { lang } : {}),
  };
}

export function validateOssAuthSearch(raw: Record<string, unknown>): OssAuthSearch {
  const invite = asOptionalString(raw.invite, 2048);
  const reset = asOptionalString(raw.reset, 2048);
  const rawNext = asOptionalString(raw.next, 1024);
  const next = rawNext ? sanitizeInternalRedirectPath(rawNext, "") || undefined : undefined;
  const error = asOptionalString(raw.error, 128);
  const oauth_google = asEnumValue(raw.oauth_google, ["login", "signup", "join", "1", "true"] as const);
  const lang = asOptionalString(raw.lang, 16);
  const two_factor = asEnumValue(raw.two_factor, ["1"] as const);
  return {
    ...(invite ? { invite } : {}),
    ...(reset ? { reset } : {}),
    ...(next ? { next } : {}),
    ...(error ? { error } : {}),
    ...(oauth_google ? { oauth_google } : {}),
    ...(lang ? { lang } : {}),
    ...(two_factor ? { two_factor } : {}),
  };
}

export function validateOssPortalSearch(raw: Record<string, unknown>): OssPortalSearch {
  const tab = asEnumValue(raw.tab, OSS_PORTAL_TABS);
  const program = asOptionalString(raw.program, 256);
  const programId = asOptionalString(raw.programId, 256);
  const slug = asOptionalString(raw.slug, 256);
  const recruiter = asOptionalString(raw.recruiter, 256);
  const invite = asOptionalString(raw.invite, 2048);
  const sso = asOptionalString(raw.sso, 4096);
  const reset = asOptionalString(raw.reset, 2048);
  const oauth_google = asEnumValue(raw.oauth_google, ["login", "join", "1", "true"] as const);
  const lang = asOptionalString(raw.lang, 16);
  const preview = asOptionalString(raw.preview, 512);
  return {
    ...(preview ? { preview } : {}),
    ...(tab ? { tab } : {}),
    ...(program ? { program } : {}),
    ...(programId ? { programId } : {}),
    ...(slug ? { slug } : {}),
    ...(recruiter ? { recruiter } : {}),
    ...(invite ? { invite } : {}),
    ...(sso ? { sso } : {}),
    ...(reset ? { reset } : {}),
    ...(oauth_google ? { oauth_google } : {}),
    ...(lang ? { lang } : {}),
  };
}

function validateOssRootSearch(raw: Record<string, unknown>): OssRootSearch {
  return {
    ...validateOssConsoleSearch(raw),
    ...validateOssDocsSearch(raw),
    ...validateOssAuthSearch(raw),
    ...validateOssPortalSearch(raw),
  };
}

function prefetchOssAuthStatus(qc: QueryClient) {
  if (typeof window === "undefined") return;
  void qc.prefetchQuery({
    queryKey: ["oss-auth-status"],
    queryFn: () =>
      apiFetch<{
        setupRequired: boolean;
        authenticated: boolean;
        actor: { actorType: string; email?: string; role: string } | null;
      }>("/auth/status"),
    staleTime: 10_000,
  });
}

function prefetchPublicPortalProgram(qc: QueryClient, progKey: string) {
  if (typeof window === "undefined") return;
  if (localStorage.getItem("of_portal_token")) return;
  const boot = getBootConfig();
  void qc.prefetchQuery({
    queryKey: ["portal-public-prog", boot.orgId || "", progKey],
    queryFn: () =>
      apiFetch(`/portal/api/public-program${progKey ? `?programId=${encodeURIComponent(progKey)}` : ""}`),
    staleTime: 15_000,
  });
}

/** First focusable stop on every page: jumps keyboard and screen-reader users past the navigation. */
function SkipToContent() {
  const { t } = useI18n();
  return (
    <a
      href="#main"
      className="of-skip-link"
      onClick={(e) => {
        const target =
          document.getElementById("main") ?? document.querySelector<HTMLElement>("main, [role=main], h1");
        if (!target) return;
        e.preventDefault();
        if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
        target.focus();
        target.scrollIntoView({ block: "start" });
      }}
    >
      {t("common.skipToContent", undefined, "Skip to content")}
    </a>
  );
}

const rootRoute = createRootRouteWithContext<OssRouterContext>()({
  component: function OssRootLayout() {
    return (
      <>
        <SkipToContent />
        <RouterPendingBar />
        <Suspense fallback={null}>
          <Outlet />
        </Suspense>
      </>
    );
  },
  errorComponent: DefaultRouteErrorBoundary,
  notFoundComponent: () => <DefaultRouteNotFound homeTo="/app" homeLabel="Open Workspace" />,
});

// Self-Hosted Single-Brand Surface Router (Admin Workspace + Own Brand Partner Portal + Setup Docs)
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: validateOssRootSearch,
  beforeLoad: ({ location }) => {
    // The console is also served at `/`; old `/?section=ledger` links move to `/app/payouts`.
    const surface = getBootConfig().initialSurface;
    if (surface !== "portal" && surface !== "docs" && surface !== "auth") redirectToCanonicalConsoleUrl(location);
  },
  loaderDeps: ({ search }) => ({
    programId: search.programId ?? search.program ?? search.slug ?? "",
  }),
  loader: ({ context, deps }) => {
    const boot = getBootConfig();
    if (boot.initialSurface === "portal") {
      prefetchPublicPortalProgram(context.queryClient, deps.programId);
    } else if (boot.initialSurface !== "docs") {
      prefetchOssAuthStatus(context.queryClient);
    }
  },
  component: routePage(function IndexSurface() {
    const boot = getBootConfig();
    if (boot.initialSurface === "portal") return <PortalPage />;
    if (boot.initialSurface === "docs") return <DocsPage />;
    if (boot.initialSurface === "auth") return <AuthPage defaultMode="login" />;
    return <ConsolePage />;
  }, () => {
    const surface = getBootConfig().initialSurface;
    return surface === "portal" ? PortalPage : surface === "docs" ? DocsPage : surface === "auth" ? AuthPage : ConsolePage;
  }),
});

/** Sends old console URLs (`/app/ledger`, `?section=`, `?partner=`, `?subtab=`) to their path-based home, replacing history. */
function redirectToCanonicalConsoleUrl(location: Pick<ParsedLocation, "pathname" | "search">) {
  const next = resolveConsoleRedirect(location.pathname, (location.search ?? {}) as Record<string, unknown>);
  if (next) {
    throw redirect({ to: next.pathname as "/app", search: next.search as never, replace: true });
  }
}

// Merchant console. `/app` is the layout (the console shell reads the matched path); each page and
// sub-page below is a real route so it can be linked, bookmarked and opened in a new tab.
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/app",
  validateSearch: validateOssConsoleSearch,
  beforeLoad: ({ location }) => redirectToCanonicalConsoleUrl(location),
  loader: ({ context }) => {
    prefetchOssAuthStatus(context.queryClient);
  },
  component: routePage(() => <ConsolePage />, ConsolePage),
});

const appHomeRoute = createRoute({ getParentRoute: () => appRoute, path: "/" });
const appProgramsRoute = createRoute({ getParentRoute: () => appRoute, path: "programs" });
const appPartnersRoute = createRoute({ getParentRoute: () => appRoute, path: "partners" });
const appPartnersPromoCodesRoute = createRoute({ getParentRoute: () => appRoute, path: "partners/promo-codes" });
const appPartnersBriefsRoute = createRoute({ getParentRoute: () => appRoute, path: "partners/briefs" });
const appPartnersBonusesRoute = createRoute({ getParentRoute: () => appRoute, path: "partners/bonuses" });
const appPartnerDetailRoute = createRoute({ getParentRoute: () => appRoute, path: "partners/$partnerId" });
const appPartnerDetailTabRoute = createRoute({ getParentRoute: () => appRoute, path: "partners/$partnerId/$tab" });
const appOrdersRoute = createRoute({ getParentRoute: () => appRoute, path: "orders" });
const appCustomersRoute = createRoute({ getParentRoute: () => appRoute, path: "customers" });
const appCustomerDetailRoute = createRoute({ getParentRoute: () => appRoute, path: "customers/$customerId" });
const appPayoutsRoute = createRoute({ getParentRoute: () => appRoute, path: "payouts" });
const appAutomationsRoute = createRoute({ getParentRoute: () => appRoute, path: "automations" });
const appReportsRoute = createRoute({ getParentRoute: () => appRoute, path: "reports" });
const appBrandRoute = createRoute({ getParentRoute: () => appRoute, path: "brand" });
const appSettingsRoute = createRoute({ getParentRoute: () => appRoute, path: "settings" });
const appSettingsSubRoute = createRoute({ getParentRoute: () => appRoute, path: "settings/$sub" });
/** Old single-segment URLs (`/app/ledger`, `/app/developers`, …); `appRoute.beforeLoad` redirects them. */
const appLegacySectionRoute = createRoute({ getParentRoute: () => appRoute, path: "$section" });
/** Account → Security (two-factor sign-in, devices, password). Its own page, outside the console shell. */
const accountSecurityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/app/account/security",
  component: routePage(() => <AccountSecurityPage />, AccountSecurityPage),
});

const docsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/docs",
  validateSearch: validateOssDocsSearch,
  component: routePage(() => <DocsPage />, DocsPage),
});

const docsOssRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/docs/oss",
  validateSearch: validateOssDocsSearch,
  component: routePage(() => <DocsPage initialEdition="oss" />, DocsPage),
});

const docsOssGuideRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/docs/oss/$guide",
  validateSearch: validateOssDocsSearch,
  component: routePage(function DocsOssGuideSurface() {
    const { guide } = docsOssGuideRoute.useParams();
    return <DocsPage initialGuide={guide} initialEdition="oss" />;
  }, DocsPage),
});

const docsGuideRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/docs/$guide",
  validateSearch: validateOssDocsSearch,
  component: routePage(function DocsGuideSurface() {
    const { guide } = docsGuideRoute.useParams();
    return <DocsPage initialGuide={guide} />;
  }, DocsPage),
});

const authLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/login",
  validateSearch: validateOssAuthSearch,
  loaderDeps: ({ search }) => ({ invite: search.invite ?? "" }),
  loader: ({ context, deps }) => {
    if (typeof window === "undefined") return;
    void context.queryClient.prefetchQuery({
      queryKey: ["oss-auth-status-page"],
      queryFn: () => apiFetch("/auth/status"),
      staleTime: 10_000,
    });
    if (deps.invite) {
      void context.queryClient.prefetchQuery({
        queryKey: ["oss-team-invite", deps.invite],
        queryFn: () => apiFetch(`/auth/invite/${encodeURIComponent(deps.invite)}`),
        staleTime: 30_000,
      });
    }
  },
  component: routePage(() => <AuthPage defaultMode="login" />, AuthPage),
});

const authSignupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/signup",
  validateSearch: validateOssAuthSearch,
  loaderDeps: ({ search }) => ({ invite: search.invite ?? "" }),
  loader: ({ context, deps }) => {
    if (typeof window === "undefined") return;
    void context.queryClient.prefetchQuery({
      queryKey: ["oss-auth-status-page"],
      queryFn: () => apiFetch("/auth/status"),
      staleTime: 10_000,
    });
    if (deps.invite) {
      void context.queryClient.prefetchQuery({
        queryKey: ["oss-team-invite", deps.invite],
        queryFn: () => apiFetch(`/auth/invite/${encodeURIComponent(deps.invite)}`),
        staleTime: 30_000,
      });
    }
  },
  component: routePage(() => <AuthPage defaultMode="signup" />, AuthPage),
});

const portalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/portal",
  validateSearch: validateOssPortalSearch,
  loaderDeps: ({ search }) => ({
    programId: search.programId ?? search.program ?? search.slug ?? "",
  }),
  loader: ({ context, deps }) => {
    prefetchPublicPortalProgram(context.queryClient, deps.programId);
  },
  component: routePage(() => <PortalPage defaultAuthView="login" />, PortalPage),
});

const portalJoinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/portal/join",
  validateSearch: validateOssPortalSearch,
  loaderDeps: ({ search }) => ({
    programId: search.programId ?? search.program ?? search.slug ?? "",
  }),
  loader: ({ context, deps }) => {
    prefetchPublicPortalProgram(context.queryClient, deps.programId);
  },
  component: routePage(() => <PortalPage defaultAuthView="join" />, PortalPage),
});

const portalTabRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/portal/$tab",
  validateSearch: validateOssPortalSearch,
  loaderDeps: ({ search }) => ({
    programId: search.programId ?? search.program ?? search.slug ?? "",
  }),
  loader: ({ context, deps }) => {
    prefetchPublicPortalProgram(context.queryClient, deps.programId);
  },
  component: routePage(function PortalTabSurface() {
    const { tab } = portalTabRoute.useParams();
    if (tab === "join") return <PortalPage defaultAuthView="join" />;
    const valid = asEnumValue(tab, OSS_PORTAL_TABS) ?? "home";
    return <PortalPage defaultAuthView="login" initialTab={valid} />;
  }, PortalPage),
});

const joinShortRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/join",
  validateSearch: validateOssPortalSearch,
  loaderDeps: ({ search }) => ({
    programId: search.programId ?? search.program ?? search.slug ?? "",
  }),
  loader: ({ context, deps }) => {
    prefetchPublicPortalProgram(context.queryClient, deps.programId);
  },
  component: routePage(() => <PortalPage defaultAuthView="join" />, PortalPage),
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  appRoute.addChildren([
    appHomeRoute,
    appProgramsRoute,
    appPartnersRoute,
    appPartnersPromoCodesRoute,
    appPartnersBriefsRoute,
    appPartnersBonusesRoute,
    appPartnerDetailRoute,
    appPartnerDetailTabRoute,
    appOrdersRoute,
    appCustomersRoute,
    appCustomerDetailRoute,
    appPayoutsRoute,
    appAutomationsRoute,
    appReportsRoute,
    appBrandRoute,
    appSettingsRoute,
    appSettingsSubRoute,
    appLegacySectionRoute,
  ]),
  accountSecurityRoute,
  docsRoute,
  docsOssRoute,
  docsOssGuideRoute,
  docsGuideRoute,
  authLoginRoute,
  authSignupRoute,
  portalRoute,
  portalJoinRoute,
  portalTabRoute,
  joinShortRoute,
]);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 10_000,
      refetchOnWindowFocus: false,
    },
  },
});

export function createOssRouter(
  client: QueryClient = queryClient,
  history?: RouterHistory,
  locale: string = getActiveLocale(),
) {
  return createRouter({
    routeTree,
    context: { queryClient: client },
    history,
    rewrite: createTanStackLocaleRewrite(locale),
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
    defaultErrorComponent: DefaultRouteErrorBoundary,
    defaultNotFoundComponent: () => <DefaultRouteNotFound homeTo="/app" homeLabel="Open Workspace" />,
  });
}

export const router = createOssRouter(queryClient);

export function bindOssRouterLocaleSync(targetRouter = router): () => void {
  const unsubResolved = targetRouter.subscribe("onResolved", () => {
    syncDocumentHreflangTags(getActiveLocale());
    applyBootTheme(getBootConfig());
  });
  registerLocaleRouterSync((nextLocale, opts) => {
    targetRouter.update({
      context: targetRouter.options.context,
      rewrite: createTanStackLocaleRewrite(nextLocale),
    });
    if (opts?.updateUrl !== false && typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("embed") === "1") {
        sp.set(LOCALE_CONFIG.queryParam, nextLocale);
        const embedHref = `${localizePathname(window.location.pathname, LOCALE_CONFIG.defaultLocale)}?${sp.toString()}${window.location.hash}`;
        targetRouter.history.replace(embedHref);
      } else {
        const curHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        const nextHref = localizeHref(curHref, nextLocale);
        if (nextHref !== curHref) {
          if (opts?.replace) {
            targetRouter.history.replace(nextHref);
          } else {
            targetRouter.history.push(nextHref);
          }
        }
      }
    }
    void targetRouter.invalidate();
    syncDocumentHreflangTags(nextLocale);
  });
  return () => {
    unsubResolved();
    registerLocaleRouterSync(null);
  };
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
