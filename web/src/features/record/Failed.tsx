import { useTranslation } from "react-i18next";
import { Cure } from "../../ui/Cure";
import "./i18n/load";

/** «Не открылось · Повторить», in the place of what did not come; «Обновить» for a window out of date. */
export function Failed({ retry, text }: { retry: () => void; text?: string }) {
  const { t } = useTranslation();
  const words = text ?? t("page.failed");
  return (
    <p className="muted page__failed" role="alert">
      {words} <Cure text={words} retry={retry} variant="outline" />
    </p>
  );
}
