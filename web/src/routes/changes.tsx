import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { ChangesPage } from "../features/changes/ChangesPage";

export const Route = createFileRoute("/changes")({
  validateSearch: z.object({
    fromNews: z.string().optional().catch(undefined),
    who: z.enum(["all", "person", "model"]).optional().catch(undefined),
    since: z.enum(["7", "30", "ever"]).optional().catch(undefined),
  }),
  component: function ChangesRoute() {
    const { t } = useTranslation();
    const { who, since } = Route.useSearch();
    usePageName(t("changes.title"), "history");
    return <ChangesPage who={who ?? "all"} since={since ?? "7"} />;
  },
});
