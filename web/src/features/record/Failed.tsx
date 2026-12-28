import { useTranslation } from "react-i18next";
import "./i18n/load";

/** «Не открылось · Повторить», in the place of what did not come. */
export function Failed({ retry, text }: { retry: () => void; text?: string }) {
  const { t } = useTranslation();
  return (
    <p className="muted page__failed" role="alert">
      {text ?? t("page.failed")}{" "}
      <button type="button" className="smallbtn" onClick={retry}>
        {t("page.retry")}
      </button>
    </p>
  );
}
