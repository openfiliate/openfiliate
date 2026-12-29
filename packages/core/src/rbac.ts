export type OrgRole = "owner" | "admin" | "partner_manager" | "finance" | "developer" | "viewer";

export type RbacPermission =
  | "programs:read"
  | "programs:write"
  | "affiliates:read"
  | "affiliates:write"
  | "coupons:write"
  | "conversions:read"
  | "conversions:write"
  | "ledger:read"
  | "payouts:execute"
  | "domains:write"
  | "developers:write"
  | "billing:write"
  | "team:manage";

export const RBAC_PERMISSIONS: readonly RbacPermission[] = [
  "programs:read",
  "programs:write",
  "affiliates:read",
  "affiliates:write",
  "coupons:write",
  "conversions:read",
  "conversions:write",
  "ledger:read",
  "payouts:execute",
  "domains:write",
  "developers:write",
  "billing:write",
  "team:manage",
];

const VALID_OWNER_API_SCOPES = new Set<string>([
  ...RBAC_PERMISSIONS,
  "*",
  "workspace:read",
  "workspace:write",
  "mcp:read",
  "mcp:write",
]);

const ROLE_PERMISSIONS: Record<OrgRole, ReadonlySet<RbacPermission>> = {
  owner: new Set<RbacPermission>([
    "programs:read",
    "programs:write",
    "affiliates:read",
    "affiliates:write",
    "coupons:write",
    "conversions:read",
    "conversions:write",
    "ledger:read",
    "payouts:execute",
    "domains:write",
    "developers:write",
    "billing:write",
    "team:manage",
  ]),
  admin: new Set<RbacPermission>([
    "programs:read",
    "programs:write",
    "affiliates:read",
    "affiliates:write",
    "coupons:write",
    "conversions:read",
    "conversions:write",
    "ledger:read",
    "payouts:execute",
    "domains:write",
    "developers:write",
    "team:manage",
  ]),
  partner_manager: new Set<RbacPermission>([
    "programs:read",
    "affiliates:read",
    "affiliates:write",
    "coupons:write",
    "conversions:read",
    "conversions:write",
    "ledger:read",
  ]),
  finance: new Set<RbacPermission>([
    "programs:read",
    "affiliates:read",
    "conversions:read",
    "ledger:read",
    "payouts:execute",
    "billing:write",
  ]),
  developer: new Set<RbacPermission>([
    "programs:read",
    "affiliates:read",
    "conversions:read",
    "conversions:write",
    "domains:write",
    "developers:write",
  ]),
  viewer: new Set<RbacPermission>([
    "programs:read",
    "affiliates:read",
    "conversions:read",
    "ledger:read",
  ]),
};

export function isValidOrgRole(role: unknown): role is OrgRole {
  return typeof role === "string" && Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, role);
}

/**
 * The role a stored credential acts with. Keys from before roles were recorded have none and keep acting
 * for the owner who made them; a value this version doesn't know gets the smallest role, never the largest.
 */
export function storedCredentialRole(stored: string | null | undefined): OrgRole {
  if (!stored) return "owner";
  return isValidOrgRole(stored) ? stored : "viewer";
}

export function hasRolePermission(role: OrgRole, permission: RbacPermission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function getRolePermissions(role: OrgRole): RbacPermission[] {
  return Array.from(ROLE_PERMISSIONS[role] ?? []);
}

export function validateScopesForRole(
  role: OrgRole,
  requestedScopes?: string[],
): { ok: true; scopes: string[] } | { ok: false; message: string } {
  if (role === "owner") {
    if (!requestedScopes || requestedScopes.length === 0) {
      return { ok: true, scopes: ["*"] };
    }
    for (const s of requestedScopes) {
      if (typeof s !== "string" || !VALID_OWNER_API_SCOPES.has(s)) {
        return { ok: false, message: `Invalid or unknown API key scope '${String(s)}'` };
      }
    }
    return { ok: true, scopes: requestedScopes };
  }
  const rolePerms = getRolePermissions(role);
  if (!requestedScopes || requestedScopes.length === 0) {
    return { ok: true, scopes: rolePerms };
  }
  for (const s of requestedScopes) {
    if (s === "*" || s === "workspace:write" || s === "workspace:read") {
      return { ok: false, message: `Role '${role}' cannot mint wildcard or workspace-wide API key scope '${s}'` };
    }
    if (!hasRolePermission(role, s as RbacPermission)) {
      return { ok: false, message: `Role '${role}' lacks permission '${s}' to grant on an API key` };
    }
  }
  return { ok: true, scopes: requestedScopes };
}
