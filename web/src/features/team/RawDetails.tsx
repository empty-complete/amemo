// A reason the server or a program gave in another language than the screen: behind «Подробнее», never inside the
// sentence (the sentence says what happened in the person's words).
import { useTranslation } from "react-i18next";
import { readable } from "./words";

export function RawDetails({ text }: { text: string | null | undefined }) {
  const { t } = useTranslation();
  if (!text || readable(text)) return null;
  return (
    <details className="teamraw">
      <summary>{t("team.details")}</summary>
      <span>{text}</span>
    </details>
  );
}
