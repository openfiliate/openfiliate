import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  BookOpen,
  Cpu,
  ExternalLink,
  Globe,
  Layers,
  LayoutDashboard,
  LogOut,
  Palette,
  Radio,
  Route as RouteIcon,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  Users,
  Wallet,
} from "lucide-react";
import {
  centerActiveTab,
  UnreadPartnerMessages,
  ContestsPanel,
  asEnumValue,
  CustomersPanel,
  OpenFiliateMark,
  useActionLock,
  useWorkspaceRbac,
  useWorkspaceSearch,
} from "@openfiliate/ui";
import { LanguageSwitcher } from "../../components/LanguageSwitcher";
import {
  apiFetch,
  clearStoredAuthState,
  getApiContext,
  setApiContext,
} from "../../lib/auth-client";
import { formatMoney, getBootConfig } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import { AuthPage } from "../AuthPage";
import {
  AnalyticsTab,
  CreativesBrandTab,
  DevelopersCloudTab,
} from "./AnalyticsCreativesDevCloud";
import { useFreshSummaries } from "./fresh-summaries";
import { LedgerPayoutsTab, WorkflowsTab } from "./LedgerAndWorkflows";
import {
  ConsolePathLink,
  CREATE_PROGRAM_TARGET,
  OverviewTab,
  ProgramsTab,
  reviewQueueCounts,
  reviewQueueQueryKey,
  useConsoleGoTo,
  type ConsoleLinkExtras,
  type ProgramItem,
  type ReviewQueueResponse,
} from "./OverviewAndPrograms";
import { ConversionsTab, PartnersTab } from "./PartnersAndConversions";
import {
  buildSignupLink,
  ConsoleLink,
  CreateProgramFirst,
  useConsoleNavigation,
  useCopyText,
} from "./ConsoleShared";
import {
  OSS_CONSOLE_NAV_ORDER,
  OSS_CONSOLE_SECTION_META,
  OSS_CONSOLE_SECTIONS,
  type ConsoleSection,
  type ConsoleTarget,
} from "../../route-constants";

/** Sections that only make sense once a program exists. */
const PROGRAM_SCOPED_SECTIONS: readonly ConsoleSection[] = [
  "partners",
  "conversions",
  "customers",
  "ledger",
  "workflows",
  "analytics",
  "creatives",
];

const NAV_ICONS: Record<
  ConsoleSection,
  React.ComponentType<{ size?: number }>
> = {
  overview: LayoutDashboard,
  programs: Layers,
  partners: Users,
  conversions: ShieldAlert,
  customers: RouteIcon,
  ledger: Wallet,
  workflows: Cpu,
  analytics: BarChart3,
  creatives: Palette,
  developers: Settings,
};

/** Sidebar order, slugs and labels come from `OSS_CONSOLE_SECTION_META` / `OSS_CONSOLE_NAV_ORDER` (route-constants). */
const NAV_ITEMS = OSS_CONSOLE_NAV_ORDER.map((id) => ({
  id,
  labelKey: OSS_CONSOLE_SECTION_META[id].labelKey,
  label: OSS_CONSOLE_SECTION_META[id].label,
  group: OSS_CONSOLE_SECTION_META[id].group,
  icon: NAV_ICONS[id],
}));

export function ConsolePage() {
  const boot = getBootConfig();
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { isLocked, runLocked } = useActionLock();
  const routeSearch = useSearch({ strict: false }) as {
    program?: string;
    env?: "live" | "test";
  };

  // The page is the path (`/app/payouts`, `/app/partners/aff_1`); see route-constants.ts.
  const { route, goToSection } = useConsoleNavigation();
  const goToTarget = useConsoleGoTo();
  const section: ConsoleSection = route.section;
  /** Plain sidebar / page label for a section. */
  const sectionLabel = (id: ConsoleSection) =>
    t(
      OSS_CONSOLE_SECTION_META[id].labelKey,
      undefined,
      OSS_CONSOLE_SECTION_META[id].label,
    );
  const [envMode, setEnvMode] = useState<"live" | "test">(
    routeSearch.env === "test" ? "test" : getApiContext().envMode || "live",
  );
  const [selectedProgramId, setSelectedProgramId] = useState<string>(
    routeSearch.program ?? "",
  );
  const [toast, setToast] = useState<{
    msg: string;
    kind: "info" | "error";
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [cmdkQuery, setCmdkQuery] = useState("");
  const [cmdkIdx, setCmdkIdx] = useState(0);
  const cmdkInputRef = useRef<HTMLInputElement | null>(null);
  const cmdkListRef = useRef<HTMLDivElement | null>(null);
  // A new callback for each page, so the phone menu scrolls to the open page's tab every time.
  const mobileNavRef = useCallback((nav: HTMLElement | null) => centerActiveTab(nav), [section]);
  const cmdkTriggerRef = useRef<HTMLButtonElement | null>(null);
  /** Where focus was before ⌘K opened, so closing the palette puts it back. */
  const cmdkReturnFocusRef = useRef<HTMLElement | null>(null);
  const cmdkWasOpenRef = useRef(false);

  useEffect(() => {
    const targetEnv: "live" | "test" =
      routeSearch.env === "test" ? "test" : "live";
    if (routeSearch.env !== undefined && targetEnv !== envMode) {
      setEnvMode(targetEnv);
    }
    if (routeSearch.program && routeSearch.program !== selectedProgramId) {
      setSelectedProgramId(routeSearch.program);
    }
  }, [routeSearch.env, routeSearch.program]);

  // Global `⌘K` / `Ctrl+K` Command Palette & `Escape` handler (`FE-22`, `4.3`)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          active !== document.body &&
          !active.closest(".of-cmdk-dialog")
        ) {
          cmdkReturnFocusRef.current = active;
        }
        setCmdkOpen((prev) => !prev);
        setCmdkQuery("");
        setCmdkIdx(0);
        return;
      }
      if (e.key === "Escape" && cmdkOpen) {
        e.preventDefault();
        setCmdkOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cmdkOpen]);

  useEffect(() => {
    if (cmdkOpen) {
      cmdkWasOpenRef.current = true;
      const timer = setTimeout(() => cmdkInputRef.current?.focus(), 10);
      return () => clearTimeout(timer);
    }
    // Closing the palette puts focus back where it was (or on the ⌘K button).
    if (!cmdkWasOpenRef.current) return;
    cmdkWasOpenRef.current = false;
    const target = cmdkReturnFocusRef.current;
    cmdkReturnFocusRef.current = null;
    if (target?.isConnected) target.focus();
    else cmdkTriggerRef.current?.focus();
    return undefined;
  }, [cmdkOpen]);

  // Keep the highlighted result visible while arrowing through a long list.
  useEffect(() => {
    if (!cmdkOpen) return;
    cmdkListRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [cmdkOpen, cmdkIdx]);

  /** Page changes push a history entry so Back/Forward move between pages. */
  function selectSection(nextSection: ConsoleSection) {
    goToSection(nextSection);
  }

  function notify(msg: string, kind: "info" | "error" = "info") {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ msg, kind });
    // Errors stay longer so they can be read.
    toastTimerRef.current = setTimeout(
      () => setToast(null),
      kind === "error" ? 7000 : 3600,
    );
  }
  const copyText = useCopyText(notify);

  function switchEnv(next: "live" | "test") {
    if (next === envMode) return;
    setEnvMode(next);
    setApiContext({ envMode: next });
    void navigate({
      to: ".",
      search: (prev) => ({
        ...prev,
        env: next === "live" ? undefined : next,
      }),
      replace: true,
    });
    qc.invalidateQueries();
    notify(
      t("common.switchedEnv", {
        mode: next === "live" ? t("common.live") : t("common.sandbox"),
      }),
    );
  }

  function navigateToSection(sec: string) {
    const valid = asEnumValue(sec, OSS_CONSOLE_SECTIONS);
    if (valid) selectSection(valid);
  }

  const ossAuthQuery = useQuery({
    queryKey: ["oss-auth-status"],
    queryFn: () =>
      apiFetch<{
        setupRequired: boolean;
        authenticated: boolean;
        actor: { actorType: string; email?: string; role: string } | null;
      }>("/auth/status"),
  });

  const rbac = useWorkspaceRbac(ossAuthQuery.data?.actor?.role ?? "owner");

  // Synchronously align API context before child tab queries execute
  setApiContext({ orgId: "org_default", envMode });

  useEffect(() => {
    setApiContext({ orgId: "org_default", envMode });
  }, [envMode]);

  const isAuthReady =
    !ossAuthQuery.isLoading && Boolean(ossAuthQuery.data?.authenticated);

  const programsQuery = useQuery({
    queryKey: ["programs", "org_default", envMode],
    enabled: isAuthReady && rbac.canReadPrograms,
    queryFn: () => apiFetch<{ data: ProgramItem[] }>("/v1/programs"),
  });

  const programs = programsQuery.data?.data ?? [];
  const selectedProgram =
    programs.find(
      (p) => p.id === selectedProgramId || p.slug === selectedProgramId,
    ) ??
    programs[0] ??
    null;

  useFreshSummaries();
  // Same query (and cache) as Home's "Needs attention" row.
  const reviewQueueQuery = useQuery({
    queryKey: reviewQueueQueryKey("org_default", envMode, selectedProgram?.id),
    enabled:
      isAuthReady && Boolean(selectedProgram?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<ReviewQueueResponse>(
        `/v1/review-queue?programId=${encodeURIComponent(selectedProgram!.id)}`,
      ),
  });

  const visibleNavItems = useMemo(
    () =>
      NAV_ITEMS.filter((item) =>
        item.id === "ledger" ? rbac.canReadLedger : true,
      ),
    [rbac.canReadLedger],
  );

  // One title per page so tabs, history and bookmarks are distinguishable.
  useEffect(() => {
    if (typeof document === "undefined" || !ossAuthQuery.data?.authenticated)
      return;
    document.title = `${sectionLabel(section)} — ${boot.brandName}`;
  }, [section, boot.brandName, ossAuthQuery.data?.authenticated, t]);

  useEffect(() => {
    if (!selectedProgramId && programs[0]?.id) {
      setSelectedProgramId(programs[0].id);
    }
  }, [programs, selectedProgramId]);

  const roleLabel = useMemo(() => {
    switch (rbac.role) {
      case "owner":
        return t("ux.roleOwner");
      case "admin":
        return t("ux.roleAdmin");
      case "partner_manager":
        return t("ux.rolePartnerManager");
      case "finance":
        return t("ux.roleFinance");
      case "developer":
        return t("ux.roleDeveloper");
      case "viewer":
      default:
        return t("ux.roleViewer");
    }
  }, [rbac.role, t]);

  const roleScopeDetails = useMemo(() => {
    switch (rbac.role) {
      case "admin":
        return t(
          "console.roleScopeAdmin",
          undefined,
          "You can change programs, partners, promo codes, orders, payouts, team members and API keys.",
        );
      case "partner_manager":
        return t(
          "console.roleScopePartnerManager",
          undefined,
          "You can manage partners, tiers, promo codes, order reviews and the media kit. Programs and payouts are view-only.",
        );
      case "finance":
        return t(
          "console.roleScopeFinance",
          undefined,
          "You can pay partners, approve cash-out requests, grant bonuses, write off refund balances and review tax forms. Programs and order reviews are view-only.",
        );
      case "developer":
        return t(
          "console.roleScopeDeveloper",
          undefined,
          "You can manage orders, API keys, billing connections, webhooks and backups.",
        );
      case "viewer":
        return t("ux.readOnlyRoleBadge");
      default:
        return "";
    }
  }, [rbac.role, t]);

  const navBadgeCounts = useMemo(() => {
    if (!reviewQueueQuery.data)
      return {} as Partial<Record<ConsoleSection, number>>;
    const c = reviewQueueCounts(reviewQueueQuery.data);
    return {
      partners: c.applications + c.deliverables + c.deals,
      conversions: c.ordersToReview,
      ledger: rbac.canReadLedger ? c.payoutRequests + c.failedPayouts + c.openPayoutRuns : 0,
    };
  }, [reviewQueueQuery.data, rbac.canReadLedger]);

  const found = useWorkspaceSearch({
    open: cmdkOpen,
    query: cmdkQuery,
    scope: envMode,
    apiFetch,
    formatMoney,
    showProgram: programs.length > 1,
    t,
  });
  const cmdkItems = useMemo(() => {
    const q = cmdkQuery.trim().toLowerCase();
    type Entry = {
      id: string;
      label: string;
      hint: string;
      keywords: string;
      action: () => void;
      link?: { to: ConsoleTarget } & ConsoleLinkExtras;
    };
    const hintPage = t("shell.cmdkHintPage", undefined, "Page");
    const hintCreate = t("shell.cmdkHintCreate", undefined, "Create");
    const page = (
      id: string,
      label: string,
      to: ConsoleTarget,
      keywords: string,
      extra?: ConsoleLinkExtras,
      hint = hintPage,
    ): Entry => ({
      id,
      label,
      hint,
      keywords,
      action: () => goToTarget(to, extra),
      link: { to, ...extra },
    });
    // `link` items render as real links (open in a new tab works); Enter runs `action`.
    const entries: Entry[] = [
      ...(rbac.canWritePrograms
        ? [
            page(
              "act-create-program",
              t("console.createProgram"),
              CREATE_PROGRAM_TARGET.to,
              "create new program commission reward",
              { hash: CREATE_PROGRAM_TARGET.hash },
              hintCreate,
            ),
          ]
        : []),
      ...(rbac.canWriteAffiliates
        ? [
            page(
              "act-invite-partner",
              t("shell.cmdkInvitePartner", undefined, "Invite partner"),
              { section: "partners" },
              "invite add new partner affiliate creator",
              { hash: "invite" },
              hintCreate,
            ),
          ]
        : []),
      ...(rbac.canWriteCoupons
        ? [
            page(
              "act-create-code",
              t("shell.cmdkCreatePromoCode", undefined, "Create promo code"),
              { section: "partners", partnersView: "codes" },
              "create new promo code coupon discount",
              { hash: "create" },
              hintCreate,
            ),
          ]
        : []),
      ...(rbac.canWriteConversions
        ? [
            page(
              "act-test-order",
              t("shell.cmdkRecordTestOrder", undefined, "Record test order"),
              { section: "conversions" },
              "record test order sale conversion sandbox",
              { search: { env: "test" } },
              hintCreate,
            ),
          ]
        : []),
      ...visibleNavItems.map((item) =>
        page(
          `nav-${item.id}`,
          t(
            "console.cmdkGoTo",
            { section: sectionLabel(item.id) },
            "Go to {{section}}",
          ),
          { section: item.id },
          `${item.id} ${OSS_CONSOLE_SECTION_META[item.id].slug} ${sectionLabel(item.id)}`,
        ),
      ),
      page(
        "nav-partner-codes",
        t("shell.cmdkPromoCodes", undefined, "Partners: Promo codes"),
        { section: "partners", partnersView: "codes" },
        "promo codes coupons",
      ),
      page(
        "nav-partner-briefs",
        t("shell.cmdkBriefs", undefined, "Partners: Briefs"),
        { section: "partners", partnersView: "campaigns" },
        "briefs campaigns creators content",
      ),
      page(
        "nav-partner-bonuses",
        t("shell.cmdkBonuses", undefined, "Partners: Bonuses and deals"),
        { section: "partners", partnersView: "vip" },
        "bonuses deals vip",
      ),
      page(
        "nav-partner-pending",
        t(
          "shell.cmdkApplications",
          undefined,
          "Partners: Applications to review",
        ),
        { section: "partners" },
        "pending applications approve review",
        { search: { status: "pending" } },
      ),
      ...(rbac.canReadConversions
        ? [
            page(
              "nav-orders-flagged",
              t("shell.cmdkOrdersToReview", undefined, "Orders: To review"),
              { section: "conversions" },
              "flagged fraud review orders",
              { search: { status: "flagged_hold" } },
            ),
          ]
        : []),
      page(
        "nav-settings-api",
        t(
          "shell.cmdkSettingsApi",
          undefined,
          "Settings: API keys and webhooks",
        ),
        { section: "developers", settingsSub: "api" },
        "api keys webhooks developers billing connections",
      ),
      page(
        "nav-settings-team",
        t("shell.cmdkSettingsTeam", undefined, "Settings: Team"),
        { section: "developers", settingsSub: "team" },
        "team members invite roles",
      ),
      page(
        "nav-settings-migration",
        t(
          "shell.cmdkSettingsImport",
          undefined,
          "Settings: Import from another tool",
        ),
        { section: "developers", settingsSub: "migration" },
        "import migrate rewardful tapfiliate partnerstack",
      ),
      page(
        "nav-settings-ai",
        t("shell.cmdkSettingsAi", undefined, "Settings: AI assistants"),
        { section: "developers", settingsSub: "ai" },
        "ai mcp claude agent",
      ),
      ...programs
        .filter((p) => programs.length > 1 && p.id !== selectedProgram?.id)
        .map((p) => ({
          id: `prog-${p.id}`,
          label: t(
            "shell.cmdkSwitchProgram",
            { name: p.name },
            "Switch to program: {{name}}",
          ),
          hint: p.currency,
          keywords: `program switch ${p.slug}`,
          action: () => {
            setSelectedProgramId(p.id);
            void navigate({
              to: ".",
              search: (prev) => ({ ...prev, program: p.id }),
              replace: true,
            });
          },
        })),
      {
        id: "act-toggle-env",
        label:
          envMode === "live"
            ? t("console.cmdkSwitchToTest", undefined, "Switch to test mode")
            : t("console.cmdkSwitchToLive", undefined, "Switch to live mode"),
        hint: t("console.cmdkHintAction", undefined, "Action"),
        keywords: "sandbox test live environment toggle",
        action: () => switchEnv(envMode === "live" ? "test" : "live"),
      },
    ];
    if (!q) return entries;
    return [
      ...entries.filter(
        (it) =>
          it.label.toLowerCase().includes(q) ||
          it.keywords.toLowerCase().includes(q) ||
          it.hint.toLowerCase().includes(q),
      ),
      // Partners and orders of every program; opening one switches to its program.
      ...found.hits.map((h) =>
        page(
          h.id,
          h.label,
          h.kind === "partner"
            ? { section: "partners", partnerId: h.target }
            : { section: "conversions" },
          "",
          {
            search: {
              program: h.programId,
              ...(h.kind === "order" ? { order: h.target } : {}),
            },
          },
          h.hint,
        ),
      ),
    ];
  }, [
    cmdkQuery,
    found.hits.map((h) => h.id).join(),
    visibleNavItems,
    programs,
    selectedProgram?.id,
    envMode,
    rbac,
    t,
    section,
  ]);

  if (!ossAuthQuery.isLoading && !ossAuthQuery.data?.authenticated) {
    return (
      <AuthPage
        defaultMode={ossAuthQuery.data?.setupRequired ? "signup" : "login"}
      />
    );
  }

  return (
    <div className="of-shell">
      <aside className="of-sidebar">
        <div className="of-brand">
          <OpenFiliateMark size={30} />
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {boot.brandName}
          </span>
        </div>

        <nav
          className="of-nav-group"
          aria-label={t("shell.mainNavAria", undefined, "Main")}
        >
          {visibleNavItems
            .filter((item) => item.group === "main")
            .map((item) => {
              const Icon = item.icon;
              const badge = navBadgeCounts[item.id] ?? 0;
              return (
                <ConsoleLink
                  key={item.id}
                  to={{ section: item.id }}
                  active={section === item.id}
                  data-console-nav={item.id}
                  className={`of-nav-item ${section === item.id ? "active" : ""}`}
                >
                  <Icon size={15} />
                  <span style={{ flex: 1 }}>{sectionLabel(item.id)}</span>
                  {badge > 0 && (
                    <span
                      className="of-badge of-badge-brand"
                      style={{ fontSize: 10.5, padding: "1px 7px" }}
                      aria-label={t(
                        "shell.navBadgeAria",
                        { count: badge },
                        "{{count}} to review",
                      )}
                    >
                      {badge}
                    </span>
                  )}
                </ConsoleLink>
              );
            })}
        </nav>

        <nav
          className="of-nav-group"
          style={{ marginTop: "auto" }}
          aria-labelledby="of-nav-more-label"
        >
          <div className="of-hp-nav-divider" id="of-nav-more-label">
            {t("shell.navMore", undefined, "Settings & more")}
          </div>
          {visibleNavItems
            .filter((item) => item.group === "more")
            .map((item) => {
              const Icon = item.icon;
              return (
                <ConsoleLink
                  key={item.id}
                  to={{ section: item.id }}
                  active={section === item.id}
                  data-console-nav={item.id}
                  className={`of-nav-item ${section === item.id ? "active" : ""}`}
                >
                  <Icon size={15} />
                  <span>{sectionLabel(item.id)}</span>
                </ConsoleLink>
              );
            })}
          <Link
            to="/portal"
            search={
              selectedProgram?.slug
                ? { program: selectedProgram.slug }
                : undefined
            }
            className="of-nav-item"
          >
            <Globe size={15} />
            <span style={{ flex: 1 }}>
              {t("shell.partnerPortal", undefined, "Partner portal")}
            </span>
            <ExternalLink size={12} aria-hidden="true" />
          </Link>
          <Link to="/docs" className="of-nav-item">
            <BookOpen size={15} />
            <span>{t("shell.helpGuides", undefined, "Help & guides")}</span>
          </Link>
        </nav>
      </aside>

      <div className="of-main">
        <header className="of-topbar">
          <div className="of-row">
            {programs.length > 1 && (
              <select
                className="of-select"
                style={{ width: "auto", minWidth: 200 }}
                aria-label={t(
                  "console.programSwitcherLabel",
                  undefined,
                  "Current program",
                )}
                value={selectedProgram?.id ?? ""}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedProgramId(nextId);
                  void navigate({
                    to: ".",
                    search: (prev) => ({
                      ...prev,
                      program: nextId || undefined,
                    }),
                    replace: true,
                  });
                }}
              >
                {programsQuery.isLoading ? (
                  <option value="">{t("common.loading")}</option>
                ) : programsQuery.isError ? (
                  <option value="">
                    {t(
                      "console.programsLoadFailed",
                      undefined,
                      "Couldn't load programs",
                    )}
                  </option>
                ) : programs.length === 0 ? (
                  <option value="">{t("common.noProgramsYet")}</option>
                ) : (
                  programs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {t("common.programPrefix")}: {p.name}
                    </option>
                  ))
                )}
              </select>
            )}

            <button
              type="button"
              className={`of-btn of-btn-sm ${envMode === "test" ? "of-btn-danger" : ""}`}
              aria-label={
                envMode === "live"
                  ? t(
                      "console.envLiveSwitchLabel",
                      undefined,
                      "Live mode. Switch to test mode",
                    )
                  : t(
                      "console.envTestSwitchLabel",
                      undefined,
                      "Test mode. Switch to live mode",
                    )
              }
              onClick={() => switchEnv(envMode === "live" ? "test" : "live")}
            >
              <Radio
                size={12}
                color={envMode === "live" ? "#5b6f00" : "#b91c1c"}
                aria-hidden="true"
              />
              {envMode === "live" ? t("common.live") : t("common.sandbox")}
            </button>

            <button
              ref={cmdkTriggerRef}
              type="button"
              className="of-btn of-btn-sm of-hide-xs"
              aria-label={t(
                "console.openCommandPalette",
                undefined,
                "Open quick search",
              )}
              aria-keyshortcuts="Meta+K Control+K"
              onClick={(e) => {
                cmdkReturnFocusRef.current = e.currentTarget;
                setCmdkOpen(true);
                setCmdkQuery("");
                setCmdkIdx(0);
              }}
            >
              <Search size={12} /> <span className="of-kbd">⌘K</span>
            </button>

            {selectedProgram && (
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() => {
                  void copyText(
                    buildSignupLink(selectedProgram.id),
                    t("console.copiedSignupUrl", {
                      name: selectedProgram.name,
                    }),
                  );
                }}
              >
                <Globe size={12} color="#5b6f00" />{" "}
                {t("console.copySignupLink")}
              </button>
            )}
          </div>

          <div className="of-row">
            <LanguageSwitcher compact />
            <span
              className="of-badge of-badge-brand"
              data-testid="console-role-badge"
            >
              {t(
                "console.selfHostedBadge",
                { role: roleLabel },
                "Self-hosted · {{role}}",
              )}
            </span>
            {ossAuthQuery.data?.actor?.email && (
              <span className="of-muted of-hide-xs" style={{ fontSize: 12.5 }}>
                {ossAuthQuery.data.actor.email}
              </span>
            )}
            <Link to="/app/account/security" className="of-btn of-btn-sm" data-testid="console-account-security">
              {t("security.accountMenuLink", undefined, "Security")}
            </Link>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={isLocked("console-signout")}
              onClick={() =>
                void runLocked("console-signout", async () => {
                  await clearStoredAuthState("merchant");
                  setApiContext({
                    bearerToken: "",
                    orgId: "org_default",
                    envMode: "live",
                  });
                  qc.clear();
                  await navigate({ to: "/auth/login" });
                })
              }
            >
              <LogOut size={13} /> {t("common.signOut")}
            </button>
          </div>
        </header>

        {envMode === "test" && (
          <div
            role="status"
            data-testid="test-mode-banner"
            className="of-hp-test-banner"
          >
            <span className="of-hp-test-pill">
              {t("shell.testPill", undefined, "Test mode")}
            </span>
            <span>
              {t(
                "shell.testBannerBody",
                undefined,
                "You're looking at test data. Orders and payouts here are pretend: nobody is charged or paid.",
              )}
            </span>
            <button
              type="button"
              className="of-btn of-btn-sm"
              onClick={() => switchEnv("live")}
            >
              {t("shell.backToLive", undefined, "Back to live data")}
            </button>
          </div>
        )}

        <nav
          ref={mobileNavRef}
          className="of-tabs of-mobile-nav-strip"
          aria-label={t("shell.mainNavAria", undefined, "Main")}
          style={{ padding: "8px 16px", background: "var(--surface)" }}
        >
          {visibleNavItems.map((item) => (
            <ConsoleLink
              key={item.id}
              to={{ section: item.id }}
              active={section === item.id}
              className={`of-tab ${section === item.id ? "active" : ""}`}
            >
              {sectionLabel(item.id)}
            </ConsoleLink>
          ))}
          {/* The sidebar is hidden on phones: keep its two extra links reachable here too. */}
          <Link
            to="/portal"
            search={
              selectedProgram?.slug
                ? { program: selectedProgram.slug }
                : undefined
            }
            className="of-tab"
          >
            {t("shell.partnerPortal", undefined, "Partner portal")}
          </Link>
          <Link to="/docs" className="of-tab">
            {t("shell.helpGuides", undefined, "Help & guides")}
          </Link>
        </nav>

        <main className="of-content" id="main">
          {!ossAuthQuery.isLoading && !rbac.isOwner && (
            <div
              className="of-card of-row"
              data-testid="role-scope-banner"
              style={{
                marginBottom: 18,
                padding: "12px 18px",
                justifyContent: "space-between",
                background: rbac.isReadOnlyViewer
                  ? "var(--surface-2)"
                  : "var(--brand-tint)",
                borderColor: rbac.isReadOnlyViewer
                  ? "var(--border-strong)"
                  : "var(--ok-border)",
              }}
            >
              <div className="of-row" style={{ gap: 10 }}>
                <Shield size={15} color="#5b6f00" />
                <span style={{ fontSize: 13 }}>
                  <strong>
                    {t("ux.roleScopeBanner", { role: roleLabel })}
                  </strong>{" "}
                  <span className="of-muted">{roleScopeDetails}</span>
                </span>
              </div>
              {rbac.isReadOnlyViewer && (
                <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>
              )}
            </div>
          )}

          {ossAuthQuery.isLoading ||
          (PROGRAM_SCOPED_SECTIONS.includes(section) &&
            programsQuery.isLoading) ? (
            <div className="of-card" role="status">
              <span className="of-muted">{t("common.loading")}</span>
            </div>
          ) : PROGRAM_SCOPED_SECTIONS.includes(section) &&
            programsQuery.isError ? (
            <div
              className="of-card of-row"
              role="alert"
              style={{ justifyContent: "space-between", gap: 10 }}
            >
              <span style={{ color: "var(--err)" }}>
                {t(
                  "console.programsLoadFailed",
                  undefined,
                  "Couldn't load programs",
                )}
                {programsQuery.error instanceof Error
                  ? `: ${programsQuery.error.message}`
                  : ""}
              </span>
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() => void programsQuery.refetch()}
              >
                {t("console.tryAgain", undefined, "Try again")}
              </button>
            </div>
          ) : PROGRAM_SCOPED_SECTIONS.includes(section) &&
            !selectedProgram &&
            rbac.canReadPrograms ? (
            <>
              <header
                className="of-hp-pagehead"
                data-testid="console-page-header"
              >
                <h1>{sectionLabel(section)}</h1>
                <p>
                  {t(
                    OSS_CONSOLE_SECTION_META[section].descriptionKey,
                    undefined,
                    OSS_CONSOLE_SECTION_META[section].description,
                  )}
                </p>
              </header>
              <CreateProgramFirst
                canCreate={rbac.canWritePrograms}
                onCreateProgram={
                  rbac.canWritePrograms
                    ? () =>
                        goToTarget(CREATE_PROGRAM_TARGET.to, {
                          hash: CREATE_PROGRAM_TARGET.hash,
                        })
                    : undefined
                }
              />
            </>
          ) : (
            <>
              <header
                className="of-hp-pagehead"
                data-testid="console-page-header"
              >
                <h1>{sectionLabel(section)}</h1>
                <p>
                  {t(
                    OSS_CONSOLE_SECTION_META[section].descriptionKey,
                    undefined,
                    OSS_CONSOLE_SECTION_META[section].description,
                  )}
                </p>
              </header>
              {section === "overview" && (
                <OverviewTab
                  program={selectedProgram}
                  userRole={rbac.role}
                  programsLoading={programsQuery.isLoading}
                  envMode={envMode}
                  notify={notify}
                />
              )}
              {section === "programs" && (
                <ProgramsTab
                  programs={programs}
                  selectedProgram={selectedProgram}
                  programsLoading={programsQuery.isLoading}
                  programsError={programsQuery.isError}
                  onRetryPrograms={() => void programsQuery.refetch()}
                  userRole={rbac.role}
                  onSelectProgram={(id) => {
                    setSelectedProgramId(id);
                    void navigate({
                      to: ".",
                      search: (prev) => ({ ...prev, program: id || undefined }),
                      replace: true,
                    });
                  }}
                  notify={notify}
                />
              )}
              {section === "partners" && (
                <>
                  <UnreadPartnerMessages
                    t={t}
                    apiFetch={(path, init) => apiFetch(path, init)}
                    programId={selectedProgram?.id}
                    renderPartnerLink={(affiliateId, label) => (
                      <ConsoleLink
                        to={{
                          section: "partners",
                          partnerId: affiliateId,
                          partnerTab: "messages",
                        }}
                        className="of-badge"
                      >
                        {label}
                      </ConsoleLink>
                    )}
                  />
                </>
              )}
              {section === "partners" && (
                <PartnersTab
                  program={selectedProgram}
                  userRole={rbac.role}
                  notify={notify}
                  onNavigate={navigateToSection}
                />
              )}
              {section === "partners" && selectedProgram && (
                <ContestsPanel
                  t={t}
                  apiFetch={(path, init) => apiFetch(path, init)}
                  programId={selectedProgram.id}
                  canWrite={rbac.canWriteAffiliates}
                  notify={notify}
                  renderPartnerLink={(affiliateId, label) => (
                    <ConsoleLink
                      to={{
                        section: "partners",
                        partnerId: affiliateId,
                        partnerTab: "payouts",
                      }}
                    >
                      {label}
                    </ConsoleLink>
                  )}
                />
              )}
              {section === "conversions" && (
                <ConversionsTab
                  program={selectedProgram}
                  userRole={rbac.role}
                  notify={notify}
                  envMode={envMode}
                  onSwitchEnv={switchEnv}
                  onNavigate={navigateToSection}
                />
              )}
              {section === "customers" && (
                <CustomersPanel
                  t={t}
                  apiFetch={(path, init) => apiFetch(path, init)}
                  programId={selectedProgram?.id}
                  formatMoney={(minor, cur) => formatMoney(minor, cur ?? selectedProgram?.currency ?? "USD")}
                  locale={locale}
                  selectedCustomerId={route.customerId ?? null}
                  onSelectCustomer={(id) => goToTarget(id ? { section: "customers", customerId: id } : { section: "customers" })}
                  onOpenPartner={(affiliateId) => goToTarget({ section: "partners", partnerId: affiliateId })}
                  canEditRetention={rbac.canWritePrograms}
                  onProgramChanged={() => void qc.invalidateQueries({ queryKey: ["programs"] })}
                  notify={notify}
                />
              )}
              {section === "ledger" && (
                <LedgerPayoutsTab
                  program={selectedProgram}
                  userRole={rbac.role}
                  notify={notify}
                  onNavigate={navigateToSection}
                />
              )}
              {section === "workflows" && (
                <WorkflowsTab
                  program={selectedProgram}
                  userRole={rbac.role}
                  notify={notify}
                  onNavigate={navigateToSection}
                />
              )}
              {section === "analytics" && (
                <AnalyticsTab
                  program={selectedProgram}
                  userRole={rbac.role}
                  onNavigate={navigateToSection}
                />
              )}
              {section === "creatives" && (
                <CreativesBrandTab
                  program={selectedProgram}
                  userRole={rbac.role}
                  notify={notify}
                  onNavigate={navigateToSection}
                />
              )}
              {section === "developers" && (
                <DevelopersCloudTab
                  program={selectedProgram}
                  programCount={programs.length}
                  userRole={rbac.role}
                  actorEmail={ossAuthQuery.data?.actor?.email}
                  notify={notify}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Accessible ⌘K Command Palette (`FE-22`) */}
      {cmdkOpen && (
        <div
          className="of-cmdk-backdrop"
          role="presentation"
          onClick={() => setCmdkOpen(false)}
        >
          <div
            className="of-cmdk-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t(
              "console.commandPaletteLabel",
              undefined,
              "Quick search",
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={cmdkInputRef}
              className="of-cmdk-input"
              placeholder={t(
                "shell.cmdkPlaceholderAll",
                undefined,
                "Find a partner, order or page…",
              )}
              aria-label={t(
                "console.commandPaletteLabel",
                undefined,
                "Quick search",
              )}
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls="of-cmdk-list"
              aria-activedescendant={
                cmdkItems[cmdkIdx] ? `of-cmdk-${cmdkItems[cmdkIdx]!.id}` : undefined
              }
              value={cmdkQuery}
              onChange={(e) => {
                setCmdkQuery(e.target.value);
                setCmdkIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setCmdkIdx((i) =>
                    Math.min(Math.max(0, cmdkItems.length - 1), i + 1),
                  );
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setCmdkIdx((i) => Math.max(0, i - 1));
                } else if (e.key === "Enter" && cmdkItems[cmdkIdx]) {
                  e.preventDefault();
                  cmdkItems[cmdkIdx]!.action();
                  setCmdkOpen(false);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setCmdkOpen(false);
                }
              }}
            />
            <div
              ref={cmdkListRef}
              className="of-cmdk-list"
              id="of-cmdk-list"
              role="listbox"
            >
              {cmdkItems.length === 0 && (
                <p
                  className="of-muted"
                  style={{ margin: 0, padding: "10px 12px", fontSize: 13 }}
                >
                  {found.searching
                    ? t("shell.cmdkSearching", undefined, "Searching…")
                    : t(
                        "shell.cmdkNoResults",
                        undefined,
                        "Nothing matches. Try a page name like “Payouts”.",
                      )}
                </p>
              )}
              {cmdkItems.map((it, idx) =>
                it.link ? (
                  <ConsolePathLink
                    key={it.id}
                    id={`of-cmdk-${it.id}`}
                    to={it.link.to}
                    search={it.link.search}
                    hash={it.link.hash}
                    role="option"
                    aria-selected={idx === cmdkIdx}
                    tabIndex={-1}
                    className={`of-cmdk-item ${idx === cmdkIdx ? "active" : ""}`}
                    onMouseEnter={() => setCmdkIdx(idx)}
                    onClick={() => setCmdkOpen(false)}
                  >
                    <span>{it.label}</span>
                    <span className="of-badge" style={{ fontSize: 10.5 }}>
                      {it.hint}
                    </span>
                  </ConsolePathLink>
                ) : (
                  <button
                    key={it.id}
                    id={`of-cmdk-${it.id}`}
                    type="button"
                    role="option"
                    aria-selected={idx === cmdkIdx}
                    tabIndex={-1}
                    className={`of-cmdk-item ${idx === cmdkIdx ? "active" : ""}`}
                    onMouseEnter={() => setCmdkIdx(idx)}
                    onClick={() => {
                      it.action();
                      setCmdkOpen(false);
                    }}
                  >
                    <span>{it.label}</span>
                    <span className="of-badge" style={{ fontSize: 10.5 }}>
                      {it.hint}
                    </span>
                  </button>
                ),
              )}
            </div>
          </div>
        </div>
      )}

      {/* Live regions stay mounted (screen readers miss regions inserted with their text); only the text changes. */}
      <div
        className={toast && toast.kind !== "error" ? "of-toast" : "of-sr-only"}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {toast && toast.kind !== "error" ? toast.msg : ""}
      </div>
      <div
        className={toast?.kind === "error" ? "of-toast of-toast-error" : "of-sr-only"}
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
      >
        {toast?.kind === "error" ? toast.msg : ""}
      </div>
    </div>
  );
}
