// The closed lines of a document (atoms/FINAL 3.7): the records that quote its file, and what is highlighted in it.
import { useTranslation } from "react-i18next";
import { LineFold } from "../../record/LineFold";
import { HighlightRows, useHighlights } from "../Highlights";
import { cardId, useDocument } from "./query";
import { Records } from "./Records";
import "../i18n/load";

export default function CardGroups({ recordRef, highlights }: { recordRef: string; highlights: boolean }) {
  const { t } = useTranslation();
  const id = cardId(recordRef);
  const card = useDocument(recordRef, true);
  const file = card.data?.files[0]?.object;
  const marked = useHighlights(id, highlights && (!!file || !!card.data?.unread));
  const count = card.data?.records ?? 0;
  const marks = marked.data?.highlights.length ?? 0;
  if (!(count && file) && !marks && !marked.data?.failed) return null;
  return (
    <div className="links">
      {!!count && file && (
        <LineFold name="quoted" word={t("docs.quoted")} count={count}>
          <Records card={id} object={file} count={count} />
        </LineFold>
      )}
      {(marks > 0 || marked.data?.failed) && (
        <LineFold name="highlights" word={t("docs.highlights.word")} count={marks}>
          <HighlightRows id={id} />
        </LineFold>
      )}
    </div>
  );
}
