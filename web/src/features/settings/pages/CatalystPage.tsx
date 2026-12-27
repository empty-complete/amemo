// «Каталист»: какая модель отвечает, работа в фоне, память; и расход лимитов в строке состояния.
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { RegionState } from "../../../ui/RegionState";
import { usagePolling, useUsagePolling } from "../../statusbar/usage";
import { Group, Row, Switch } from "../Row";

const KeeperSettings = lazy(() =>
  import("../../keeper/KeeperSettings").then((m) => ({ default: m.KeeperSettings })),
);

export function CatalystPage() {
  const { t } = useTranslation();
  return (
    <>
      <Suspense fallback={<RegionState state="loading" />}>
        <KeeperSettings />
      </Suspense>
      <Group>
        <Row label={t("statusbar.polling")}>
          <UsagePolling />
        </Row>
      </Group>
    </>
  );
}

/** Чтение расхода лимитов провайдеров для строки состояния: на этом устройстве. */
export function UsagePolling() {
  const { t } = useTranslation();
  const on = useUsagePolling();
  return <Switch label={t("statusbar.polling")} checked={on} onChange={(v) => usagePolling.set(v)} />;
}
