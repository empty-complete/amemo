import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { DocumentsPage } from "../features/documents/DocumentsPage";

const Question = lazy(() => import("../features/news/Question"));

export const Route = createFileRoute("/documents")({
  validateSearch: z.object({
    fromNews: z.string().optional().catch(undefined),
    question: z.string().optional().catch(undefined),
  }),
  component: function DocumentsRoute() {
    const { t } = useTranslation();
    usePageName(t("nav.documents"), "file");
    const { fromNews, question } = Route.useSearch();
    return (
      <>
        {fromNews && question && (
          <Suspense fallback={null}>
            <Question from={fromNews} name={question} />
          </Suspense>
        )}
        <DocumentsPage />
      </>
    );
  },
});
