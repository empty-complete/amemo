// «Список» in the bar of chosen rows (literature 8.4; lit-23b, joined when lit-17b brought the bar): the reference
// list of the cards of the chosen rows, in the same window as from records, a folder or a tag.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { useReferenceWindow } from "../../references/open";
import type { ActionProps } from "../SelectionBar";

/** Place in the bar: «Удалить» is 4; «Список» 6, «Экспорт» 7. */
export const order = 6;

export function Action({ rows }: ActionProps) {
  const { t } = useTranslation();
  const list = useReferenceWindow();
  const cards = [...new Set(rows.filter((r) => r.card).map((r) => `atm:${r.card}`))];
  if (!cards.length) return null;
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => list.open({ refs: cards })}>
        <Icon name="text" />
        {t("refs.do.list")}
      </Button>
      {list.window}
    </>
  );
}
