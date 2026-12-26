// «В сети» on the card (lit-28): the button opens the window that names what leaves the computer; it is off while
// the card has no identifier and no title, and on a card of a cloud crystal (a machine never writes there). A card
// the registry or the Retraction Watch list marked retracted shows «Отозвана».
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../../ui/icons";
import { Lookup } from "../../Lookup";
import type { CardInfo } from "../slots";
import "../../i18n/load";

export const order = 10;

/** Something can go to a recipient: a DOI, an arXiv id, an ISBN or a title. */
export function lookable(bib: Record<string, unknown>): boolean {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : Array.isArray(v) ? v.join("").trim() : "");
  return [bib.DOI, bib.arxiv, bib.ISBN].some((v) => text(v)) || text(bib.title).length >= 3;
}

export default function LookupButton({ card }: { card: CardInfo }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const bib = card.bib as Record<string, unknown>;
  return (
    <>
      {bib.status === "retracted" && (
        <span className="card-mark lookup__retracted">{t("docs.card.retracted")}</span>
      )}
      <Button
        size="sm"
        variant="ghost"
        isDisabled={card.cloud || !lookable(bib)}
        onPress={() => setOpen(true)}
      >
        <Icon name="search" />
        {t("docs.lookup.do.look")}
      </Button>
      {open && <Lookup cards={[card.id]} onClose={() => setOpen(false)} />}
    </>
  );
}
