import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { ReviewPage } from "../features/review/ReviewPage";

export const reviewSearch = z.object({
  q: z.string().optional().catch(undefined),
  reason: z.string().optional().catch(undefined),
  state: z.enum(["open", "done"]).optional().catch(undefined),
  group: z.enum(["source", "time", "reason"]).optional().catch(undefined),
  object: z.string().optional().catch(undefined),
  about: z.string().optional().catch(undefined),
  who: z.enum(["model"]).optional().catch(undefined),
  crystal: z.string().optional().catch(undefined),
  folder: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/review")({
  validateSearch: reviewSearch,
  component: function ReviewRoute() {
    const s = Route.useSearch();
    const { t } = useTranslation();
    usePageName(t("review.title"), "check");
    return (
      <ReviewPage
        query={s.q}
        reason={s.reason}
        state={s.state ?? "open"}
        group={s.group}
        object={s.object}
        about={s.about}
        who={s.who}
        crystal={s.crystal}
        folder={s.folder}
      />
    );
  },
});
