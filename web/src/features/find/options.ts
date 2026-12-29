// What one can narrow by, with its names: the options of the window and of the button «Фильтры», and the chips of
// both. Crystals by name, authors as they stand in the column and then people, kinds by name, tags by use, periods.
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { agentName, isCatalyst, programOf } from "../../ui/format";
import type { IconName } from "../../ui/icons";
import { siteNames, useSiteGrants } from "../cloud/siteNames";
import { sortCrystals } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { type KindGroup, kindGroupOf, kindGroups } from "../records/kindGroups";
import { AUTHORS, PERIODS } from "../records/useFilterOptions";
import { type Chip, type FilterOf, same } from "./chips";
import { type Met, NOBODY, usePeople } from "./people";
import "./i18n/load";

export interface Option {
  chip: Chip;
  name: string;
  icon: IconName | "catalyst";
  /** Other names the letters find it by. */
  also?: readonly string[];
}
export type Options = Record<FilterOf, readonly Option[]>;
const option = (
  of: FilterOf,
  value: string,
  name: string,
  icon: Option["icon"],
  also?: readonly string[],
): Option => ({ chip: { of, value }, name, icon, also });

export const FILTER_ICON: Record<FilterOf, IconName> = {
  crystal: "crystal",
  author: "user",
  kind: "text",
  tag: "tag",
  when: "calendar",
};
/** As they are called beside the tree. */
const SCOPE: Record<(typeof AUTHORS)[number], string> = {
  mine: "search.scope_mine",
  agents: "search.scope_agents",
  keeper: "search.scope_keeper",
  others: "picker.others",
};

/** Choosing a person never selects everybody who used the same program. */
function writers(people: readonly Met[], lang: string, sites: ReadonlyMap<string, string>) {
  const programs = new Set<string>();
  const authors: Option[] = [];
  for (const p of people) {
    const ids = p.writers.filter((id) => id.startsWith("person:"));
    if (ids.length) authors.push(option("author", ids.join(","), p.shown, "user"));
    for (const id of p.writers) {
      if (id.startsWith("model:") && !isCatalyst(id)) programs.add(programOf(id));
    }
  }
  for (const id of programs) authors.push(option("author", id, sites.get(id) ?? agentName(id, lang), "user"));
  return authors;
}

export interface Named {
  options: Options;
  /** The name of a chip, also before the lists have come. */
  nameOf: (chip: Chip) => string;
  groups: readonly KindGroup[];
}

/** wanted: the options are on the screen; a chip with a person asks for the people alone. */
export function useOptions(wanted: boolean, chips: readonly Chip[]): Named {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const crystals = useQuery(q.crystals()).data?.crystals;
  const vocab = useKindVocab().data;
  const tags = useQuery({ ...q.tagsAll(), enabled: wanted }).data;
  const wantsNames = wanted || chips.some((c) => c.of === "author" && c.value.includes(":"));
  const people = usePeople(wantsNames) ?? NOBODY;
  const ids = useMemo(
    () => [
      ...people.flatMap((p) => p.writers.map(programOf)),
      ...chips.filter((c) => c.of === "author").map((c) => c.value),
    ],
    [people, chips],
  );
  const grants = useSiteGrants(ids.some((id) => id.startsWith("model:cloud-")));
  const sites = useMemo(() => siteNames(ids, grants, lang), [ids, grants, lang]);
  const groups = useMemo(() => kindGroups(vocab, lang), [vocab, lang]);
  const options = useMemo(
    (): Options => ({
      crystal: sortCrystals(crystals ?? [], lang).map((c) =>
        option("crystal", c.id, c.name, c.remote ? "cloud" : "crystal"),
      ),
      author: [
        ...AUTHORS.map((v) => option("author", v, t(SCOPE[v]), v === "keeper" ? "catalyst" : "user")),
        ...writers(people, lang, sites),
      ],
      kind: groups.map((g) => option("kind", g.codes.join(","), g.label, "text", g.also)),
      tag: [...(tags ?? [])]
        .sort((a, b) => b.count - a.count)
        .map(({ tag }) => option("tag", tag, tag, "tag")),
      when: PERIODS.map((v) => option("when", v, t(`picker.${v}`), "calendar")),
    }),
    [crystals, people, groups, tags, lang, sites, t],
  );
  const nameOf = useCallback(
    (chip: Chip) => {
      const known = options[chip.of].find((o) => same(o.chip, chip))?.name;
      if (known) return known;
      const [first = ""] = chip.value.split(",", 1);
      if (chip.of === "crystal") return t("find.by.crystal");
      if (chip.of === "author") return sites.get(first) ?? agentName(first, lang);
      return (chip.of === "kind" && kindGroupOf(groups, first)?.label) || chip.value;
    },
    [options, groups, lang, sites, t],
  );
  return { options, nameOf, groups };
}
