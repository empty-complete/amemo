// Kinds as a person names them. A pack may bring a kind with the name of another one («изделие» of the main
// set and of a domain pack): in a filter they are one line that finds both, in a choice two, each with its
// origin.
import type { TFunction } from "i18next";
import type { components } from "../../api/schema";
import { pickText } from "../../ui/lang";
import { sentence } from "../kinds/shown";
import "./i18n/load";

type Entry = components["schemas"]["VocabEntry"];

export type KindGroup = {
  /** The name with a capital letter. */
  label: string;
  codes: string[];
  packs: string[];
  /** Other words for the same kinds: reviewed aliases, their names in other crystals. */
  also: string[];
  /** Codes of the aliases: an old link may carry one. */
  aliases: string[];
};

const nameOf = (kind: Entry, lang: string) => pickText(kind.label, lang) || kind.code;

/** One line for every name, sorted by it. A code stays in one: the first name wins, the main crystal's. */
export function kindGroups(vocab: readonly Entry[] | undefined, lang: string): KindGroup[] {
  const low = (word: string) => word.toLocaleLowerCase(lang);
  const names = new Map<string, KindGroup>();
  const codes = new Map<string, KindGroup>();
  for (const kind of vocab ?? []) {
    const name = nameOf(kind, lang);
    let group = codes.get(kind.code) ?? names.get(low(name));
    if (!group) {
      group = { label: sentence(name, lang), codes: [], packs: [], also: [], aliases: [] };
      names.set(low(name), group);
    }
    if (!codes.has(kind.code)) {
      group.codes.push(kind.code);
      codes.set(kind.code, group);
    }
    if (kind.pack && !group.packs.includes(kind.pack)) group.packs.push(kind.pack);
    const words = [group.label, ...group.also].map(low);
    for (const alias of kind.aliases ?? [])
      if (!group.aliases.includes(alias.code)) group.aliases.push(alias.code);
    for (const word of [name, ...(kind.aliases ?? []).map((a) => pickText(a.label, lang))])
      if (word && !words.includes(low(word))) {
        words.push(low(word));
        group.also.push(word);
      }
  }
  const order = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  return [...names.values()].sort((a, b) => order.compare(a.label, b.label));
}

/** The line a code belongs to: by the code itself, else by an alias of it. */
export function kindGroupOf(groups: readonly KindGroup[], code: string): KindGroup | undefined {
  return groups.find((g) => g.codes.includes(code)) ?? groups.find((g) => g.aliases.includes(code));
}

/** Where a kind comes from, in words; a domain pack goes by its own name. */
export function packName(pack: string, t: TFunction): string {
  return pack === "core" ? t("picker.pack_core") : pack === "mine" ? t("picker.pack_mine") : pack;
}

/** Kinds to choose from, one line each; origin is there only when another kind has the same name. */
export function kindRows(vocab: readonly Entry[] | undefined, lang: string, t: TFunction) {
  const groups = kindGroups(vocab, lang);
  const packs = new Map((vocab ?? []).map((kind) => [kind.code, kind.pack ?? ""]));
  return groups.flatMap((g) =>
    g.codes.map((code) => ({
      code,
      label: g.label,
      origin: g.codes.length > 1 ? packName(packs.get(code) || code, t) : undefined,
    })),
  );
}
