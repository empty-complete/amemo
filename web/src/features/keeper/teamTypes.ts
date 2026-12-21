import type { components } from "../../api/schema";
export type Team = components["schemas"]["TeamState"];
export type Definition = components["schemas"]["TeamDefinition"];
type Draft<T> = T extends unknown ? Omit<T, "generation"> : never;
export type Change = Draft<components["schemas"]["TeamChange"]>;
export type EditorProps = { team: Team; review: (change: Change) => void };
