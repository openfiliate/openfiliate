import type { EnvMode, OpenFiliatePorts, TenantContext } from "@openfiliate/core";

/**
 * The context for a workspace found while handling the request (from a webhook address, a publishable key, an
 * invitation, a partner's session) rather than named by the caller.
 *
 * Never write `{ ...ctx, orgId }` for this: `ctx` then keeps the plan and billing status of the workspace the
 * request resolved to first. On a multi-tenant host that is a suspended placeholder when the request names no
 * workspace, so provider webhooks for healthy workspaces were refused as "billing suspended".
 */
export async function tenantContextForOrg(
  ports: Pick<OpenFiliatePorts, "tenant">,
  request: Request,
  ctx: TenantContext,
  orgId: string,
  envMode: EnvMode = ctx.envMode,
): Promise<TenantContext> {
  if (orgId === ctx.orgId) return { ...ctx, envMode };
  // Only the workspace id is passed on: no credentials, path or query of the original request.
  const own = await ports.tenant.resolveFromRequest(
    new Request(`${new URL(request.url).origin}/`, { headers: { "X-OpenFiliate-Org": orgId, "X-OpenFiliate-Env": envMode } }),
  );
  return {
    ...ctx,
    orgId,
    envMode,
    cellId: own.cellId,
    planTier: own.planTier,
    billingStatus: own.billingStatus,
    visitorSurfacesDisabled: own.visitorSurfacesDisabled,
  };
}
