import React from "react";
import { Link } from "@tanstack/react-router";
import { generateBrandThemeTokens } from "@openfiliate/core/oklch";
import type { PortalRenderOptions } from "./index.js";

/**
 * TSX White-Label Partner & Creator Portal Shell rendered via TanStack Router
 * with dynamic OKLCH WCAG contrast tokens (0ms FOUC).
 */
export function CreatorPortalView({ opts }: { opts: PortalRenderOptions }) {
  const brand = opts.brandName ?? "Partner";
  const theme = generateBrandThemeTokens(opts.primaryColorHex ?? "#5b6f00");

  return (
    <div className="shell" data-surface="portal" data-api-base={opts.apiBaseUrl || ""}>
      <div className="header">
        <strong id="portal-brand" style={{ fontSize: 17 }}>
          {brand} Portal
        </strong>
        <span id="partner-badge" style={{ fontSize: 12, color: "var(--muted)" }}>
          Partner Dashboard
        </span>
      </div>

      <div id="portal-root">
        <div className="card">
          <div className="label">Partner Program</div>
          <h1 style={{ margin: "6px 0 8px", fontSize: 24 }}>
            Access Your Referral Links, Promo Codes &amp; Earnings
          </h1>
          <p className="sub" style={{ marginBottom: 14 }}>
            Share your custom promo code and referral link across Web, iOS &amp; Android orders and track commissions in real time.
          </p>
          <div className="grid-2" style={{ marginTop: 12 }}>
            <Link to="/portal" className="btn">
              Sign In to Portal
            </Link>
            <Link to="/portal/join" className="btn btn-sec">
              Apply to Join →
            </Link>
          </div>
        </div>
      </div>

      {!opts.hidePoweredBy && (
        <footer style={{ textAlign: "center", padding: "18px 0 8px", fontSize: 12, color: "#686862" }}>
          Powered by <strong style={{ color: theme.primaryHex }}>OpenFiliate</strong>
        </footer>
      )}
    </div>
  );
}
