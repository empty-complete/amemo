import type { Scope as AuthorScope } from "../search/scope";
import type { MapModel, MapNode } from "./model";

export type { AuthorScope };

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
