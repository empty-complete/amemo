// «В Zotero» (spec 9.4): a link that opens the item in Zotero itself (zotero://select); the block «Файл», the row of
// «Документы» and the card of a document that lies in Zotero use this one link, so the word and the address are one.
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import "./i18n/load";
import "../documents/documents.css";

export type ZoteroPlace = { library: string; item: string; trash?: boolean };

/** zotero://select of the item: «library» for the person's own library, «groups/<id>» for a group. */
export function zoteroLink(z: ZoteroPlace): string {
  const library = z.library === "user" ? "library" : `groups/${z.library.split(":")[1]}`;
  return `zotero://select/${library}/items/${z.item}`;
}

export function ZoteroLink({ place, className }: { place: ZoteroPlace; className?: string }) {
  const { t } = useTranslation();
  return (
    <a className={className ? `zotero-link ${className}` : "zotero-link"} href={zoteroLink(place)}>
      <Icon name="zotero" size={14} />
      {t("zotero.do.open")}
    </a>
  );
}
