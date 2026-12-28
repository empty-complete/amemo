import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { BundlesPage } from "../features/bundles/BundlesPage";

export const Route = createFileRoute("/bundles")({
  validateSearch: z.object({ tab: z.enum(["export", "import"]).optional().catch(undefined) }),
  component: function Bundles() {
    const { t } = useTranslation();
    const { tab } = Route.useSearch();
    usePageName(t("bundles.title"), "down");
    return <BundlesPage tab={tab} />;
  },
});
