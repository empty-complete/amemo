/**
 * Whose records a search or the map covers, by current writer: every visible record, the owner's, the models' and
 * agents' except the keeper, or the keeper's own notes. «ai» (agents and keeper together) is the older switch,
 * still accepted in addresses; the dropdown offers the first four.
 */
export const SCOPES = ["all", "mine", "agents", "keeper", "ai"] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_CHOICES = ["all", "mine", "agents", "keeper"] as const satisfies readonly Scope[];
