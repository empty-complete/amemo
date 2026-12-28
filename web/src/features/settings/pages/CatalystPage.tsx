// «Каталист»: his pages come with their words as one piece; the crystals he sees are the list of rights every agent has.
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { RegionState } from "../../../ui/RegionState";
import { usagePolling, useUsagePolling } from "../../statusbar/limits";
import type { PageProps } from "../places";
import { Switch } from "../Row";

const KeeperSettings = lazy(() =>
  import("../../keeper/KeeperSettings").then((m) => ({ default: m.KeeperSettings })),
);
const RightsList = lazy(() => import("../../rights/RightsList").then((m) => ({ default: m.RightsList })));

export function CatalystPage(props: PageProps) {
  return (
    <Suspense fallback={<RegionState state="loading" />}>
      {props.page === "crystals" ? <RightsList who="catalyst" /> : <KeeperSettings {...props} />}
    </Suspense>
  );
}

/** «Показывать лимит внизу», for the results of the search: the bar in the status bar, on this device. */
export function UsagePolling() {
  const { t } = useTranslation();
  const on = useUsagePolling();
  return <Switch label={t("settings.keeper.below")} checked={on} onChange={(v) => usagePolling.set(v)} />;
}
