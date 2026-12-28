import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { usePageName } from "../app/tabs/names";
import { BasePage } from "../features/base/BasePage";
import "../features/records/records.css";

export const Route = createFileRoute("/base")({
  component: function BaseRoute() {
    const { t } = useTranslation();
    usePageName(t("nav.base"), "crystal");
    return <BasePage />;
  },
});
