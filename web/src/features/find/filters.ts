// «Фильтры» in the window: the five kinds, then the values of one; letters look through the values of all of them.
import type { TFunction } from "i18next";
import { type Chip, chipId, FILTERS, type FilterOf, holds } from "./chips";
import { begins } from "./lit";
import { FILTER_ICON, type Options } from "./options";
import type { Group } from "./rows";

/** As many values of a kind stand there at once; the letters find the rest. */
const VALUES = 60;

/** of: the kind whose values are looked at, null — not chosen yet. */
export function filterGroups(
  options: Options,
  chips: readonly Chip[],
  of: FilterOf | null,
  letters: string,
  t: TFunction,
): Group[] {
  if (!of && !letters) {
    const kinds = FILTERS.map((x) => ({
      id: `by:${x}`,
      icon: FILTER_ICON[x],
      name: t(`find.by.${x}`),
      into: x,
    }));
    if (chips.length < 2) return [{ id: "by", rows: kinds }];
    const clear = { id: "clear", icon: "cross" as const, name: t("filters.clear"), clear: true };
    return [
      { id: "by", rows: kinds },
      { id: "last", last: true, rows: [clear] },
    ];
  }
  const fits = (name: string) => !letters || begins(name, letters);
  return (of ? [of] : FILTERS).flatMap((x): Group[] => {
    const rows = options[x]
      .filter((o) => fits(o.name) || o.also?.some(fits))
      .slice(0, VALUES)
      .map((o) => ({
        id: chipId(o.chip),
        icon: o.icon,
        name: o.name,
        chip: o.chip,
        on: holds(chips, o.chip),
      }));
    // the name of the kind stands in the field already when it was chosen there
    return rows.length ? [{ id: x, name: of ? undefined : t(`find.by.${x}`), rows }] : [];
  });
}
