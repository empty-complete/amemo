// What narrows a search: crystals, authors, kinds, tags and the time of the last change. Several of one kind mean
// any of them, tags mean all of them, the time is one.
import { type KindGroup, kindGroupOf } from "../records/kindGroups";
import { periodStart } from "../records/useFilterOptions";

/** The five kinds of filters, always in this order. */
export const FILTERS = ["crystal", "author", "kind", "tag", "when"] as const;
export type FilterOf = (typeof FILTERS)[number];

export interface Chip {
  of: FilterOf;
  /** What the service takes: an id, an author, codes of one kind (with commas), a tag, a word of PERIODS. */
  value: string;
}

/** Kinds of one name and names of one person are one chip. */
const parts = (chip: Chip) =>
  chip.of === "kind" || chip.of === "author" ? chip.value.split(",") : [chip.value];
export const chipId = (chip: Chip) => `${chip.of}:${chip.value}`;
export const same = (a: Chip, b: Chip) => a.of === b.of && parts(a).some((v) => parts(b).includes(v));
export const holds = (chips: readonly Chip[], chip: Chip) => chips.some((c) => same(c, chip));
export const without = (chips: readonly Chip[], chip: Chip) => chips.filter((c) => !same(c, chip));

/** One more; the time takes the place of the time before. */
export const withChip = (chips: readonly Chip[], chip: Chip): Chip[] =>
  holds(chips, chip) ? [...chips] : [...chips.filter((c) => chip.of !== "when" || c.of !== "when"), chip];

const some = (chips: readonly Chip[], of: FilterOf) => {
  const values = chips.filter((c) => c.of === of).flatMap(parts);
  return values.length ? values : undefined;
};
export const authorsOf = (chips: readonly Chip[]) =>
  chips.filter((c) => c.of === "author").map((c) => c.value);
/** An author is a choice for the whole program and narrows records and documents only. */
export const own = (chips: readonly Chip[]) => chips.filter((c) => c.of !== "author");
export const withAuthors = (chips: readonly Chip[], authors: readonly string[]): Chip[] => [
  ...own(chips),
  ...authors.map((value): Chip => ({ of: "author", value })),
];

/** For /find and /search. */
export function narrow(chips: readonly Chip[], now = new Date()) {
  const [when] = some(chips, "when") ?? [];
  return {
    crystal: some(chips, "crystal"),
    author: some(chips, "author"),
    kind: some(chips, "kind"),
    tag: some(chips, "tag"),
    since: (when && periodStart(when, now)?.toISOString()) || undefined,
  };
}

/** How the chips stand in the address of /search; the authors do not. */
export type ChipSearch = { crystal?: string[]; kind?: string[]; tag?: string[]; period?: string };
export const toSearch = (chips: readonly Chip[]): ChipSearch => ({
  crystal: some(chips, "crystal"),
  kind: some(chips, "kind"),
  tag: some(chips, "tag"),
  period: some(chips, "when")?.[0],
});

/** groups: kinds of one name become one chip, however many codes the address has for it. */
export function fromSearch(search: ChipSearch, groups: readonly KindGroup[]): Chip[] {
  const kinds = new Map<unknown, string[]>();
  for (const code of search.kind ?? []) {
    const group = kindGroupOf(groups, code) ?? code;
    kinds.set(group, [...(kinds.get(group) ?? []), code]);
  }
  return [
    ...(search.crystal ?? []).map((value): Chip => ({ of: "crystal", value })),
    ...[...kinds.values()].map((codes): Chip => ({ of: "kind", value: codes.join(",") })),
    ...(search.tag ?? []).map((value): Chip => ({ of: "tag", value })),
    ...(search.period ? [{ of: "when", value: search.period } as const] : []),
  ];
}

/** The same choice on «Все записи». That page knows one crystal and one author of the column for now; the lists of
 * them (crystals, writers) it reads as soon as it has them, and leaves alone till then. */
export function toRecords(chips: readonly Chip[]): Record<string, unknown> {
  const { crystal = [], kind, tag, period } = toSearch(chips);
  const authors = some(chips, "author") ?? [];
  const [only] = authors;
  const column = authors.length === 1 && !!only && ["mine", "agents", "keeper"].includes(only);
  return {
    ...(crystal.length > 1 ? { crystals: crystal } : { crystal: crystal[0] }),
    ...(kind ? { kind, target: "atom" } : {}),
    tag,
    period,
    ...(column ? { author: only === "keeper" ? "library,keeper" : only } : {}),
    ...(authors.length && !column ? { writers: authors } : {}),
  };
}
