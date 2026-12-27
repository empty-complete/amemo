// «Документы»: папка с файлами, сканы, текст и копии; за строкой «Библиография» — Zotero и стили списка литературы.
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { RegionState } from "../../../ui/RegionState";
import StylesSection from "../../styles/StylesSection";
import { DocumentSettings } from "../DocumentSettings";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { Group, PageRow } from "../Row";

// Zotero (literature, lit-34a): optional, its section and texts load only when the page is shown
const ZoteroSection = lazy(() =>
  import("../../zotero/ZoteroSection").then((m) => ({ default: m.ZoteroSection })),
);

export function DocumentsPage({ page, go }: PageProps) {
  const { t } = useTranslation();
  const { met } = useNeeds();
  if (page === "library") return <Library />;
  return (
    <>
      <Group>
        <DocumentSettings />
      </Group>
      <Group>
        {met.has("home") && (
          <PageRow label={t("settings.s_library")} to="documents/library" onOpen={() => go("library")} />
        )}
      </Group>
    </>
  );
}

function Library() {
  const { t } = useTranslation();
  return (
    <>
      <Group title="Zotero">
        <div className="setblock">
          <Suspense fallback={<RegionState state="loading" />}>
            <ZoteroSection />
          </Suspense>
        </div>
      </Group>
      <Group title={t("styles.title")}>
        <div className="setblock">
          <StylesSection />
        </div>
      </Group>
    </>
  );
}
