/** Whose records a search covers, by original author: every visible record, the owner's, or a model's. */
export const SCOPES = ["all", "mine", "ai"] as const;
export type Scope = (typeof SCOPES)[number];

/**
 * Keyboard shortcut of the search field: a leading `!` switches the search to Mine and leaves the query.
 * A quoted initial `!` ("!…") and a trailing `!` stay literal punctuation; there are no word aliases.
 */
export function readScope(text: string): { q: string; scope: Scope | null } {
  const start = text.trimStart();
  if (!start.startsWith("!")) return { q: text, scope: null };
  return { q: start.slice(1).trimStart(), scope: "mine" };
}
