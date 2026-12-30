// Cited cards leave as copies: a row for each one, after the records.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { type LangString, pickText } from "../../ui/lang";
import { OutgoingFiles, OutgoingRefusal } from "./Outgoing";
import "./i18n/load";

type Doc = NonNullable<components["schemas"]["PublishPreview"]["documents"]>[number];
type Out = components["schemas"]["OutgoingRecord"];

export function PublishDocuments({
  documents,
  server,
  items,
  ticks,
}: {
  documents: Doc[];
  server?: boolean | null;
  items: Out[];
  /** The files have ticks of their own under the list. */
  ticks: boolean;
}) {
  const { t, i18n } = useTranslation();
  if (!items.length) return null;
  const names = new Map(documents.map((d) => [d.ref, d.label]));
  return (
    <div className="teamdlg__docs" data-testid="publish-documents">
      <ul className="teamout">
        {items.map((item) => {
          const title = pickText(item.body?.label as LangString | undefined, i18n.language);
          return (
            <li key={item.record} className="teamout__item">
              <span className="teamout__name">{names.get(item.record) || title || item.record}</span>
              <OutgoingRefusal reasons={item.refused} />
              <OutgoingFiles files={item.files} ticks={ticks} />
            </li>
          );
        })}
      </ul>
      {server === false && (
        <p className="teamdlg__muted">
          {t("team.docs_cloud.need")} {t("team.docs_cloud.update")}
        </p>
      )}
    </div>
  );
}
