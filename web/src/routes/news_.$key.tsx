import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { Values } from "../features/news/Values";

export const Route = createFileRoute("/news_/$key")({
  validateSearch: z.object({ fromNews: z.string().optional().catch(undefined) }),
  component: function ValuesRoute() {
    const { t } = useTranslation();
    const { key } = Route.useParams();
    const { fromNews } = Route.useSearch();
    usePageName(t("nav.news"), "bell");
    return <Values item={key} from={fromNews} />;
  },
});
