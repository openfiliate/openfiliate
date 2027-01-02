type T = (key: string, params?: Record<string, string | number>, fallback?: string) => string;

/** What the sign-up page knows about its program while there is nothing to apply to. */
export type JoinGateState = "loading" | "failed" | "closed" | "invalid";

export function joinGateState(query: { data?: { data: unknown; notOpen?: boolean } | null; isError: boolean }): JoinGateState | null {
  if (query.data?.data) return null;
  if (query.data) return query.data.notOpen ? "closed" : "invalid";
  return query.isError ? "failed" : "loading";
}

/**
 * Stands where the sign-up form would be. Nobody types a password or agrees to terms for a program the page
 * doesn't know, or that isn't open.
 */
export function JoinGate({ t, state, onRetry }: { t: T; state: JoinGateState; onRetry: () => void }) {
  if (state === "loading") {
    return (
      <p role="status" className="of-muted" style={{ margin: 0 }}>
        {t("common.loading")}
      </p>
    );
  }
  if (state === "failed") {
    return (
      <div role="alert" className="of-stack" style={{ gap: 10 }}>
        <p style={{ margin: 0 }}>{t("portal.joinLoadFailed", undefined, "We couldn't load this program. Check your connection and try again.")}</p>
        <button type="button" className="of-btn" onClick={onRetry}>
          {t("portal.joinTryAgain", undefined, "Try again")}
        </button>
      </div>
    );
  }
  return (
    <section role="status" className="of-stack" style={{ gap: 8 }} data-testid={`join-${state}`}>
      <h2 style={{ margin: 0, fontSize: 18 }}>
        {state === "closed"
          ? t("portal.joinClosedTitle", undefined, "This program isn't open for applications")
          : t("portal.joinLinkInvalidTitle", undefined, "This sign-up link doesn't work")}
      </h2>
      <p className="of-muted" style={{ margin: 0 }}>
        {state === "closed"
          ? t("portal.joinClosedText", undefined, "You can't apply right now. Ask the brand when it opens. If you're already a partner, you can still sign in.")
          : t("portal.joinLinkInvalidText", undefined, "The link isn't valid, or the program no longer accepts partners. Ask the brand for its current sign-up link.")}
      </p>
    </section>
  );
}

/** Opens the sign-up page of a program that isn't open yet, as its partners will see it. */
export async function openSignupPreview(
  apiFetch: <R = unknown>(path: string, init?: RequestInit) => Promise<R>,
  programId: string,
  signupUrl: string,
): Promise<void> {
  // Opened in the click itself: a tab opened after the request would be stopped as a pop-up.
  const tab = window.open("", "_blank");
  try {
    const { token } = await apiFetch<{ token: string }>(`/v1/programs/${encodeURIComponent(programId)}/signup-preview`, { method: "POST" });
    const url = new URL(signupUrl, window.location.origin);
    url.searchParams.set("preview", token);
    if (!tab) {
      window.location.assign(url.toString());
      return;
    }
    tab.opener = null;
    tab.location.replace(url.toString());
  } catch (err) {
    tab?.close();
    throw err;
  }
}
