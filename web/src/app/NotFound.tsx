import { useTranslation } from "react-i18next";
import { usePageName } from "./tabs/names";
import "../features/records/records.css";

/** An address amemo has no page for. */
export function NotFound() {
  const { t } = useTranslation();
  const name = t("page.not_found");
  usePageName(name, "fault");
  return (
    <section aria-labelledby="lost-title">
      <div className="page-head">
        <h1 id="lost-title">{name}</h1>
      </div>
    </section>
  );
}
