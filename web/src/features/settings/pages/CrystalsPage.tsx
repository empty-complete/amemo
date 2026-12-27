// «Кристаллы»: где лежат записи — кристаллы и папки проектов, сведения о кристалле, импорт и экспорт.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Fold } from "../../../ui/Fold";
import { BundleTabs } from "../../bundles/BundlesPage";
import { useMigrationOpen } from "../../crystals/migrationView";
import { CrystalsSection } from "../CrystalsSection";
import { Group, PageFace } from "../Row";
import { settingsWindow } from "../store";

export function CrystalsPage() {
  const { t } = useTranslation();
  // the migration from Obsidian is a page of its own: nothing foreign under it
  const migrating = useMigrationOpen();
  return (
    <Group>
      <div className="setblock">
        <CrystalsSection />
      </div>
      {!migrating && (
        <>
          <Link
            className="settings__row settings__row--page"
            to="/base"
            onClick={() => settingsWindow.close()}
          >
            <PageFace label={t("nav.base")} />
          </Link>
          {/* the forms of export and import are long and rarely used: they open under one line */}
          <Fold className="setblock settings__bundles" summary={t("settings.s_bundles")}>
            <BundleTabs />
          </Fold>
        </>
      )}
    </Group>
  );
}
