import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { DocumentsPage } from "../features/documents/DocumentsPage";
import { Question } from "../features/news/Question";

export const Route = createFileRoute("/documents")({
  validateSearch: z.object({
    fromNews: z.string().optional().catch(undefined),
    question: z.string().optional().catch(undefined),
  }),
  component: function DocumentsRoute() {
    const { t } = useTranslation();
    usePageName(t("nav.documents"), "file");
    const { fromNews, question } = Route.useSearch();
    const page = <DocumentsPage />;
    return fromNews && question ? (
      <Question from={fromNews} name={question}>
        {page}
      </Question>
    ) : (
      page
    );
  },
});
