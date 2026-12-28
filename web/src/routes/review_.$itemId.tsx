import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { usePageName } from "../app/tabs/names";
import { ReviewPage } from "../features/review/ReviewPage";
import { reviewSearch } from "./review";

export const Route = createFileRoute("/review_/$itemId")({
  validateSearch: reviewSearch,
  component: function ReviewItemRoute() {
    const { itemId } = Route.useParams();
    const s = Route.useSearch();
    const { t } = useTranslation();
    usePageName(t("review.title"), "check");
    return (
      <ReviewPage
        itemId={itemId}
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
