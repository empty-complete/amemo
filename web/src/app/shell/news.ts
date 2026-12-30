import { useQuery } from "@tanstack/react-query";
import { needs } from "../../features/news/state";

/** One count for the page, the column and the button that opens it. */
export function useNewsCount(): number {
  return useQuery(needs).data?.count ?? 0;
}
