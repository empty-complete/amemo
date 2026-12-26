// A reason the server or a program gave in another language than the screen: behind «Подробнее», never inside the
// sentence (the sentence says what happened in the person's words).
import { useTranslation } from "react-i18next";
import { Fold } from "../../ui/Fold";
import { readable } from "./words";

export function RawDetails({ text }: { text: string | null | undefined }) {
  const { t } = useTranslation();
  if (!text || readable(text)) return null;
  return (
    <Fold className="teamraw" level={4} summary={t("team.details")}>
      <span>{text}</span>
    </Fold>
  );
}
