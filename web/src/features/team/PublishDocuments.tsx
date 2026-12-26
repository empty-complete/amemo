// The cards the published records cite (literature 10.8): each leaves as a copy, the own card stays at home whole.
// One line with their count, one with the fields that stay at home, one about what members and the server need.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import "./i18n/load";

type Doc = NonNullable<components["schemas"]["PublishPreview"]["documents"]>[number];

/** The order of the field names in «Остаются дома: …», as the service names them. */
const FIELDS = ["abstract", "note", "keyword", "accessed", "citation-key", "URL", "call-number"] as const;

export function PublishDocuments({ documents, server }: { documents: Doc[]; server?: boolean | null }) {
  const { t } = useTranslation();
  if (!documents.length) return null;
  const stays = FIELDS.filter((f) => documents.some((d) => d.stays.includes(f)));
  return (
    <div className="teamdlg__docs" data-testid="publish-documents">
      <p>{t("team.docs_cloud.count", { count: documents.length })}</p>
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
