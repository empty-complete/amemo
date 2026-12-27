// «Zotero» under «Ещё» of «Документы» (lit-34a): only when the switch «Zotero» of the settings is on; the press opens
// that section of the settings. Nothing is asked of Zotero here.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { settingsWindow } from "../../settings/store";
import { useZoteroOn } from "../../zotero/useZoteroOn";
import "../../zotero/i18n/load";

export default function OpenZotero() {
  const { t } = useTranslation();
  if (!useZoteroOn()) return null;
  return (
    <span className="docs-action">
      <Button size="sm" variant="ghost" onPress={() => settingsWindow.open("zotero")}>
        <Icon name="archive" />
        {t("zotero.do.menu")}
      </Button>
    </span>
  );
}
