// What the team server's role table refuses the signed-in member (Session.off): the interface leaves it out instead
// of failing when clicked. Empty on a member's own amemo and on a personal service.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { q } from "../../api/queries";

export function useOff(): Set<string> {
  const session = useQuery(q.session());
  const off = session.data?.off;
  return useMemo(() => new Set(off ?? []), [off]);
}
