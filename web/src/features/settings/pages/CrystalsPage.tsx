// «Кристаллы»: где лежат записи, сведения о кристалле, импорт и экспорт.
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { useMigrationOpen } from "../../crystals/migrationView";
import { CrystalsSection } from "../CrystalsSection";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { GrayRows, Group, PageRow } from "../Row";

const Service = lazy(() => import("../../base/ServiceDetails"));
const Export = lazy(() => import("../../bundles/ExportPage"));
const Import = lazy(() => import("../../bundles/ImportPage"));

export function CrystalsPage(props: PageProps) {
  const { page, go } = props;
  const { t } = useTranslation();
  const migrating = useMigrationOpen();
  const { met } = useNeeds();
  if (page === "service")
    return (
      <Suspense fallback={<GrayRows />}>
        <Service />
      </Suspense>
    );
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
          <PageRow label={t("settings.storage_about")} to="storage/service" onOpen={() => go("service")} />
        </Group>
      )}
    </>
  );
}
