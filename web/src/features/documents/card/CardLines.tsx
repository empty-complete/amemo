// The file still in Zotero, the empty file field and the proposals for the bibliography (atoms/FINAL 3.7).
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { components } from "../../../api/schema";
import { FactRow } from "../../record/Facts";
import { Failed } from "../../record/Failed";
import { ZoteroLink } from "../../zotero/ZoteroLink";
import { ZoteroFile } from "../ZoteroFile";
import { AnotherFile } from "./AnotherFile";
import { typeOf } from "./bib";
import { Proposals } from "./Proposals";
import { cardId, cardKey, useDocument, useTypes } from "./query";
import "../i18n/load";
import "./card.css";

type View = components["schemas"]["RecordView"];

export default function CardLines({ view, may }: { view: View; may: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const card = useDocument(view.ref, true);
  const types = useTypes(true);
  const id = cardId(view.ref);
  const { bib } = view.payload as { bib?: Record<string, unknown> };
  if (card.isError) return <Failed retry={() => void card.refetch()} />;
  if (!card.data) return null;
  const { files, unread, zotero } = card.data;
  const none = !files.length && !unread;
  // the file it has now is a source of the record
  const onRead = () => {
    for (const key of [["record", view.ref], cardKey(id), ["documents"], ["highlights", id]])
      void client.invalidateQueries({ queryKey: key });
  };
  const file = none && (zotero || may) && (
    <FactRow name={t("docs.file.title")}>
      {zotero && <ZoteroLink place={zotero} />}
      {zotero?.trash && <span className="muted">{t("zotero.trash")}</span>}
      {may && <AnotherFile card={id} line />}
    </FactRow>
  );
  return (
    <>
      {unread && <ZoteroFile card={id} place={zotero ?? null} may={may} onRead={onRead} />}
      {may ? (
        <Proposals card={id} code={typeOf(bib ?? {}, types.data ?? [])} file={file} />
      ) : (
        file && <dl className="facts">{file}</dl>
      )}
    </>
  );
}
