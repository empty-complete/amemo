// What the signed-in person may open in the settings: the session and the gate of «Приложения», read in one place for
// the menu, the search and the pages.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { q } from "../../api/queries";
import { useCanConnect } from "../connections/connections";
import { metNeeds, type Need } from "./places";

/** known — the session has answered; until then a place that is not open yet is awaited, not refused. */
export function useNeeds(): { met: ReadonlySet<Need>; known: boolean } {
  const session = useQuery(q.session());
  const connect = useCanConnect();
  const met = useMemo(() => metNeeds(session.data, connect), [session.data, connect]);
  return { met, known: !session.isPending };
}
