// Zotero on the card (lit-37 and lit-35 joined to lit-18; spec 9.4, 9.6): «Отправить в Zotero» (the Zotero icon, its
// name for screen readers) while the switch «Zotero» is on, for this card only; not on a card of a cloud crystal.
// A card that lies in Zotero without a file block of its own gets «В Zotero» here; a file from Zotero, read or not yet,
// has it in its block «Файл», so the card never shows the link twice. «В корзине Zotero.» stands beside it while the
// item is there.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../../api/client";
import type { components } from "../../../../api/schema";
import { IconButton } from "../../../../ui/IconButton";
import { SendDialog } from "../../../zotero/SendDialog";
import { useZoteroOn } from "../../../zotero/useZoteroOn";
import { ZoteroLink } from "../../../zotero/ZoteroLink";
import type { CardInfo } from "../slots";
import "../../../zotero/i18n/load";

export const order = 30;

export default function ZoteroButtons({ card }: { card: CardInfo }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const on = useZoteroOn();
  const [open, setOpen] = useState(false);
  // the same address and key as the card page: the answer is already in the cache
  const got = useQuery({
    queryKey: ["document-card", card.id],
    queryFn: async () =>
      data(
        await api.GET("/documents/{id}", { params: { path: { id: card.id } } }),
      ) as components["schemas"]["DocumentCard"],
  });
  const place = card.files.length || card.unread ? null : got.data?.zotero;
  return (
    <>
      {place && <ZoteroLink place={place} />}
      {place?.trash && <span className="card-mark">{t("zotero.trash")}</span>}
      {on && !card.cloud && (
        <IconButton icon="zotero" label={t("zotero.send.title")} onPress={() => setOpen(true)} />
      )}
      {open && (
        <SendDialog
          records={[card.id]}
          onClose={(sent) => {
            setOpen(false);
            if (sent) void qc.invalidateQueries({ queryKey: ["document-card", card.id] });
          }}
        />
      )}
    </>
  );
}
