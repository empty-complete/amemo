// The cards the published records cite (literature 10.8): each leaves as a copy, the own card stays at home whole.
// One line with their count, each card with the files that leave with it, one with the fields that stay at home, one
// about what members and the server need. A card whose work the cloud crystal holds already does not leave: one line
// «Уже есть в облаке: N» (lit-32).
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { OutgoingFile, OutgoingRefusal } from "./Outgoing";
import "./i18n/load";

type Doc = NonNullable<components["schemas"]["PublishPreview"]["documents"]>[number];
type Out = components["schemas"]["OutgoingRecord"];

/** The order of the field names in «Остаются дома: …», as the service names them. */
const FIELDS = ["abstract", "note", "keyword", "accessed", "citation-key", "URL", "call-number"] as const;

/** items — the outgoing items of the same preview (document: true): the files each card takes along. */
export function PublishDocuments({
  documents,
  server,
  items = [],
  already = 0,
}: {
  documents: Doc[];
  server?: boolean | null;
  items?: Out[];
  already?: number;
}) {
  const { t } = useTranslation();
  const there = already > 0 && (
    <p data-testid="publish-already">{t("team.docs_cloud.already", { count: already })}</p>
  );
  if (!documents.length) return there ? <div className="teamdlg__docs">{there}</div> : null;
  const stays = FIELDS.filter((f) => documents.some((d) => d.stays.includes(f)));
  return (
    <div className="teamdlg__docs" data-testid="publish-documents">
      <p>{t("team.docs_cloud.count", { count: documents.length })}</p>
      {there}
      <ul className="teamout">
        {documents.map((d) => {
          const item = items.find((o) => o.record === d.ref);
          const files = item?.files.filter((f) => f.send !== false) ?? [];
          return (
            <li key={d.ref} className="teamout__item">
              <span className="teamout__name">{d.label || d.ref}</span>
              {item && <OutgoingRefusal reasons={item.refused} />}
              {files.length > 0 && (
                <div className="teamout__list">
                  <span className="teamdlg__note">{t("team.publish.out.files")}</span>
                  <ul>
                    {files.map((f) => (
                      <li key={f.object}>
                        <OutgoingFile f={f} className="teamout__url" />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {stays.length > 0 && (
        <p className="teamdlg__muted">
          {t("team.docs_cloud.stay", {
            fields: stays.map((f) => t(`team.docs_cloud.field.${f}`)).join(", "),
          })}
        </p>
      )}
      <p className="teamdlg__muted">
        {server === false ? t("team.docs_cloud.update") : t("team.docs_cloud.need")}
      </p>
    </div>
  );
}
