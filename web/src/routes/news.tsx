import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { crystalParam } from "../features/crystals/choice";
import { NewsPage } from "../features/news/NewsPage";

export const Route = createFileRoute("/news")({
  validateSearch: z.object({
    item: z.string().optional().catch(undefined),
    all: z.boolean().optional().catch(undefined),
    // «Каталист разобрал» is open: a run in the log of the background work leads to it
    done: z.boolean().optional().catch(undefined),
    crystal: crystalParam,
  }),
  component: function NewsRoute() {
    const { t } = useTranslation();
    const { item, done } = Route.useSearch();
    usePageName(t("nav.news"), "bell");
    return <NewsPage item={item} did={done} />;
  },
});
