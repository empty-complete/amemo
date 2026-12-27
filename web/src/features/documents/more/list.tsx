// «Список» under «Ещё» of «Документы» (literature 8.4 and chapter 12): the reference list of every card, in the same
// window as from the selection bar. A long list is a job with «Стоп».
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { useReferenceWindow } from "../../references/open";

export default function ListAll() {
  const { t } = useTranslation();
  const list = useReferenceWindow();
  return (
    <span className="docs-action">
      <Button size="sm" variant="ghost" onPress={() => list.open({ all: true })}>
        <Icon name="text" />
        {t("refs.do.list")}
      </Button>
      {list.window}
    </span>
  );
}
