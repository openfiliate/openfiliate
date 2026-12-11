import React, { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import {
  DocsHubView,
  getOssDocGuideById,
  OpenFiliateMark,
  resolveDocGuideSlug,
  resolveOssDocGuideSlug,
  type DocsEdition,
} from "@openfiliate/ui";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { useI18n } from "../lib/i18n";
import { OSS_DOC_GUIDES, type OssDocGuide } from "../route-constants";

export { OSS_DOC_GUIDES, type OssDocGuide };

export function DocsPage({
  initialGuide,
  initialEdition = "oss",
}: {
  initialGuide?: string;
  initialEdition?: DocsEdition;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams({ strict: false }) as { guide?: string };
  const search = useSearch({ strict: false }) as { guide?: string; edition?: DocsEdition };

  const pathIndicatesOss =
    location.pathname === "/docs/oss" || location.pathname.startsWith("/docs/oss/");

  const rawParam = params.guide ?? search.guide ?? initialGuide;
  const matchedOss = resolveOssDocGuideSlug(rawParam);
  const matchedCloud = resolveDocGuideSlug(rawParam);

  const derivedEdition: DocsEdition =
    search.edition === "cloud" || search.edition === "oss"
      ? search.edition
      : pathIndicatesOss
        ? "oss"
        : matchedCloud && !matchedOss
          ? "cloud"
          : matchedOss
            ? "oss"
            : initialEdition;

  const resolveGuideForEdition = (ed: DocsEdition, raw?: string | null): string => {
    if (ed === "oss") {
      return resolveOssDocGuideSlug(raw) ?? "oss-quickstart";
    }
    return resolveDocGuideSlug(raw) ?? "quickstart";
  };

  const [edition, setEdition] = useState<DocsEdition>(derivedEdition);
  const [active, setActive] = useState<string>(() => resolveGuideForEdition(derivedEdition, rawParam));

  useEffect(() => {
    if (derivedEdition !== edition) {
      setEdition(derivedEdition);
    }
    const nextGuide = resolveGuideForEdition(derivedEdition, rawParam ?? (rawParam ? undefined : active));
    if (nextGuide !== active && (rawParam || derivedEdition !== edition)) {
      setActive(nextGuide);
    }
  }, [derivedEdition, rawParam]);

  function selectEdition(nextEd: DocsEdition) {
    setEdition(nextEd);
    const nextId = nextEd === "oss" ? "oss-quickstart" : "quickstart";
    setActive(nextId);
    if (location.pathname.includes("/docs")) {
      void navigate({
        to: nextEd === "oss" && pathIndicatesOss ? "/docs/oss" : "/docs",
        search: (prev) => ({
          ...prev,
          guide: undefined,
          edition: nextEd === "cloud" ? "cloud" : undefined,
        }),
        replace: true,
      });
    } else {
      void navigate({
        to: ".",
        search: (prev) => ({
          ...prev,
          guide: undefined,
          edition: nextEd === "cloud" ? "cloud" : undefined,
        }),
        replace: true,
      });
    }
  }

  /**
   * Atomic cross-edition guide selection (`FE-19`): accepts optional `targetEdition` from `<DocsHubView>`
   * search hits so jumping between Self-Hosted (`oss`) and Cloud (`cloud`) guides never clobbers back to Quickstart.
   */
  function selectGuide(nextGuideRaw: string, sectionHash?: string, targetEdition?: DocsEdition) {
    const effectiveEdition: DocsEdition = targetEdition ?? edition;
    if (effectiveEdition !== edition) {
      setEdition(effectiveEdition);
    }

    if (effectiveEdition === "oss") {
      const entry = getOssDocGuideById(nextGuideRaw, locale);
      setActive(entry.id);
      const isRootOss = entry.id === "oss-quickstart";
      if (location.pathname.includes("/docs")) {
        const useOssSubpath = pathIndicatesOss || (targetEdition === "oss" && edition === "cloud");
        void navigate({
          to: useOssSubpath
            ? isRootOss
              ? "/docs/oss"
              : "/docs/oss/$guide"
            : isRootOss
              ? "/docs"
              : "/docs/$guide",
          params: isRootOss ? undefined : { guide: entry.slug },
          search: (prev) => ({ ...prev, guide: undefined, edition: undefined }),
          hash: sectionHash,
          replace: true,
        });
      } else {
        void navigate({
          to: ".",
          search: (prev) => ({
            ...prev,
            guide: isRootOss ? undefined : entry.id,
            edition: undefined,
          }),
          hash: sectionHash,
          replace: true,
        });
      }
      return;
    }

    const cloudId = resolveDocGuideSlug(nextGuideRaw) ?? "quickstart";
    setActive(cloudId);
    if (location.pathname.includes("/docs")) {
      void navigate({
        to: cloudId === "quickstart" ? "/docs" : "/docs/$guide",
        params: cloudId === "quickstart" ? undefined : { guide: cloudId },
        search: (prev) => ({ ...prev, guide: undefined, edition: "cloud" }),
        hash: sectionHash,
        replace: true,
      });
    } else {
      void navigate({
        to: ".",
        search: (prev) => ({
          ...prev,
          guide: cloudId === "quickstart" ? undefined : cloudId,
          edition: "cloud",
        }),
        hash: sectionHash,
        replace: true,
      });
    }
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "https://affiliates.yourdomain.com";

  return (
    <DocsHubView
      mode="oss_self_host"
      edition={edition}
      onSelectEdition={selectEdition}
      locale={locale}
      activeGuideId={active}
      onSelectGuide={selectGuide}
      titleLabel={t("docs.title")}
      heroHeading={t("docs.title")}
      heroBody={t("docs.subtitle")}
      defaultTrackingOrigin={origin}
      defaultApiOrigin={origin}
      defaultShortOrigin={`${origin}/r`}
      defaultDocsOrigin={`${origin}/docs`}
      rawDocsPrefix="/docs"
      brandElement={
        <Link to={edition === "cloud" ? "/docs" : pathIndicatesOss ? "/docs/oss" : "/docs"} className="of-brand" style={{ padding: 0 }}>
          <OpenFiliateMark size={28} />
          <span>{t("docs.title")}</span>
        </Link>
      }
      headerActions={
        <>
          <LanguageSwitcher compact />
          <Link to="/portal" className="of-btn of-btn-sm of-hide-xs">
            {t("nav.partnerPortal")}
          </Link>
          <Link to="/app" className="of-btn of-btn-primary of-btn-sm">
            <ArrowLeft size={14} /> {t("docs.backToConsole")}
          </Link>
        </>
      }
    />
  );
}
