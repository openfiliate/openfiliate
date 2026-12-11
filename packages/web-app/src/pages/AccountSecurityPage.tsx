import React, { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { BrandAccountSecurityPanel, OpenFiliateMark } from "@openfiliate/ui";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { apiFetch, setApiContext } from "../lib/auth-client";
import { getBootConfig } from "../lib/boot";
import { useI18n } from "../lib/i18n";

/** Account → Security for workspace users (self-hosted): two-factor sign-in, devices, password. */
export function AccountSecurityPage() {
  const boot = getBootConfig();
  const { t } = useI18n();
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const statusQuery = useQuery({
    queryKey: ["oss-auth-status"],
    queryFn: () => apiFetch<{ authenticated: boolean; twoFactorSetupRequired?: boolean }>("/auth/status"),
  });
  const signedIn = statusQuery.data?.authenticated === true;
  const required = statusQuery.data?.twoFactorSetupRequired === true;

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-warm)", padding: "24px 16px" }}>
      <div className="of-stack" style={{ maxWidth: 760, margin: "0 auto", gap: 16 }}>
        <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <Link to="/app" className="of-brand" style={{ padding: 0 }}>
            <OpenFiliateMark size={26} />
            <span>{boot.brandName}</span>
          </Link>
          <LanguageSwitcher compact />
        </div>
        {!required && (
          <div>
            <Link to="/app" className="of-btn of-btn-sm of-btn-ghost">
              <ArrowLeft size={13} aria-hidden="true" /> {t("security.backToConsole", undefined, "Back to the console")}
            </Link>
          </div>
        )}
        <h1 style={{ margin: 0, fontSize: 28 }}>{t("security.title", undefined, "Security")}</h1>
        {toast && (
          <div role={toast.kind === "error" ? "alert" : "status"} className={`of-badge ${toast.kind === "error" ? "of-badge-err" : "of-badge-ok"}`} style={{ padding: "8px 12px", borderRadius: 10 }}>
            {toast.msg}
          </div>
        )}
        {statusQuery.isSuccess && !signedIn ? (
          <p>
            <Link to="/auth/login" search={{ next: "/app/account/security" }} className="of-btn of-btn-primary">
              {t("common.signIn", undefined, "Sign in")}
            </Link>
          </p>
        ) : signedIn ? (
          <BrandAccountSecurityPanel
            t={t}
            apiFetch={(path, init) => apiFetch(path, init)}
            notify={(msg, kind = "info") => {
              setToast({ msg, kind });
              if (kind === "info") void statusQuery.refetch();
            }}
            endpoints={{ security: "/auth/account/security", base: "/auth/account", workspacePolicy: "/auth/account/workspace-policy" }}
            onSessionToken={(token) => setApiContext({ bearerToken: token })}
          />
        ) : null}
      </div>
    </div>
  );
}
