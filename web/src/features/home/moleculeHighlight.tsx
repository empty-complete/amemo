import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import "./molecule.css";

/** Named group to highlight on the map: ?molecule=<uuid> next to the usual ?center (agreed with the map side).
 * Only members already on the map are highlighted, with the real links listed by GET /molecules/{id}: no new
 * nodes, no invented edges, no re-layout, no camera or selection change. A dissolved or missing group highlights
 * nothing. Mount: const group = useMoleculeHighlight(); <MemoryMap group={group} …/> — MemoryMap narrows it to the visible
 * members and draws the badge. */
export type MoleculeHighlight = {
  id: string | null;
  name: string | null;
  members: ReadonlySet<string>;
  links: ReadonlySet<string>;
  state: "none" | "loading" | "active" | "gone";
};

const EMPTY: ReadonlySet<string> = new Set();
export const linkKey = (src: string, dst: string) => (src < dst ? `${src}|${dst}` : `${dst}|${src}`);

export function useMoleculeHighlight(): MoleculeHighlight {
  const id = useRouterState({
    select: (s) => (s.location.search as { molecule?: string }).molecule ?? null,
  });
  const m = useQuery({ ...q.molecule(id ?? ""), enabled: !!id, retry: false });
  if (!id) return { id: null, name: null, members: EMPTY, links: EMPTY, state: "none" };
  if (m.isPending) return { id, name: null, members: EMPTY, links: EMPTY, state: "loading" };
  if (m.data?.state !== "active")
    return { id, name: m.data?.name ?? null, members: EMPTY, links: EMPTY, state: "gone" };
  return {
    id,
    name: m.data.name,
    members: new Set(m.data.members.filter((x) => !x.hidden).map((x) => x.ref)),
    links: new Set([...m.data.links, ...m.data.provenance].map((l) => linkKey(l.src, l.dst))),
    state: "active",
  };
}

/** Small label over the map: «Group: name · N on this map» with Clear (replace, so Back is not polluted). shown — the
 * members actually highlighted (on this map and visible in the author scope). */
export function MoleculeBadge({ highlight, shown }: { highlight: MoleculeHighlight; shown: number }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (highlight.state === "none" || highlight.state === "loading") return null;
  const clear = () =>
    navigate({ to: ".", search: (s: object) => ({ ...s, molecule: undefined }) as never, replace: true });
  return (
    <div className="molecule-badge" role="status" data-shown={shown}>
      <span>
        {highlight.state === "active"
          ? t("derived.map_badge", { name: highlight.name, count: shown, total: highlight.members.size })
          : t("derived.map_gone")}
      </span>
      <button type="button" onClick={clear}>
        {t("derived.map_clear")}
      </button>
    </div>
  );
}
