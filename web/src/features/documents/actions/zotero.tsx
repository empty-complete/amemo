// «Отправить в Zotero» for the chosen documents (lit-37 joined to lit-17b; spec 9.6): the Zotero icon, its name for
// screen readers, shown only while the switch «Zotero» is on and a chosen row has a card. The window sends exactly the
// chosen cards (send.preview and send.send take them); rows without a card have nothing to send and are left out.
// Closing the window after a sending clears the choice and asks the list again, so the rows show «В Zotero».
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../../ui/IconButton";
import { SendDialog } from "../../zotero/SendDialog";
import { useZoteroOn } from "../../zotero/useZoteroOn";
import type { ActionProps } from "../SelectionBar";
import "../../zotero/i18n/load";

/** Place in the bar: after «В сети» 5; «Хранить копию» of lit-10a is 2. */
export const order = 8;

export function Action({ rows, done }: ActionProps) {
  const { t } = useTranslation();
  const on = useZoteroOn();
  const [open, setOpen] = useState(false);
  const cards = rows.flatMap((r) => (r.card ? [r.card] : []));
  if (!on || !cards.length) return null;
  return (
    <>
      <IconButton icon="zotero" label={t("zotero.send.title")} onPress={() => setOpen(true)} />
      {open && (
        <SendDialog
          records={cards}
          onClose={(sent) => {
            setOpen(false);
            if (sent) done();
          }}
        />
      )}
    </>
  );
}
