// «Каталист» for the chosen documents (lit-20): the press opens the window that says how many files give their first
// pages to the model; nothing goes out before its «Спросить». Rows without a card are left out.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { Fill } from "../Fill";
import type { ActionProps } from "../SelectionBar";
import "../i18n/load";

/** Place in the bar: after «В сети» 5 (lit-28). */
export const order = 6;

export function Action({ rows }: ActionProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const cards = rows.flatMap((r) => (r.card && r.object ? [r.card] : [])).slice(0, 40);
  if (!cards.length) return null;
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => setOpen(true)}>
        <Icon name="agent" />
        {t("docs.fill.do.catalyst")}
      </Button>
      {open && <Fill cards={cards} onClose={() => setOpen(false)} />}
    </>
  );
}
