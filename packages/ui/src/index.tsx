export interface PortalRenderOptions {
  mode?: "oss_self_host" | string;
  apiBaseUrl: string;
  brandName?: string;
  primaryColorHex?: string;
  hidePoweredBy?: boolean;
  locale?: string | null;
}

export { sanitizeCustomCssSafe, portalSsoSwitchesAccount, signInLongExpired } from "@openfiliate/core";
/** Rewrites legacy `?program=<slug>` portal URLs to the canonical `?program=<programId>`. */
export { useWorkspaceSearch, type SearchHit } from "./components/workspace-search.js";
export { PendingInvitesList, type PendingInvite } from "./components/PendingInvitesList.js";
export { PartnerPayoutsTable, type PartnerPayoutRow } from "./components/PartnerPayoutsTable.js";
export { signupQuestionLabel } from "./components/signup-question-label.js";
export { nextPayoutBlockTexts, portalAccountNotice, requestBlockTexts } from "./components/portal-account-state.js";
export { canonicalProgramSearch, portalLinkOpensSignUp } from "@openfiliate/core";
/** Every currency the server accepts (`packages/core/src/money.ts`), for currency pickers. */
export { CURRENCY_EXPONENTS } from "@openfiliate/core";
export {
  AI_SETUP_BILLING_OPTIONS,
  AI_SETUP_STACK_PRESETS,
  buildAgentFastSetupPrompt,
  buildOpenFiliateOpenApiSpec,
  buildOssSelfHostAgentPrompt,
  DOC_CATEGORIES,
  DOC_GUIDE_IDS,
  DOC_GUIDES_CATALOG,
  getAiSetupStackPreset,
  getDocCategories,
  getDocGuideById,
  getDocsUiLabels,
  getLocalizedDocsCatalog,
  getLocalizedOssDocsCatalog,
  getOssDocCategories,
  getOssDocGuideById,
  getOssEditionUiLabels,
  interpolateDocTokens,
  docTableRowAnchors,
  OPENFILIATE_BADGE_PATHS,
  OPENFILIATE_BARE_PATHS,
  OPENFILIATE_BRAND_TOKENS,
  OPENFILIATE_WEB_MANIFEST,
  OSS_DEPLOY_WORKFLOW_PRESETS,
  OSS_DOC_CATEGORIES,
  OSS_DOC_GUIDE_IDS,
  OSS_DOC_GUIDES_CATALOG,
  PLAYGROUND_ENDPOINT_PRESETS,
  renderDocGuideMarkdown,
  renderLlmsFullTxt,
  renderLlmsTxt,
  renderOpenFiliateFaviconDataUri,
  renderOpenFiliateMarkSvg,
  renderOpenFiliateWordmarkSvg,
  renderOssDocGuideMarkdown,
  renderOssLlmsFullTxt,
  renderOssLlmsTxt,
  resolveDocGuideSlug,
  resolveOssDocGuideSlug,
  searchDocCatalog,
  searchOssDocCatalog,
  type AiSetupBillingId,
  type AiSetupStackId,
  type AiSetupStackPreset,
  type DocCallout,
  type DocCategoryId,
  type DocCodeTab,
  type DocGuideEntry,
  type DocGuideId,
  type DocInterpolationContext,
  type DocSearchHit,
  type DocSection,
  type DocsEdition,
  type DocsUiLabels,
  type DocTable,
  type OpenApiSpecOptions,
  type OpenFiliateMarkVariant,
  type OssDocCategoryId,
  type OssDocGuideEntry,
  type OssDocGuideId,
  type OssEditionUiLabels,
  type PlaygroundEndpointPreset,
} from "@openfiliate/core";
export {
  OpenFiliateMark,
  TenantProgramMark,
  type OpenFiliateMarkProps,
} from "./components/BrandLogo.js";
export {
  getLocaleDirection,
  lookupTranslationPath,
  normalizeLocale,
  type SupportedLocaleCode,
  type TranslationTree,
  interpolateTemplate,
} from "@openfiliate/core/i18n";
export {
  buildRecordsCsv,
  DataTable,
  DataTableDefaultsProvider,
  type DataTableDefaults,
  downloadRecordsCsv,
  escapeCsvCell,
  type CsvExportColumn,
  type DataTableLabels,
  type DataTableProps,
} from "./components/DataTable.js";
export { ProgramChooser, programPageHref, type ProgramChoice } from "./components/ProgramChooser.js";
export { JoinGate, joinGateState, openSignupPreview, type JoinGateState } from "./components/JoinGate.js";
export { readProgramBranding } from "@openfiliate/core";
export { copyToClipboard } from "./components/clipboard.js";
export {
  classifyLifecycleStatusTone,
  createIdempotencyKey,
  CurrencyAmountInput,
  DateRangePickerPill,
  getWorkspaceRbac,
  humanizeStatusLabel,
  setDefaultStatusLabelTranslator,
  ModalDialog,
  normalizeOrgRole,
  PercentBpsInput,
  resolveDateRangeBounds,
  SlideOverDrawer,
  StatusBadge,
  TrendAreaChart,
  useActionLock,
  useWorkspaceRbac,
  WorkspaceAccess,
  type CurrencyAmountInputProps,
  type DateRangePickerPillProps,
  centerActiveTab,
  type DateRangePreset,
  type ModalDialogProps,
  type PercentBpsInputProps,
  type ResolvedDateRangeBounds,
  type SlideOverDrawerProps,
  type StatusBadgeProps,
  type StatusLabelTranslator,
  type StatusTone,
  type TrendAreaChartProps,
  type TrendChartMetric,
  type TrendSeriesPoint,
  type WorkspaceRbacCapabilities,
} from "./components/ConsolePrimitives.js";
export { DocsHubView, type DocsHubViewProps } from "./components/DocsHubView.js";
export {
  MagicLinkConfirmCard,
  MagicLinkRequestForm,
  clearMagicLinkTokenFromLocation,
  readMagicLinkTokenFromLocation,
  type MagicLinkConfirmCardProps,
  type MagicLinkRequestFormProps,
  type MagicLinkTranslate,
} from "./components/MagicLinkPanels.js";
export { QrCodeSvg } from "./components/QrCodeSvg.js";
export { PortalTwoFactorPrompt, PortalTwoFactorSettings } from "./components/PortalTwoFactor.js";
export {
  BrandAccountSecurityPanel,
  BrandTwoFactorSignInStep,
  type BrandSecurityEndpoints,
  type BrandSecurityState,
} from "./components/BrandAccountSecurity.js";
export { MessageThread, type ThreadMessage } from "./components/MessageThread.js";
export { PartnerMessagesPanel, PortalMessagesPanel, PortalUnreadMessagesNotice, UnreadPartnerMessages } from "./components/MessagePanels.js";
export { PortalPostbackSettings, PartnerPostbackStatus } from "./components/PortalPostbackSettings.js";
export { PortalAiAssistantSettings, buildPartnerMcpInstallTargets } from "./components/PortalAiAssistantSettings.js";
export { PortalTeamSettings, PortalTeamMemberBanner, PortalBrandPreviewBanner } from "./components/PortalTeam.js";
export {
  PORTAL_TABPANEL_ID,
  PortalAttributionRulesCard,
  PortalCreditHelpPanel,
  PortalEarningAmount,
  PortalEarningStatus,
  PortalLinkStatsCard,
  describeAttributionRules,
  handlePortalTabListKeyDown,
  isReversedEarningStatus,
  portalEarningStatusReason,
  portalReversalText,
  type EarningReversal,
  portalEarningStatusText,
  portalTabDomId,
  usePortalAttributionRules,
  type PortalAttributionRulesData,
} from "./components/PortalAttribution.js";
export {
  capDaysToMonths,
  CommissionLimitFields,
  CommissionLimitsDisclosure,
  commissionCapBody,
  commissionLimitLabels,
  commissionLimitsBody,
  commissionLimitsError,
  commissionLimitsOf,
  ExactDaysHelp,
  monthsToCapDays,
  NO_COMMISSION_LIMITS,
  withExactDays,
  type CommissionLimitContext,
  type CommissionLimits,
} from "./components/CommissionLimits.js";
export { ContestsPanel, PortalContestsCard } from "./components/Contests.js";
export { PartnerRetainersPanel, PortalRetainersCard } from "./components/Retainers.js";
export { ApplicationScreeningCard } from "./components/ApplicationScreening.js";
export { SignedIdentifyCard } from "./components/SignedIdentifyCard.js";
export { ProgramLanding, LandingPageEditor, type LandingPageData } from "./components/ProgramLanding.js";
export { TrademarkMonitorCard } from "./components/TrademarkMonitor.js";
export {
  DEFAULT_PORTAL_PAYOUT_METHODS,
  blocksPayoutRequest,
  classifyPayoutApproveResult,
  shownPaymentStatus,
  shownRunStatus,
  describePayoutBlock,
  findOpenPayoutRequest,
  portalPayoutStateLabel,
  portalPayoutStateTone,
  isTaxProfileExpired,
  mergePortalPayoutHistory,
  normalizePayoutBlockReason,
  normalizePayoutBlockReasons,
  portalPayoutDisplayState,
  resolvePortalPayoutMethods,
  STRIPE_CONNECT_COUNTRIES,
  stripeConnectCountryOptions,
  summarizePayoutReadiness,
  type MergedPayoutRow,
  type PayoutApproveOutcome,
  type PayoutReadinessRow,
  type PayoutReadinessSummary,
  type PayoutBlockKind,
  type PayoutTranslate,
  type PortalPayoutDisplayState,
  type PortalPayoutItemInput,
  type PortalPayoutRequestInput,
} from "./components/PayoutDisplay.js";
export {
  asEnumValue,
  asOptionalString,
  assignSafeExternalUrl,
  buildHreflangAlternates,
  createTanStackLocaleRewrite,
  DefaultRouteErrorBoundary,
  DefaultRouteNotFound,
  extractLocaleFromPath,
  isNonLocalizableBackendPath,
  localizeHref,
  localizePathname,
  openSafePopup,
  parseInternalHref,
  RouterPendingBar,
  sanitizeInternalRedirectPath,
  syncDocumentHreflangTags,
  toSafeExternalHref,
  type SafeExternalRedirectOptions,
  type SafePopupController,
} from "./components/RouterPrimitives.js";
export { lazyPage, loadFirstPage, routePage, type PreloadablePage } from "./lazy-page.js";
export { createFallbackMemoryRouter, FallbackRouterShell } from "./fallback-router.js";
export { MerchantConsoleView } from "./merchant-console.js";
export { CreatorPortalView } from "./creator-portal.js";
export { CustomersPanel, CustomerJourneyView, ConversionPathsReport, formatJourneyDuration, saleChannelLabel, saleKindLabel } from "./components/CustomerJourney.js";
export { BarList, ColumnChart, SegmentedBar, Legend, ChartStyles, formatRate, wilsonInterval, SMALL_SAMPLE, ROLE_COLORS, CHART_SERIES, type ChartRow } from "./components/Charts.js";
export { FunnelReport, TrackingHealthCard, HistoryLimitNotice, dimensionLabel } from "./components/AnalyticsPanels.js";
export { ClickRetentionCard } from "./components/CustomerJourney.js";
export { ProgramIdentityFields } from "./components/ProgramIdentityFields.js";
export { AppOfferFields, EMPTY_APP_OFFERS, MobileAppFields, type AppOfferValues } from "./components/MobileAppFields.js";
// Partner links to app stores: same rules as the server.
export { appStoreOf, defaultLinkMode, partnerShareUrl, withLinkLabels } from "@openfiliate/core/store-links";
/** Setting up with an AI agent: the agents, how each connects, and the prompt to paste. */
export { buildAgentSetupPrompt, buildAgentSetupTargets, type AgentPromptContext, type AgentSetupTarget } from "@openfiliate/core/agent-setup";
export { PortalCommissionsCard, PORTAL_COMMISSION_FILTERS } from "./components/PortalCommissionsCard.js";
export { taxCountryOptions, taxFormContradictsCountry, taxFormForCountry, type TaxFormType } from "./components/tax-country.js";
export { commissionFactText, creditReasonText } from "./components/order-facts.js";
export { automationProblemText } from "./components/automation-problem.js";
export { activityTime, describeActivity, type ActivityEvent, type ActivityLine } from "./components/activity.js";
export { OpenRunsCard, type OpenPayoutRun } from "./components/OpenRunsCard.js";
export { PeriodChange, percentChange } from "./components/PeriodChange.js";
export { PayProgramsCard, type PayProgramsCardProps } from "./components/PayProgramsCard.js";
export {
  checkProgramRun,
  payPrograms,
  totalsByCurrency,
  type PostPayoutBatch,
  type ProgramReadyToPay,
  type ProgramRunCheck,
  type ProgramRunPreview,
  type ProgramRunResult,
} from "./components/pay-programs.js";
