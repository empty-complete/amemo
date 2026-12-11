/**
 * Whose records a search or the map covers, by original author: every visible record, the owner's, the models' and
 * agents' except the keeper, or the keeper's own notes. «ai» (agents and keeper together) is the older switch,
 * still accepted in addresses; the dropdown offers the first four.
 */
export const SCOPES = ["all", "mine", "agents", "keeper", "ai"] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_CHOICES = ["all", "mine", "agents", "keeper"] as const satisfies readonly Scope[];

/**
 * Keyboard shortcut of the search field: a leading `!` switches the search to Mine and leaves the query.
 * A quoted initial `!` ("!…") and a trailing `!` stay literal punctuation; there are no word aliases.
 */
export function readScope(text: string): { q: string; scope: Scope | null } {
  const start = text.trimStart();
  if (!start.startsWith("!")) return { q: text, scope: null };
  return { q: start.slice(1).trimStart(), scope: "mine" };
}
