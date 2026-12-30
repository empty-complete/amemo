import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Swap } from "../../ui/motion/Swap";
import { useDrafts } from "./drafts";

/** «Черновики» in the library under «Все записи», only while there is a draft. The number at the right counts those
 * that wait: what the person put away is not among them. */
export function DraftsEntry() {
  const { t } = useTranslation();
  const { rows } = useDrafts();
  if (!rows.length) return null;
  const n = rows.filter((r) => r.state !== "gone").length;
  return (
    <Link className="library__all library__drafts" to="/drafts">
      <Icon name="text" />
      <span data-name>{t("drafts.title")}</span>{" "}
      {n > 0 && (
        <span className="n">
          <Swap>{n}</Swap>
        </span>
      )}
    </Link>
  );
}
