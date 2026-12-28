import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { usePageName } from "../app/tabs/names";
import { DocumentsPage } from "../features/documents/DocumentsPage";

export const Route = createFileRoute("/documents")({
  component: function DocumentsRoute() {
    const { t } = useTranslation();
    usePageName(t("nav.documents"), "file");
    return <DocumentsPage />;
  },
});
