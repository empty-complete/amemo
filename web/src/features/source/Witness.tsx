// The witness of a check at a source of a cloud crystal (lit-31, literature 10.6): «Сверено у автора» or «Сверено у
// участника», and who and when — «Анна, 21 декабря». A right signature shows nothing but the name and the date.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import "../documents/i18n/load";

type Seen = NonNullable<components["schemas"]["SourceView"]["witness"]>;

export function Witness({ seen }: { seen: Seen | null | undefined }) {
  const { t, i18n } = useTranslation();
  if (!seen) return null;
  const date = new Intl.DateTimeFormat(i18n.language === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric",
    month: "long",
  }).format(new Date(seen.at));
  return (
    <span className="srcpanel__witness muted" data-testid="witness">
      {t(seen.by === "author" ? "docs_cloud.by_author" : "docs_cloud.by_member")}
      {" · "}
      {seen.name ? t("docs_cloud.who", { name: seen.name, date }) : date}
    </span>
  );
}
