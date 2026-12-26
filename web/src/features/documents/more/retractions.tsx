// «Отозванные» under «Ещё» of «Документы» (lit-28; spec 5.6, point 9): the press opens the window that says where the
// list comes from; nothing is downloaded before its «Проверить».
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { Retractions } from "../Retractions";
import "../i18n/load";

export default function OpenRetractions() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <span className="docs-action">
      <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
        <Icon name="flag" />
        {t("docs.retract.do.open")}
      </Button>
      {open && <Retractions onClose={() => setOpen(false)} />}
    </span>
  );
}
