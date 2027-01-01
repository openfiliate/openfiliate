import { createAuthClient } from "better-auth/react";
import { organizationClient } from "better-auth/client/plugins";
import { getActiveLocale } from "./i18n";

export const authClient = createAuthClient({
  baseURL: typeof window !== "undefined" ? window.location.origin : "http://localhost:8788",
  plugins: [organizationClient()],
});

export interface ApiClientContext {
  orgId?: string;
  envMode?: "live" | "test";
  bearerToken?: string;
}

function safeStorageGet(key: string): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function safeStorageSet(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    if (value) {
      localStorage.setItem(key, value);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function safeStorageRemove(key: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

let activeContext: ApiClientContext = {
  orgId: safeStorageGet("of_active_org"),
  envMode: safeStorageGet("of_env_mode") === "test" ? "test" : "live",
  bearerToken: safeStorageGet("of_token"),
};

export function setApiContext(patch: Partial<ApiClientContext>) {
  activeContext = { ...activeContext, ...patch };
  if (patch.orgId !== undefined) safeStorageSet("of_active_org", patch.orgId);
  if (patch.envMode !== undefined) safeStorageSet("of_env_mode", patch.envMode);
  if (patch.bearerToken !== undefined) safeStorageSet("of_token", patch.bearerToken);
}

export function getApiContext(): ApiClientContext {
  return activeContext;
}

export function scrubSensitiveUrlParams(paramNames: readonly string[] = ["sso", "reset", "invite"]): void {
  if (typeof window === "undefined") return;
  try {
    const u = new URL(window.location.href);
    let mutated = false;
    for (const p of paramNames) {
      if (u.searchParams.has(p)) {
        u.searchParams.delete(p);
        mutated = true;
      }
    }
    if (mutated) {
      const nextRel = `${u.pathname}${u.search}${u.hash}`;
      window.history.replaceState(window.history.state, "", nextRel);
    }
  } catch {
    // Ignore URL errors
  }
}

export async function clearStoredAuthState(
  scope: "merchant" | "portal" | "all" = "all",
  extraToken?: string,
): Promise<void> {
  const merchToken = activeContext.bearerToken || safeStorageGet("of_token");
  const portalToken = extraToken || safeStorageGet("of_portal_token");

  if (scope === "merchant" || scope === "all") {
    await fetch("/v1/auth/logout", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(merchToken ? { Authorization: `Bearer ${merchToken}` } : {}),
      },
      body: "{}",
    }).catch(() => {});
    await authClient.signOut().catch(() => {});
    setApiContext({ bearerToken: "", orgId: "" });
    safeStorageRemove("of_token");
    safeStorageRemove("of_active_org");
  }

  if (scope === "portal" || scope === "all") {
    await fetch("/portal/api/logout", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(portalToken ? { Authorization: `Bearer ${portalToken}` } : {}),
      },
      body: "{}",
    }).catch(() => {});
    safeStorageRemove("of_portal_token");
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  init: RequestInit = {},
  override?: Partial<ApiClientContext>,
): Promise<T> {
  const ctx = { ...activeContext, ...override };
  const headers = new Headers(init.headers ?? {});
  if (!headers.has("Content-Type") && init.body && typeof init.body === "string") {
    headers.set("Content-Type", "application/json");
  }
  if (ctx.orgId) headers.set("X-OpenFiliate-Org", ctx.orgId);
  if (ctx.envMode) headers.set("X-OpenFiliate-Env", ctx.envMode);
  if (!headers.has("X-OpenFiliate-Locale")) headers.set("X-OpenFiliate-Locale", getActiveLocale());
  if (ctx.bearerToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${ctx.bearerToken}`);
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  const text = await res.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  if (!res.ok) {
    const errObj = parsed as { error?: { message?: string; code?: string; programs?: Array<{ id: string; name: string }> }; message?: string };
    const msg = errObj?.error?.message ?? errObj?.message ?? `Request failed (${res.status})`;
    const err = new Error(msg) as Error & { status?: number; code?: string; programs?: Array<{ id: string; name: string }> };
    err.status = res.status;
    err.code = errObj?.error?.code;
    if (Array.isArray(errObj?.error?.programs)) err.programs = errObj.error.programs;
    redirectToTwoFactorSetupIfRequired(err.code);
    throw err;
  }
  return parsed as T;
}

/** The workspace requires two-factor sign-in and this member hasn't turned it on: send them to set it up. */
export function redirectToTwoFactorSetupIfRequired(code: string | undefined): void {
  if (code !== "two_factor_setup_required" || typeof window === "undefined") return;
  if (window.location.pathname.replace(/^\/[a-z]{2}(-[A-Z]{2})?(?=\/)/, "").startsWith("/app/account/security")) return;
  window.location.assign("/app/account/security");
}

export async function apiDownloadFile(path: string, filename: string): Promise<void> {
  const ctx = { ...activeContext };
  const headers = new Headers();
  if (ctx.orgId) headers.set("X-OpenFiliate-Org", ctx.orgId);
  if (ctx.envMode) headers.set("X-OpenFiliate-Env", ctx.envMode);
  if (!headers.has("X-OpenFiliate-Locale")) headers.set("X-OpenFiliate-Locale", getActiveLocale());
  if (ctx.bearerToken) headers.set("Authorization", `Bearer ${ctx.bearerToken}`);

  const res = await fetch(path, { method: "GET", headers, credentials: "include" });
  if (!res.ok) {
    throw new Error(`Export failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const RECEIPT_BLOB_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; font-src data:; img-src data: https:; base-uri \'none\'; form-action \'none\'">';

function injectSandboxedReceiptCsp(rawHtml: string): string {
  const strippedScripts = rawHtml.replace(/<script\b[\s\S]*?<\/script>/gi, "");
  if (/<head\b[^>]*>/i.test(strippedScripts)) {
    return strippedScripts.replace(/<head\b[^>]*>/i, (match) => `${match}${RECEIPT_BLOB_CSP_META}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${RECEIPT_BLOB_CSP_META}</head><body>${strippedScripts}</body></html>`;
}

export async function apiOpenHtmlReceipt(
  path: string,
  override?: Partial<ApiClientContext>,
): Promise<void> {
  const win = typeof window !== "undefined" ? window.open("about:blank", "_blank") : null;
  if (win) win.opener = null;
  const ctx = { ...activeContext, ...override };
  const headers = new Headers();
  if (ctx.orgId) headers.set("X-OpenFiliate-Org", ctx.orgId);
  if (ctx.envMode) headers.set("X-OpenFiliate-Env", ctx.envMode);
  headers.set("X-OpenFiliate-Locale", getActiveLocale());
  if (ctx.bearerToken) headers.set("Authorization", `Bearer ${ctx.bearerToken}`);

  try {
    const res = await fetch(path, { method: "GET", headers, credentials: "include" });
    if (!res.ok) {
      if (win) win.close();
      throw new Error(`Receipt failed (${res.status})`);
    }
    const rawHtml = await res.text();
    const safeHtml = injectSandboxedReceiptCsp(rawHtml);
    const blob = new Blob([safeHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    if (win) {
      win.location.replace(url);
    } else if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    if (win) win.close();
    throw err;
  }
}
