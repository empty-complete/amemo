import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import type { Turn } from "./turn";

/** «‹ Настройки»: from a place back to the list of places. Only a phone draws it (settings.css). */
export function Up({ turn }: { turn: Turn }) {
  const { t } = useTranslation();
  if (turn.menu) return null;
  return (
    <button type="button" className="setview__up" onClick={turn.up}>
      <Icon name="back" />
      {t("settings.title")}
    </button>
  );
}
