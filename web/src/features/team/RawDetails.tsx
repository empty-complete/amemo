// What the server or a program wrote itself: behind «Подробнее», never inside the sentence (the sentence says what
// happened in the person's words).
import { useTranslation } from "react-i18next";
import { Fold } from "../../ui/Fold";

export function RawDetails({ text }: { text: string | null | undefined }) {
  const { t } = useTranslation();
  if (!text) return null;
  return (
    <Fold className="teamraw" level={4} summary={t("team.details")}>
      <span dir="auto">{text}</span>
    </Fold>
  );
}
