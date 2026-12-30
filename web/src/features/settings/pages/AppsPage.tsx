// «Приложения»: кому открыты записи — программы, сайты, ключи и адрес (features/connections). Список тот же, что в шаге
// первого запуска, и грузится своим куском.
import { lazy, Suspense } from "react";
import { RegionState } from "../../../ui/RegionState";
import type { PageProps } from "../places";

const AppsList = lazy(() => import("../../connections/AppsList").then((m) => ({ default: m.AppsList })));

export function AppsPage({ anchor }: PageProps) {
  return (
    <Suspense fallback={<RegionState state="loading" />}>
      <AppsList toAddress={anchor === "address"} />
    </Suspense>
  );
}
