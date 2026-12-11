import React from "react";
import {
  Link,
  useRouter,
  useRouterState,
  type ErrorComponentProps,
  type LocationRewrite,
} from "@tanstack/react-router";
import {
  buildHreflangAlternates,
  extractLocaleFromPath,
  isNonLocalizableBackendPath,
  localizeHref,
  localizePathname,
  normalizeLocale,
  type SupportedLocaleCode,
} from "@openfiliate/core/i18n";
import { AlertTriangle, ArrowLeft, Compass, RefreshCw } from "lucide-react";

export {
  buildHreflangAlternates,
  extractLocaleFromPath,
  isNonLocalizableBackendPath,
  localizeHref,
  localizePathname,
};

/**
 * Creates a TanStack Router `rewrite` pair implementing `localePrefix: "as-needed"` (`defaultLocale = "en"`):
 * - Input: strips any locale prefix (`/ja/docs` -> `/docs`, `/ja` -> `/`) so internal routes stay prefix-free.
 * - Output: leaves default `en` unprefixed (`/docs`, `/`) and prepends `/{locale}` for non-default locales (`/ja/docs`, `/ja`).
 */
export function createTanStackLocaleRewrite(activeLocale?: string | null): LocationRewrite {
  const norm: SupportedLocaleCode = normalizeLocale(activeLocale);
  return {
    input: ({ url }) => {
      const extracted = extractLocaleFromPath(url.pathname);
      if (extracted.locale) {
        const next = new URL(url.href);
        next.pathname = extracted.strippedPath;
        return next;
      }
      return url;
    },
    output: ({ url }) => {
      if (isNonLocalizableBackendPath(url.pathname)) return url;
      const nextPath = localizePathname(url.pathname, norm);
      if (nextPath === url.pathname) return url;
      const next = new URL(url.href);
      next.pathname = nextPath;
      return next;
    },
  };
}

/**
 * Synchronizes `<link rel="canonical">` and reciprocal `<link rel="alternate" hreflang="...">` (plus `x-default`)
 * in `document.head` during SPA client navigations and locale switches.
 */
export function syncDocumentHreflangTags(activeLocale?: string | null, pathnameOverride?: string): void {
  const g = globalThis as unknown as {
    window?: { location: { pathname: string; origin: string } };
    document?: {
      head?: {
        querySelectorAll: (sel: string) => ArrayLike<{ remove: () => void }>;
        querySelector: (sel: string) => { setAttribute: (k: string, v: string) => void } | null;
        appendChild: (el: unknown) => void;
      };
      createElement: (tag: string) => { setAttribute: (k: string, v: string) => void };
    };
  };
  if (!g.window || !g.document || !g.document.head) return;
  const rawPathname = pathnameOverride ?? g.window.location.pathname ?? "/";
  const { strippedPath } = extractLocaleFromPath(rawPathname);
  if (isNonLocalizableBackendPath(strippedPath)) return;

  const origin = g.window.location.origin;
  const canonicalHref = `${origin}${localizePathname(strippedPath, activeLocale)}`;
  const alternates = buildHreflangAlternates(origin, strippedPath);

  const stale = g.document.head.querySelectorAll('link[data-of-i18n-seo="1"]');
  for (let i = stale.length - 1; i >= 0; i--) {
    stale[i]?.remove();
  }

  let canonicalEl = g.document.head.querySelector('link[rel="canonical"]');
  if (!canonicalEl) {
    canonicalEl = g.document.createElement("link");
    canonicalEl.setAttribute("rel", "canonical");
    canonicalEl.setAttribute("data-of-i18n-seo", "1");
    g.document.head.appendChild(canonicalEl);
  }
  canonicalEl.setAttribute("href", canonicalHref);

  for (const alt of alternates) {
    const linkEl = g.document.createElement("link");
    linkEl.setAttribute("rel", "alternate");
    linkEl.setAttribute("hreflang", alt.hreflang);
    linkEl.setAttribute("href", alt.href);
    linkEl.setAttribute("data-of-i18n-seo", "1");
    g.document.head.appendChild(linkEl);
  }
}

/**
 * Safe string extractor for TanStack Router `validateSearch` validators.
 */
export function asOptionalString(value: unknown, maxLength = 4096): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, maxLength) : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

/**
 * Safe union-enum extractor for TanStack Router `validateSearch` validators.
 */
export function asEnumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim() as T;
  return allowed.includes(trimmed) ? trimmed : undefined;
}

/**
 * Validates same-origin relative redirect paths (preventing open redirects via `//evil.com` or control chars).
 */
export function sanitizeInternalRedirectPath(raw: unknown, fallback = "/app"): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Sanitizes untrusted external URLs for `<a href>` or `window.location.assign`,
 * strictly allowing `https:` and `http:` schemes and neutralizing `javascript:` / `data:` XSS.
 */
export function toSafeExternalHref(raw: string | null | undefined, fallback = "#"): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // Ignore invalid URL
  }
  return fallback;
}

export interface SafeExternalRedirectOptions {
  allowSameOriginRelative?: boolean;
  allowHttpOnLoopbackOnly?: boolean;
  allowedHostSuffixes?: readonly string[];
}

/**
 * Safely navigates `window.location.assign(...)` only after verifying protocol (`https:`, or loopback `http:`)
 * and optional host suffix allowlist (`FE-05`). Returns `true` if navigation was triggered.
 */
export function assignSafeExternalUrl(
  raw: string | null | undefined,
  opts?: SafeExternalRedirectOptions,
): boolean {
  if (!raw || typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  const g = globalThis as unknown as {
    window?: {
      location: { origin: string; assign: (url: string) => void };
    };
  };
  if (!g.window) return false;

  if (opts?.allowSameOriginRelative !== false && trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("\\")) {
    g.window.location.assign(trimmed);
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    if (parsed.protocol === "https:") {
      // Valid HTTPS
    } else if (parsed.protocol === "http:" && (isLoopback || opts?.allowHttpOnLoopbackOnly === false)) {
      // Valid loopback HTTP
    } else {
      return false;
    }

    if (opts?.allowedHostSuffixes && opts.allowedHostSuffixes.length > 0 && parsed.origin !== g.window.location.origin && !isLoopback) {
      const matched = opts.allowedHostSuffixes.some((suffix) => {
        const s = suffix.toLowerCase().replace(/^\./, "");
        return host === s || host.endsWith(`.${s}`);
      });
      if (!matched) return false;
    }

    g.window.location.assign(parsed.toString());
    return true;
  } catch {
    return false;
  }
}

export interface SafePopupController {
  navigate: (rawUrl: string | null | undefined) => boolean;
  close: () => void;
}

/**
 * Opens a tab synchronously inside a user click gesture (before `await fetch(...)`) to avoid
 * Safari/iOS popup blocking, zeroes `opener`, and only navigates to verified HTTP(S) URLs (`FE-06`).
 */
export function openSafePopup(target = "_blank"): SafePopupController {
  const g = globalThis as unknown as {
    window?: {
      open: (url?: string, target?: string) => {
        opener: unknown;
        location: { replace: (url: string) => void; href: string };
        close: () => void;
      } | null;
      location: { assign: (url: string) => void };
    };
  };
  const win = g.window?.open("about:blank", target) ?? null;
  if (win) {
    try {
      win.opener = null;
    } catch {
      // Ignore read-only opener
    }
  }
  return {
    navigate: (rawUrl) => {
      const safe = toSafeExternalHref(rawUrl, "");
      if (!safe) {
        try {
          win?.close();
        } catch {
          // Ignore
        }
        return false;
      }
      if (win) {
        win.location.replace(safe);
        return true;
      }
      return assignSafeExternalUrl(safe, { allowHttpOnLoopbackOnly: false });
    },
    close: () => {
      try {
        win?.close();
      } catch {
        // Ignore
      }
    },
  };
}

/**
 * Splits a relative internal URL (`/checkout?session=cs_123` or `/app/billing?billing=upgraded#top`)
 * into `{ to, search, hash }` so TanStack Router `router.navigate(...)` can perform pure SPA transitions
 * without full-page reloads.
 */
export function parseInternalHref(href: string): {
  isExternal: boolean;
  to: string;
  locale?: SupportedLocaleCode;
  search: Record<string, string>;
  hash?: string;
} {
  const trimmed = href.trim();
  if (
    !trimmed ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("mailto:")
  ) {
    return { isExternal: true, to: trimmed, search: {} };
  }
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const parsed = new URL(normalized, "https://app.openfiliate.local");
  const extracted = extractLocaleFromPath(parsed.pathname || "/");
  const search: Record<string, string> = {};
  parsed.searchParams.forEach((v, k) => {
    search[k] = v;
  });
  return {
    isExternal: false,
    to: extracted.strippedPath || "/",
    ...(extracted.locale ? { locale: extracted.locale } : {}),
    search,
    hash: parsed.hash ? parsed.hash.slice(1) : undefined,
  };
}

/**
 * Subtle top navigation loading bar driven by TanStack Router `status === 'pending'`.
 */
export function RouterPendingBar() {
  const isPending = useRouterState({ select: (s) => s.status === "pending" });
  if (!isPending) return null;
  return (
    <div
      role="progressbar"
      aria-label="Loading page"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        height: 3,
        background: "linear-gradient(90deg, #5b6f00 0%, #c1e63b 50%, #5b6f00 100%)",
        zIndex: 9999,
        pointerEvents: "none",
      }}
    />
  );
}

/**
 * Shared TanStack Router `defaultErrorComponent` in Granola Oats aesthetic.
 */
export function DefaultRouteErrorBoundary({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const message =
    error instanceof Error ? error.message : "An unexpected navigation error occurred.";

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "var(--bg-warm, #fcfcf8)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <div
        className="of-macos-window of-stack"
        style={{
          maxWidth: 500,
          width: "100%",
          background: "var(--surface, #f7f7f2)",
          padding: 28,
          gap: 14,
        }}
      >
        <div className="of-row" style={{ gap: 8 }}>
          <span className="of-badge of-badge-err">
            <AlertTriangle size={13} /> Navigation Error
          </span>
        </div>
        <h1 style={{ fontSize: 28, margin: 0 }}>Something interrupted this view</h1>
        <p className="of-muted" style={{ margin: 0 }}>
          {message}
        </p>
        <div className="of-row" style={{ gap: 10, paddingTop: 6 }}>
          <button
            type="button"
            className="of-btn of-btn-primary"
            onClick={() => {
              reset();
              void router.invalidate();
            }}
          >
            <RefreshCw size={14} /> Try Again
          </button>
          <Link to="/" className="of-btn">
            <ArrowLeft size={14} /> Back Home
          </Link>
        </div>
      </div>
    </div>
  );
}

/**
 * Shared TanStack Router `defaultNotFoundComponent` in Granola Oats aesthetic.
 */
export function DefaultRouteNotFound({
  homeTo = "/app",
  homeLabel = "Open Workspace",
}: {
  homeTo?: string;
  homeLabel?: string;
}) {
  return (
    <div
      style={{
        minHeight: "100vh",
        background: "var(--bg-warm, #fcfcf8)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <div
        className="of-macos-window of-stack"
        style={{
          maxWidth: 480,
          width: "100%",
          background: "var(--surface, #f7f7f2)",
          padding: 28,
          gap: 14,
        }}
      >
        <div className="of-row" style={{ gap: 8 }}>
          <span className="of-badge">
            <Compass size={13} /> 404 Not Found
          </span>
        </div>
        <h1 style={{ fontSize: 30, margin: 0 }}>This page moved or doesn’t exist</h1>
        <p className="of-muted" style={{ margin: 0 }}>
          Check the link address or jump directly back into your workspace or partner portal.
        </p>
        <div className="of-row" style={{ gap: 10, paddingTop: 6 }}>
          <Link to={homeTo} className="of-btn of-btn-primary">
            {homeLabel}
          </Link>
          <Link to="/portal" className="of-btn">
            Partner Portal
          </Link>
        </div>
      </div>
    </div>
  );
}
