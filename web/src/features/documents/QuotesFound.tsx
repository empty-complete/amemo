// «Цитаты: 5 из 6» after «Принять» and «Ещё файл» (literature 6.5): how many quotes from the lost files of the card stand
// word for word in the new one. The verdicts of the sources do not change: they are about their own files.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import "./i18n/load";

export function QuotesFound({ quotes }: { quotes: components["schemas"]["QuotesFound"] | undefined }) {
  const { t } = useTranslation();
  return quotes ? <p role="status">{t("docs.find.quotes", { ...quotes })}</p> : null;
}
