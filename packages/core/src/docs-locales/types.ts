import type { DocCallout, DocCategoryId, DocGuideId, DocTable } from "../docs-catalog.js";

export interface DocsUiLabels {
  searchPlaceholder: string;
  searchModalPlaceholder: string;
  noSearchResultsPrefix: string;
  envLive: string;
  envSandbox: string;
  customizeKeys: string;
  copyMarkdown: string;
  copiedForLlm: string;
  openInClaude: string;
  openInChatGpt: string;
  /** Prefilled chat prompt; `{{url}}` = this page's Markdown, `{{index}}` = llms.txt. */
  askAiPrompt: string;
  aiSetupButton: string;
  aiSetupTitle: string;
  aiSetupSubtitle: string;
  aiSetupStackLabel: string;
  aiSetupBillingLabel: string;
  aiSetupCopyBtn: string;
  aiSetupCopiedBtn: string;
  aiSetupSkillsCmdBtn: string;
  aiSpecsHeading: string;
  minReadSuffix: string;
  onThisPage: string;
  previous: string;
  next: string;
  helpfulQuestion: string;
  yes: string;
  needsDetail: string;
  thanksFeedback: string;
  calloutBestPractice: string;
  calloutImportant: string;
  calloutSecurity: string;
  calloutArchitecture: string;
  simulatorTitle: string;
  playgroundTitle: string;
  copyBtn: string;
  copiedBtn: string;
}

export interface LocalizedSectionOverlay {
  heading: string;
  paragraphs: string[];
  steps?: string[];
  bullets?: string[];
  table?: DocTable;
}

export interface LocalizedGuideOverlay {
  title: string;
  shortTitle: string;
  summary: string;
  callouts?: Array<Pick<DocCallout, "title" | "body">>;
  sections: Record<string, LocalizedSectionOverlay>;
}

export interface LocalizedDocsPack {
  ui: DocsUiLabels;
  /** Per-file packs may omit newer guides; index.ts merges SPLIT_DOC_OVERLAYS and a test checks coverage. */
  categories: Partial<Record<DocCategoryId, string>>;
  guides: Partial<Record<DocGuideId, LocalizedGuideOverlay>>;
}

export const EN_DOCS_UI_LABELS: DocsUiLabels = {
  searchPlaceholder: "Search guides, SDKs, webhooks & API…",
  searchModalPlaceholder: "Search StoreKit 2, Safari ITP, Stripe, Shopify, W-9, MCP, OpenAPI…",
  noSearchResultsPrefix: "No matching guides found for",
  envLive: "Env: Live",
  envSandbox: "Env: Sandbox",
  customizeKeys: "Customize Keys",
  copyMarkdown: "Copy Markdown",
  copiedForLlm: "Copied for LLM ✓",
  openInClaude: "Open in Claude",
  openInChatGpt: "Open in ChatGPT",
  askAiPrompt: "Read {{url}} and help me with it. Other OpenFiliate docs pages are listed at {{index}}.",
  aiSetupButton: "AI Setup Prompt",
  aiSetupTitle: "1-Click AI Coding Agent Fast Setup",
  aiSetupSubtitle:
    "Select your language/framework and billing provider — copy a complete, guardrail-verified setup prompt for Claude Code, Cursor, Antigravity, Codex, or Windsurf.",
  aiSetupStackLabel: "Tech Stack / Official SDK",
  aiSetupBillingLabel: "Billing / Mobile IAP Provider",
  aiSetupCopyBtn: "Copy Prompt for AI Agent",
  aiSetupCopiedBtn: "Prompt Copied ✓",
  aiSetupSkillsCmdBtn: "Copy npx skills add",
  aiSpecsHeading: "AI & Machine Specs",
  minReadSuffix: "min read",
  onThisPage: "On This Page",
  previous: "Previous",
  next: "Next",
  helpfulQuestion: "Was this integration guide helpful?",
  yes: "Yes",
  needsDetail: "Needs detail",
  thanksFeedback: "Thanks for the feedback!",
  calloutBestPractice: "BEST PRACTICE",
  calloutImportant: "IMPORTANT",
  calloutSecurity: "SECURITY & LEDGER INVARIANT",
  calloutArchitecture: "ARCHITECTURE NOTE",
  simulatorTitle: "Interactive Net-Basis & Double-Entry Commission Simulator",
  playgroundTitle: "Interactive API Playground",
  copyBtn: "Copy",
  copiedBtn: "Copied",
};
