import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { crystalParam } from "../features/crystals/choice";
import { NewsPage } from "../features/team-work/NewsPage";

export const Route = createFileRoute("/news")({
  validateSearch: z.object({
    all: z.boolean().optional().catch(undefined),
    crystal: crystalParam,
  }),
  component: function NewsRoute() {
    const { all } = Route.useSearch();
    return <NewsPage all={all ?? false} />;
  },
});
