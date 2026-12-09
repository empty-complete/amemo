// Which atom kinds a person sees in Settings, and how their names are written in every kinds list.
import type { Template } from "../write/proposal";

/** Sentence case for a kind name. Pack vocabularies write labels in lower case («расчёт»), lists show «Расчёт». */
export function sentence(name: string, lang: string): string {
  return name.charAt(0).toLocaleUpperCase(lang) + name.slice(1);
}

/** Kinds the person sees in Settings: «note» (every capture), the preset object kinds (project, document, person, …:
 * family object), the person's own kinds and every kind that holds records. A core or domain-pack kind with no records (agents' «calculation», «decision» on a personal base) is
 * hidden. Its records, the write-side KindPicker and the /kinds catalogue are unaffected. An unknown count shows
 * the kind, so the list never hides memory. */
export function personKinds(types: readonly Template[]): Template[] {
  return types.filter(
    (x) =>
      x.code === "note" || x.family === "object" || x.editable || x.records === undefined || x.records > 0,
  );
}
