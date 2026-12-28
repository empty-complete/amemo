// Who has written a record since a text was begun over it: the line of that text names them (FINAL 11.1).
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { type VersionPerson, versionsQ } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { isAmemo } from "../../ui/format";
import { ownLine } from "../versions/tree";
import { personName } from "../versions/words";

type View = components["schemas"]["RecordView"];

export interface Since {
  /** Each name once, the last one first; an empty list: nobody is known. */
  since: string[];
  /** The person did it: they put another text in the place of the one it was typed over. */
  mine: boolean;
}

/** from: the revision the text began from; none: it needs no word. */
export function useSince(saved: View | undefined, from: number | undefined): Since {
  const { t } = useTranslation();
  const me = useQuery(q.session()).data;
  const list = useQuery(q.crystals()).data?.crystals;
  const steps = saved && from ? saved.revision - from : 0;
  const { data: graph } = useQuery({ ...versionsQ.graph(saved?.ref ?? ""), enabled: steps > 1 });
  if (!saved || !from || steps < 1) return { since: [], mine: false };
  const { writer, person, observed_model, effort } = saved.credit ?? {};
  const last: VersionPerson = {
    name: person?.name ?? null,
    uid: person?.uid,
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
  // in a crystal nobody else writes to, a person is the one who types here, with a name or without
  const alone = !me?.role && !!list && !list.find((c) => c.id === saved.crystal?.id)?.remote;
  const own = (who: VersionPerson) => {
    if (who.agent && !who.agent.startsWith("person:")) return false;
    return who.uid ? who.uid === me?.person?.uid : alone;
  };
  const others = known.filter((who) => !own(who));
  return {
    since: [...new Set(others.map((who) => personName(t, who)))],
    mine: known.length > 0 && !others.length,
  };
}
