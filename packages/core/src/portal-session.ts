/**
 * A partner-portal session (`scope: "portal_session"`) can be held by someone other than the partner
 * themselves, or be only half finished. Anything that acts for the partner as a person — across
 * workspaces (Creator Passport), minting new tokens (SSO, OAuth consent) or managing their grants —
 * must refuse such sessions. The portal API applies the same rules in `authenticatePortalAffiliate`.
 */
export interface PortalSessionClaimsLike {
  scope?: string;
  iat?: number;
  /** A brand teammate's "view as partner" preview. */
  impersonatedBy?: string;
  /** A person the partner invited to help run the account. */
  teamMemberId?: string;
  /** Two-factor sign-in was completed in this session. */
  mfa?: boolean;
  /** The brand's server signed the partner in (single sign-on), not the partner. */
  mintedBy?: string;
  /** Issued to a connected app through OAuth (its grant id and scopes). */
  jti?: string;
  oauthScopes?: string[] | string;
  /** A self-hosted AI-assistant token the partner created. */
  mcpToken?: string;
}

export interface PortalSessionAffiliateLike {
  totp_enabled_at?: number | null;
  password_updated_at?: number | null;
  /**
   * Portal sessions issued before this moment are revoked (e.g. the address owner proved the mailbox
   * on an account someone else may have used first).
   */
  sessions_valid_after?: number | null;
}

/**
 * Whether a portal token issued at `iat` was revoked: by a password change (1 s grace for tokens
 * minted in the same request) or by `sessions_valid_after`.
 */
export function portalSessionRevoked(
  iat: number | null | undefined,
  aff: Pick<PortalSessionAffiliateLike, "password_updated_at" | "sessions_valid_after"> | null | undefined,
): boolean {
  if (!aff) return false;
  if (aff.password_updated_at && (!iat || iat < aff.password_updated_at - 1000)) return true;
  if (aff.sessions_valid_after && (!iat || iat < aff.sessions_valid_after)) return true;
  return false;
}

/** Null when the session stands for the partner themselves; otherwise why it doesn't. */
export function portalSessionOwnerProblem(
  claims: PortalSessionClaimsLike,
  aff: PortalSessionAffiliateLike | null | undefined,
): { code: string; message: string } | null {
  if (claims.impersonatedBy) {
    return { code: "impersonated_session_forbidden", message: "A brand preview session can't act as the partner here." };
  }
  if (claims.mintedBy) {
    return { code: "sso_session_forbidden", message: "Sign in to the partner portal directly to do this; a sign-in from the brand's app can't." };
  }
  // A connected app's token (OAuth grant or AI-assistant token) is not the partner in person: it can't
  // approve new grants (a read-only app could otherwise grant itself write access), link accounts or
  // prove email ownership.
  if (claims.jti || claims.oauthScopes != null || claims.mcpToken) {
    return { code: "connected_app_forbidden", message: "Sign in to the partner portal directly to do this; a connected app can't." };
  }
  if (claims.teamMemberId) {
    return { code: "team_member_forbidden", message: "Only the account owner can do this. Team members can't use it." };
  }
  if (portalSessionRevoked(claims.iat, aff)) {
    return { code: "session_revoked", message: "Session expired after a password change. Please sign in again." };
  }
  if (aff?.totp_enabled_at && !claims.mfa) {
    return { code: "two_factor_required", message: "Finish two-factor sign-in in the partner portal first." };
  }
  return null;
}
