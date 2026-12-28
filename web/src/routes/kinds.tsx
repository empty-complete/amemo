import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { KindCatalogue } from "../features/kinds/KindCatalogue";
import { RegionState } from "../ui/RegionState";

const KindDrawer = lazy(() =>
  import("../features/kinds/KindDrawer").then((m) => ({ default: m.KindDrawer })),
);

export const Route = createFileRoute("/kinds")({
  validateSearch: z.object({ view: z.literal("templates").optional().catch(undefined) }),
  component: Kinds,
});

function Kinds() {
  const { t } = useTranslation();
  const templates = Route.useSearch().view === "templates";
  usePageName(t(templates ? "kinds.title" : "catalogue.title"), "stack");
  return templates ? (
    <Suspense fallback={<RegionState state="loading" />}>
      <Link to="/kinds" search={{}}>
        {t("catalogue.title")}
      </Link>
      <KindDrawer page />
    </Suspense>
  ) : (
    <KindCatalogue />
  );
}
