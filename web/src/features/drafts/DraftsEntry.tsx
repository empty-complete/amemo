import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { useDrafts } from "./drafts";

/** «Черновики» in the library under «Все записи», with the count at the right; only while there is a draft. */
export function DraftsEntry() {
  const { t } = useTranslation();
  const { rows } = useDrafts();
  if (!rows.length) return null;
  return (
    <Link
      className="library__all library__drafts"
      to="/drafts"
      title={t("drafts.count", { count: rows.length })}
    >
      <Icon name="pencil" />
      <span>{t("drafts.title")}</span> <span className="n">{rows.length}</span>
    </Link>
  );
}
