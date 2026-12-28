import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { crystalParam } from "../features/crystals/choice";
import { NewsPage } from "../features/team-work/NewsPage";

export const Route = createFileRoute("/news")({
  validateSearch: z.object({
    all: z.boolean().optional().catch(undefined),
    crystal: crystalParam,
  }),
  component: function NewsRoute() {
    const { t } = useTranslation();
    const { all } = Route.useSearch();
    usePageName(t("teamwork.news.title"), "bell");
    return <NewsPage all={all ?? false} />;
  },
});
