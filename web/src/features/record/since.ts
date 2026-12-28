// Who has written a record since a text was begun over it: the line of that text names them (FINAL 11.1).
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { type VersionPerson, versionsQ } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { isAmemo } from "../../ui/format";
import { ownLine } from "../versions/tree";
import { personName } from "../versions/words";

type View = components["schemas"]["RecordView"];

/** Each name once, the last one first; an empty list: nobody is known. from: the revision the text began from; none:
 * it needs no word. */
export function useSince(saved: View | undefined, from: number | undefined): string[] {
  const { t } = useTranslation();
  const steps = saved && from ? saved.revision - from : 0;
  const { data: graph } = useQuery({ ...versionsQ.graph(saved?.ref ?? ""), enabled: steps > 1 });
  if (!saved || !from || steps < 1) return [];
  const { writer, person, observed_model, effort } = saved.credit ?? {};
  const last: VersionPerson = {
    name: person?.name ?? null,
    others: false,
    agent: writer,
    observed_model,
    effort,
  };
  const line = graph && ownLine(graph, saved.ref)?.id;
  const later = graph?.nodes.filter((n) => n.line === line && n.n > from && !n.technical).map((n) => n.who);
  // an update of amemo that only changed the form is nobody's text
  const wrote = later?.length ? later : [last];
  const known = wrote.filter((who) => who.name || (who.agent && !isAmemo(who.agent)));
  return [...new Set(known.map((who) => personName(t, who)))];
}
