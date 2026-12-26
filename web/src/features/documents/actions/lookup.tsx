// «В сети» for the chosen documents (lit-28): the press opens the window that names, per recipient, what leaves the
// computer; nothing goes out before its «Искать». Rows without a card have nothing to look up and are left out. The
// choice stays after the window closes; an accepted answer refreshes the list from the window itself.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { Lookup } from "../Lookup";
import type { ActionProps } from "../SelectionBar";
import "../i18n/load";

/** Place in the bar: after «Удалить» 4 of lit-17b. */
export const order = 5;

export function Action({ rows }: ActionProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const cards = rows.flatMap((r) => (r.card ? [r.card] : []));
  if (!cards.length) return null;
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => setOpen(true)}>
        <Icon name="search" />
        {t("docs.lookup.do.look")}
      </Button>
      {open && <Lookup cards={cards} onClose={() => setOpen(false)} />}
    </>
  );
}
