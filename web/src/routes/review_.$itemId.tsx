import { createFileRoute, redirect } from "@tanstack/react-router";
import { reviewSearch } from "./review";

export const Route = createFileRoute("/review_/$itemId")({
  validateSearch: reviewSearch,
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/news", search: { item: params.itemId }, replace: true });
  },
});
