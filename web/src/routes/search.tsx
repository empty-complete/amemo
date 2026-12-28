import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { usePageName } from "../app/tabs/names";
import { searchParams } from "../features/search/params";
import { SearchResults } from "../features/search/SearchResults";

export const Route = createFileRoute("/search")({
  validateSearch: searchParams,
  component: function SearchRoute() {
    const { t } = useTranslation();
    const params = Route.useSearch();
    usePageName(params.q.trim() || t("nav.find"), "search");
    return <SearchResults params={params} />;
  },
});
