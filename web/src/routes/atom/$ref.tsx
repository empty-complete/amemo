import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { RecordPage } from "../../features/record/RecordPage";

export const Route = createFileRoute("/atom/$ref")({
  // view необязателен: ссылка на запись (recordPath) открывает её в виде для человека
  validateSearch: z.object({ view: z.enum(["human", "source", "agent"]).optional().catch(undefined) }),
  component: function AtomRoute() {
    const { ref } = Route.useParams();
    const { view } = Route.useSearch();
    return <RecordPage recordRef={ref} view={view ?? "human"} />;
  },
});
