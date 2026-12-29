// «Окрестность» (FINAL 5.3): the record in the middle and the nearest ones around it. A press on one opens it, and the
// panel stays. Which of them are linked with each other comes a moment later.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { drawTitle } from "../../ui/textMarks";
import { above, MIDDLE, type Neighbour, pairsOf, type Spot, spotsOf } from "./neighbours";
import { recordPath } from "./ref";
import "./i18n/load";
import "./page.css";

/** A record with hundreds of links is seen from the other end of each. */
const NEAREST = 100;

/** The graph of one record has the way to its neighbours, not those between them: each of them is asked. */
function usePairs(refs: readonly string[]): [number, number][] {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["graph", "around", refs],
    enabled: refs.length > 1,
    staleTime: 60_000,
    queryFn: async () => {
      const ask = (ref: string) => qc.fetchQuery(q.graph({ ref, depth: 1, limit: NEAREST }));
      const graphs = await Promise.all(refs.map((ref) => ask(ref).catch(() => null)));
      const edges = graphs.flatMap((graph) => graph?.edges ?? []);
      return pairsOf(refs, edges);
    },
  });
  return data ?? [];
}

export function Around({ neighbours }: { neighbours: readonly Neighbour[] }) {
  const { t } = useTranslation();
  const spots = spotsOf(neighbours.length);
  const pairs = usePairs(neighbours.map((x) => x.ref));
  const line = (key: string, a: Spot, b: Spot) => <line key={key} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
  return (
    <div className="around">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {spots.map((at, i) => line(`${i}`, MIDDLE, at))}
        {pairs.map(([a, b]) => spots[a] && spots[b] && line(`${a} ${b}`, spots[a], spots[b]))}
      </svg>
      <span className="around__me" style={{ left: `${MIDDLE.x}%`, top: `${MIDDLE.y}%` }} />
      <ul aria-label={t("page.panel.around")}>
        {neighbours.map(({ ref, label }, i) => {
          const at = spots[i] ?? MIDDLE;
          return (
            <li key={ref} data-up={above(at) || undefined} style={{ left: `${at.x}%`, top: `${at.y}%` }}>
              <Link {...recordPath(ref)}>
                <span className="around__point" />
                <span className="around__name" data-tip="">
                  {drawTitle(label).replaceAll("№ ", "№\u00a0")}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
