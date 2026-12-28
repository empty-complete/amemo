// One row of «Документы» (lit-17a): the icon of the type, the short reference (title; author and year when known),
// the icon and word of the state of the file, and the number of records that cite it. A file without a card is a row
// by its file name. A document with a card opens its card, a file without one opens its own page. A box
// before it puts the row into the choice of the selection bar (lit-17b). A document that lies in Zotero has «В Zotero»
// (zotero://select of its item) and, while the item is in Zotero's trash, «В корзине Zotero.» (spec 9.4). A card of a
// cloud crystal has the cloud: its status is set there, so «Верно» of the bar leaves it out.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Check } from "../../ui/Check";
import { Icon, type IconName } from "../../ui/icons";
import { recordPath } from "../record/ref";
import { FileState } from "../source/FileState";
import { ZoteroLink } from "../zotero/ZoteroLink";
import { RemoveHeld } from "./RemoveHeld";
import type { DocumentRowData } from "./useDocuments";

const TYPE_ICONS: Record<string, IconName> = {
  "article-journal": "text",
  book: "stack",
  chapter: "stack",
  "paper-conference": "text",
  standard: "shield",
  legislation: "shield",
  thesis: "text",
  report: "file",
  patent: "flag",
  pamphlet: "archive",
  graphic: "ruler",
  personal_communication: "chat",
  speech: "file",
  dataset: "hash",
  webpage: "link",
};

export function DocumentRow({
  doc,
  chosen,
  onChoose,
}: {
  doc: DocumentRowData;
  /** Whether the row is in the choice of the selection bar (lit-17b). */
  chosen?: boolean;
  onChoose?: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const icon = doc.kind === "web" ? "link" : (TYPE_ICONS[doc.type ?? ""] ?? "file");
  const by = [doc.author, doc.year].filter(Boolean).join(", ");
  const name = (
    <>
      <Icon name={icon} size={14} />
      <span className="docs-row__label">{doc.label}</span>
    </>
  );
  return (
    <li className="docs-row" data-card={doc.card ? "yes" : "no"} data-chosen={chosen || undefined}>
      {onChoose && <Check checked={!!chosen} onChange={onChoose} label={doc.label} />}
      {doc.card ? (
        <Link {...recordPath(`atm:${doc.card}`)} className="docs-row__name">
          {name}
        </Link>
      ) : doc.object ? (
        <Link to="/object/$id" params={{ id: doc.object }} className="docs-row__name">
          {name}
        </Link>
      ) : (
        <span className="docs-row__name">{name}</span>
      )}
      {by && <span className="muted docs-row__by">{by}</span>}
      {doc.cloud && (
        <span
          role="img"
          className="muted docs-row__cloud"
          aria-label={t("source.state.in_cloud")}
          data-tip={t("source.state.in_cloud")}
        >
          <Icon name="cloud" size={14} />
        </span>
      )}
      {doc.zotero && doc.state === "in_zotero" ? (
        // the state and the link say the same word: one link, in the place of the state
        <ZoteroLink place={doc.zotero} className="file-state file-state-in_zotero" />
      ) : (
        <>
          <FileState state={doc.state} />
          {doc.zotero && <ZoteroLink place={doc.zotero} className="docs-row__zotero" />}
        </>
      )}
      {doc.zotero?.trash && <span className="muted docs-row__trash">{t("zotero.trash")}</span>}
      {doc.state === "no_place" && doc.digest ? (
        <RemoveHeld row={doc} />
      ) : (
        doc.records > 0 && (
          <span className="muted docs-row__records">{t("docs.records", { count: doc.records })}</span>
        )
      )}
    </li>
  );
}
