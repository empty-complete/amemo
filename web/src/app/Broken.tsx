import { useTranslation } from "react-i18next";
import { RegionState } from "../ui/RegionState";

/** A page that failed while it was drawn. The frame around it stays, and what was typed is in the drafts: the button
 * loads the window anew, which also cures a part of the program that did not arrive. */
export function Broken() {
  const { t } = useTranslation();
  return <RegionState state="error" message={t("region.broken")} retry={() => window.location.reload()} />;
}
