// «Документы» и две страницы под «Библиографией».
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { referenceApi } from "../../../api/references";
import { RegionState } from "../../../ui/RegionState";
import { styleName } from "../../references/StyleSelect";
import { SETTINGS } from "../../zotero/view";
import { DocumentSettings } from "../DocumentSettings";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { Group, PageFace, PageRow } from "../Row";
import { settingsWindow } from "../store";
import "../../references/i18n/load";

const StylesSection = lazy(() => import("../../styles/StylesSection"));
const ZoteroSection = lazy(() =>
  import("../../zotero/ZoteroSection").then((m) => ({ default: m.ZoteroSection })),
);

export function DocumentsPage({ page, anchor, go }: PageProps) {
  const { t } = useTranslation();
  const { met } = useNeeds();
  const home = met.has("home");
  const owner = home && met.has("owner");
  const manager = useQuery({
    queryKey: SETTINGS,
    queryFn: async () => data(await api.GET("/zotero")),
    enabled: !page && home,
  });
  const care = useQuery({
    queryKey: ["documents", "care"],
    queryFn: async () => data(await api.GET("/documents/care")),
    enabled: !page && owner,
  });
  if (page)
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        {page === "library/style" ? (
          <StylesSection />
        ) : (
          <ZoteroSection>
            <StyleRow go={go} />
          </ZoteroSection>
        )}
      </Suspense>
    );
  const v = manager.data;
  const summary =
    v && (v.enabled ? ["Zotero", v.count].filter((n) => n != null).join(", ") : t("docset.off"));
  return (
    <>
      <Group>
        <DocumentSettings scans={anchor === "scans"} />
      </Group>
      <Group>
        {home && (
          <PageRow
            label={t("settings.s_library")}
            value={summary}
            to="documents/library"
            onOpen={() => go("library")}
          />
        )}
        {owner && (
          <Link className="settings__row settings__row--page" to="/documents" onClick={settingsWindow.close}>
            <PageFace label={t("docset.all")} value={care.data?.filters.all} />
          </Link>
        )}
      </Group>
    </>
  );
}

function StyleRow({ go }: Pick<PageProps, "go">) {
  const { t, i18n } = useTranslation();
  const table = useQuery({ queryKey: ["reference-styles"], queryFn: referenceApi.styles });
  const current = table.data?.styles.find((style) => style.id === table.data?.last);
  return (
    <PageRow
      label={t("docset.style")}
      value={current && styleName(t, current, i18n.language)}
      to="documents/library/style"
      onOpen={() => go("library/style")}
    />
  );
}
