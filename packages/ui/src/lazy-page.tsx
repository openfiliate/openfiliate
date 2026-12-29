import React, { lazy, useState, type ComponentType } from "react";

export type PreloadablePage<P> = ComponentType<P> & { preload: () => Promise<void> };

/**
 * A page loaded in its own chunk. Unlike plain `React.lazy`, a page whose code has already arrived
 * renders right away: `lazy` always suspends once, and that moment shows the empty fallback in place
 * of the prerendered page (a white flash on every first visit).
 */
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>): PreloadablePage<P> {
  let ready: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const loadOnce = () =>
    (pending ??= load().then(
      (component) => (ready = component),
      (err: unknown) => {
        // Not kept: the next visit to the page tries again.
        pending = null;
        throw err;
      },
    ));
  const Lazy = lazy(async () => ({ default: await loadOnce() }));
  function LazyPage(props: P) {
    // Chosen once per mount: switching from `Lazy` to the page itself would remount it and lose its state.
    const [Component] = useState<ComponentType<P>>(() => ready ?? (Lazy as unknown as ComponentType<P>));
    return <Component {...props} />;
  }
  return Object.assign(LazyPage, { preload: () => loadOnce().then(() => undefined) });
}

/**
 * A route component that tells the router which page code it needs (`component.preload`), so a
 * navigation, or the first render after prerendered HTML, waits for the page instead of showing nothing.
 */
export function routePage<C extends ComponentType<any>>(
  component: C,
  page: { preload: () => Promise<void> } | (() => { preload: () => Promise<void> }),
): C & { preload: () => Promise<void> } {
  return Object.assign(component, { preload: () => ("preload" in page ? page : page()).preload() });
}

/**
 * Loads the current page's code and data before the first render, so prerendered HTML stays on screen
 * until the app can replace it. Never blocks for long: after `timeoutMs` the app starts anyway.
 */
export async function loadFirstPage(router: { load: () => Promise<unknown> }, timeoutMs = 8_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    // A failure is shown by the router's own error page once the app has rendered.
    Promise.resolve(router.load()).catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
}
