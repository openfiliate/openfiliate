import React from "react";
import { Link } from "@tanstack/react-router";
import { TenantProgramMark } from "./components/BrandLogo.js";
import type { PortalRenderOptions } from "./index.js";

/**
 * TSX Merchant Workspace Shell rendered via TanStack Router when static SPA assets (`env.ASSETS`)
 * are unbound (e.g. headless Worker tests or API-only mode).
 */
export function MerchantConsoleView({ opts }: { opts: PortalRenderOptions }) {
  const brand = opts.brandName ?? "OpenFiliate";
  const apiHint = opts.apiBaseUrl || "";

  return (
    <div className="layout" data-surface="console" data-api-base={apiHint}>
      <aside>
        <div className="brand">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <TenantProgramMark brandName={brand} primaryColorHex={opts.primaryColorHex} size={26} />
            <span>{brand}</span>
          </span>
          <span className="pill">Workspace</span>
        </div>
        <nav id="nav" aria-label="Workspace sections">
          <Link to="/app" className="nav-link active">
            Overview
          </Link>
          <Link to="/app/programs" className="nav-link">
            Programs &amp; Rules
          </Link>
          <Link to="/app/partners" className="nav-link">
            Partners &amp; Codes
          </Link>
          <Link to="/app/payouts" className="nav-link">
            Commissions &amp; Payouts
          </Link>
        </nav>
        <div
          style={{
            marginTop: "auto",
            paddingTop: 12,
            borderTop: "1px solid var(--border)",
            fontSize: 12.5,
            color: "var(--muted)",
          }}
        >
          <div>Live Activity Ready</div>
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            <Link to="/portal" style={{ color: "var(--brand)", textDecoration: "none", fontWeight: 600 }}>
              Partner Portal →
            </Link>
            <Link to="/docs" style={{ color: "var(--muted)", textDecoration: "none" }}>
              Integration Guide →
            </Link>
          </div>
        </div>
      </aside>
      <main>
        <div className="topbar">
          <div>
            <h1 style={{ margin: 0, fontSize: 24 }}>{brand} Workspace</h1>
            <div style={{ fontSize: 13, color: "var(--muted)" }}>
              Web Referral Links, Mobile App Promo Codes &amp; Partner Payouts
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Link to="/auth/login" className="btn btn-primary">
              Sign In to Workspace →
            </Link>
          </div>
        </div>

        <div className="grid-3">
          <div className="card">
            <div style={{ color: "var(--muted)", fontSize: 12 }}>Attribution Channels</div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>Web Links + Mobile Codes</div>
            <div style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 4 }}>
              First-party cookie links, checkout promo codes, and iOS &amp; Android offer codes.
            </div>
          </div>
          <div className="card">
            <div style={{ color: "var(--muted)", fontSize: 12 }}>Commission Accounting</div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>Net Proceeds &amp; Hold Windows</div>
            <div style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 4 }}>
              Automatic store-fee deduction, proportional partial refunds, and double-entry balances.
            </div>
          </div>
          <div className="card">
            <div style={{ color: "var(--muted)", fontSize: 12 }}>Global Partner Payouts</div>
            <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: "var(--brand)" }}>
              Stripe · Wise · PayPal · USDC
            </div>
            <div style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 4 }}>
              Electronic W-9 / W-8BEN tax verification and automated partner disbursements.
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
