import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { cure } from "../api/errors";

/** The one button after a refusal, by its words: «Обновить» for a window out of date (the banner of the shell then
 * steps back, shell.css), none for a missing right, else «Повторить». */
export function Cure({
  text,
  retry,
  variant = "ghost",
}: {
  text: string;
  retry?: () => void;
  variant?: "ghost" | "outline" | "secondary";
}) {
  const { t } = useTranslation();
  const help = cure(text);
  if (help === "reload")
    return (
      <Button variant={variant} size="sm" className="reload-page" onPress={() => window.location.reload()}>
        {t("region.reload")}
      </Button>
    );
  if (help === "none" || !retry) return null;
  return (
    <Button variant={variant} size="sm" onPress={retry}>
      {t("region.retry")}
    </Button>
  );
}
