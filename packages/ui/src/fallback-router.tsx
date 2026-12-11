import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterContextProvider,
} from "@tanstack/react-router";

const ssrRootRoute = createRootRoute({
  component: () => <Outlet />,
});

const ssrIndexRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/" });
const ssrAppRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/app" });
const ssrAuthLoginRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/auth/login" });
const ssrAuthSignupRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/auth/signup" });
const ssrPortalRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/portal" });
const ssrPortalJoinRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/portal/join" });
const ssrJoinRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/join" });
const ssrDocsRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/docs" });
const ssrDocsGuideRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/docs/$guide" });
const ssrRootGuideRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/$guide" });
const ssrOAuthRoute = createRoute({ getParentRoute: () => ssrRootRoute, path: "/oauth/authorize" });

const BASE_SSR_PATHS = new Set([
  "/",
  "/app",
  "/auth/login",
  "/auth/signup",
  "/portal",
  "/portal/join",
  "/join",
  "/docs",
  "/docs/$guide",
  "/oauth/authorize",
  "/$guide",
]);

function buildSsrRouteTree(extraPaths?: readonly string[]) {
  const dynamicRoutes = (extraPaths ?? [])
    .filter((p) => p && !BASE_SSR_PATHS.has(p))
    .map((p) => createRoute({ getParentRoute: () => ssrRootRoute, path: p }));
  return ssrRootRoute.addChildren([
    ssrIndexRoute,
    ssrAppRoute,
    ssrAuthLoginRoute,
    ssrAuthSignupRoute,
    ssrPortalRoute,
    ssrPortalJoinRoute,
    ssrJoinRoute,
    ssrDocsRoute,
    ssrDocsGuideRoute,
    ssrOAuthRoute,
    ...dynamicRoutes,
    ssrRootGuideRoute,
  ]);
}

import { createTanStackLocaleRewrite, localizePathname } from "./components/RouterPrimitives.js";

export function createFallbackMemoryRouter(initialPath = "/", locale?: string | null, extraPaths?: readonly string[]) {
  const publicInitial = localizePathname(initialPath, locale);
  return createRouter({
    routeTree: buildSsrRouteTree(extraPaths),
    history: createMemoryHistory({ initialEntries: [publicInitial] }),
    rewrite: createTanStackLocaleRewrite(locale),
    isServer: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
  });
}

/**
 * Wraps any server-rendered React 19 JSX shell inside real TanStack Query + TanStack Router providers
 * so `<Link to="...">` and query hooks work identically across SSR fallback HTML and hydrated client SPAs.
 */
export function FallbackRouterShell({
  initialPath = "/",
  locale,
  extraPaths,
  children,
}: {
  initialPath?: string;
  locale?: string | null;
  extraPaths?: readonly string[];
  children: React.ReactNode;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createFallbackMemoryRouter(initialPath, locale, extraPaths);
  return (
    <QueryClientProvider client={queryClient}>
      <RouterContextProvider router={router}>{children}</RouterContextProvider>
    </QueryClientProvider>
  );
}
