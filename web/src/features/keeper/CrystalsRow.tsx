import { useTranslation } from "react-i18next";
import { CATALYST, useRights } from "../rights/rights";
import { PageRow } from "../settings/Row";
import "../rights/i18n/load";

/** How many crystals Catalyst sees, and the way to the page where that is chosen. */
export function CrystalsRow({ go }: { go: (page: string) => void }) {
  const { t } = useTranslation();
  const { rights } = useRights(CATALYST);
  const total = rights?.crystals.length ?? 0;
  const seen = rights?.crystals.filter((c) => c.effective !== "deny").length ?? 0;
  return (
    <section className="kcard">
      <PageRow
        label={t("settings.s_storage")}
        value={rights && t(seen === total && total > 1 ? "rights.all" : "rights.some", { seen, total })}
        to="keeper/crystals"
        onOpen={() => go("crystals")}
      />
    </section>
  );
}
