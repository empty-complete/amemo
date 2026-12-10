// Role of a thought in the semantic graph (rules graph-roles/1): pure helpers over /graph/roles, no DOM.
import type { components } from "../../api/schema";
import type { Scope as AuthorScope } from "../search/scope";
import type { MapModel, MapNode } from "./model";

type Roles = components["schemas"]["GraphRoles"];

export type { AuthorScope };

export interface Role {
  stage: "seed" | "sprout" | "tree";
  /** Distinct verified semantic neighbours (manual and accepted links). */
  neighbours: number;
  /** Neighbours only through old machine links without a review record; not counted. */
  unreviewed: number;
  group: { id: string; size: number } | null;
  core: { size: number } | null;
  bridge: { cyclicGroups: number; parts: number } | null;
}

/** The role of one atom in the summary; null — the atom is outside the scope or roles are not loaded. */
export function roleOf(roles: Roles | undefined, ref: string): Role | null {
  const node = roles?.nodes.find((n) => n.ref === ref);
  if (!roles || !node) return null;
  const group = roles.cyclic_blocks.find((b) => b.atoms.includes(ref));
  const core = roles.tight_cores.find((c) => c.atoms.includes(ref));
  const bridge = roles.bridges.find((b) => b.ref === ref);
  return {
    stage: node.stage,
    neighbours: node.neighbours,
    unreviewed: node.unreviewed_neighbours,
    group: group ? { id: group.id, size: group.size } : null,
    core: core ? { size: core.size } : null,
    bridge: bridge ? { cyclicGroups: bridge.cyclic_groups, parts: bridge.parts_after_removal } : null,
  };
}

/** Plain statistics of the scope for the owner. */
export function vaultStats(roles: Roles) {
  return {
    atoms: roles.totals.atoms,
    pairs: roles.totals.pairs,
    isolated: roles.totals.isolated,
    groups: roles.cyclic_blocks.length,
    twoCore: roles.totals.two_core_atoms,
    tightCore: roles.totals.tight_core_atoms,
    bridges: roles.bridges.length,
    unreviewed: roles.totals.unreviewed_pairs,
  };
}

const KEEP: Record<AuthorScope, MapNode["author"][] | null> = {
  all: null,
  mine: ["owner"],
  agents: ["agent"],
  keeper: ["keeper"],
  ai: ["agent", "keeper"],
};

/** Records outside the author scope (objects too), hidden on the same full map with their links. The renderers keep
 * them in the layout, so visible nodes stay exactly where they are in All. */
export function authorHidden(model: MapModel, scope: AuthorScope): Set<string> {
  const keep = KEEP[scope];
  const out = new Set<string>();
  if (!keep) return out;
  for (const s of model.nodes) if (!keep.includes(s.author)) out.add(s.id);
  return out;
}
