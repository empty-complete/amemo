// «Каталист»: какая модель отвечает, что ему открыто, работа в фоне, память; кристаллы и команда — страницы за своими
// строками; и расход лимитов в строке состояния.
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../../api/auth";
import { q } from "../../../api/queries";
import { RegionState } from "../../../ui/RegionState";
import { usagePolling, useUsagePolling } from "../../statusbar/limits";
import type { PageProps } from "../places";
import { Group, PageRow, Row, Switch } from "../Row";
import { CATALYST_TEAM } from "../store";

const KeeperSettings = lazy(() =>
  import("../../keeper/KeeperSettings").then((m) => ({ default: m.KeeperSettings })),
);

const RightsList = lazy(() => import("../../rights/RightsList").then((m) => ({ default: m.RightsList })));
const TeamBuilder = lazy(() => import("../../keeper/TeamBuilder").then((m) => ({ default: m.TeamBuilder })));

export function CatalystPage({ page, anchor, go }: PageProps) {
  const { t } = useTranslation();
  const generation = useSyncExternalStore(auth.subscribe, auth.generation, auth.generation);
  const session = useQuery(q.session());
  if (page === "crystals")
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <RightsList who="catalyst" />
      </Suspense>
    );
  if (page === "team") {
    const scope = [session.data?.base, session.data?.agent, generation];
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <TeamBuilder key={JSON.stringify(scope)} scope={scope} />
      </Suspense>
    );
  }
  return (
    <>
      <Suspense fallback={<RegionState state="loading" />}>
        <KeeperSettings go={go} anchor={anchor} />
      </Suspense>
      <Group>
        {session.data?.owner && (
          <PageRow label={t("teamBuilder.title")} to={CATALYST_TEAM} onOpen={() => go("team")} />
        )}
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
