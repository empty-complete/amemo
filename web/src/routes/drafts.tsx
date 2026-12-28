import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { usePageName } from "../app/tabs/names";
import { DraftsPage } from "../features/drafts/DraftsPage";

export const Route = createFileRoute("/drafts")({
  component: function DraftsRoute() {
    const { t } = useTranslation();
    usePageName(t("drafts.title"), "text");
    return <DraftsPage />;
  },
});
