// «Кристаллы»: где лежат записи, сведения о кристалле, импорт и экспорт.
import { Link } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { useMigrationOpen } from "../../crystals/migrationView";
import { CrystalsSection } from "../CrystalsSection";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { GrayRows, Group, PageFace, PageRow } from "../Row";
import { settingsWindow } from "../store";

const Export = lazy(() => import("../../bundles/ExportPage"));
const Import = lazy(() => import("../../bundles/ImportPage"));

export function CrystalsPage(props: PageProps) {
  const { page, go } = props;
  const { t } = useTranslation();
  const migrating = useMigrationOpen();
  const { met } = useNeeds();
  if (page === "export" || page === "import") {
    return <Suspense fallback={<GrayRows />}>{page === "export" ? <Export /> : <Import />}</Suspense>;
  }
  return (
    <>
      <CrystalsSection {...props} />
      {!page && !migrating && (
        <Group title={t("settings.storage_files")}>
          <PageRow label={t("settings.to_file")} to="storage/export" onOpen={() => go("export")} />
          {met.has("import") && (
            <PageRow label={t("settings.from_file")} to="storage/import" onOpen={() => go("import")} />
          )}
          <Link
            className="settings__row settings__row--page"
            to="/base"
            onClick={() => settingsWindow.close()}
          >
            <PageFace label={t("settings.storage_about")} />
          </Link>
        </Group>
      )}
    </>
  );
}
