import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { useRightsNotice } from "../../features/rights/rights";

/** How much waits at «Новое»: unread of every crystal (of a cloud one — from the last exchange) and a changed right.
 * The column writes the number, the fold button wears a dot while the column is closed. */
export function useNewsCount(): number {
  const crystals = useQuery(q.crystals());
  const told = useRightsNotice() ? 1 : 0;
  return (crystals.data?.crystals ?? []).reduce((n, c) => n + (c.unread ?? 0), told);
}
