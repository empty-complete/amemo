// The options of the one picker of the lists (FilterField): crystals, kinds, tags, projects, authors,
// statuses and the period, with the numbers of records where the service counts them. They load when the list
// opens, or for a chosen chip that needs its name.
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LIVE, q } from "../../api/queries";
import type { components } from "../../api/schema";
import type { ChipGroup, ChipOption } from "../../ui/ChipField";
import { type LangString, langOf, pickText } from "../../ui/lang";
import { sortCrystals } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { useDebounced } from "../write/Suggest";
import { type KindGroup, kindGroupOf, kindGroups, packName } from "./kindGroups";
import { periodStart } from "./period";
import "./i18n/load";

export type Status = components["schemas"]["Status"];
export const STATUSES: Status[] = [
  "verified",
  "auto_verified",
  "needs_review",
  "draft",
  "rejected",
  "deprecated",
  "superseded",
];
export const AUTHORS = ["mine", "agents", "keeper", "others"] as const;
export type Author = (typeof AUTHORS)[number];
export const PERIODS = ["today", "week", "month", "year"] as const;

/** The groups of the list, always in this order. */
export const FILTERS = ["crystal", "kind", "tag", "project", "author", "status", "period"] as const;
export type FilterName = (typeof FILTERS)[number];

/** Plain lists of what is chosen; an empty or absent one filters nothing. Records have any of the kinds,
 * authors and statuses, and all of the tags. */
export type FilterValue = {
  /** ids; or «mine» (the crystals without a server) or «all», each of them alone */
  crystal?: string[];
  /** codes; kinds of one name come together */
  kind?: string[];
  tag?: string[];
  /** refs of the project records */
  project?: string[];
  author?: Author[];
  status?: Status[];
  /** at most one: a word of PERIODS or a day («2026-12-01»); periodStart gives its moment */
  period?: string[];
};

export { listStart, periodStart } from "./period";

const SOURCES = new Set(["vocab", "record", "records", "crystals"]);

/** Keep the initial choices for instant local filtering. Ask only the groups the service cut short. */
export function useRecordCounts(query: Parameters<typeof q.recordCounts>[0], text: string) {
  const counts = useQuery({
    ...q.recordCounts(query),
    enabled: !!query.by,
    placeholderData: keepPreviousData,
  });
  const cut = Object.entries(counts.data ?? {})
    .filter(([, page]) => page.more)
    .map(([name]) => name)
    .join(",");
  const typed = text.trim();
  const debounced = useDebounced(typed);
  const [asked, ask] = useState("");
  // The previous counts still describe the open menu while a choice refreshes both requests.
  const search = !!(query.by && cut && typed);
  const active = search && !!asked;
  const matches = useQuery({
    ...q.recordCounts({ ...query, by: active ? cut : "", q: active ? asked : undefined }),
    enabled: active,
    placeholderData: keepPreviousData,
  });
  // A complete answer also covers any longer spelling that contains the same letters.
  const covered =
    active &&
    typed.includes(asked) &&
    !!matches.data &&
    !matches.isPlaceholderData &&
    Object.values(matches.data).every((page) => !page.more);
  useEffect(() => {
    if (!search) ask("");
    else if (!covered && typed === debounced) ask(typed);
  }, [search, typed, debounced, covered]);
  const items = (field: keyof components["schemas"]["RecordCounts"]) => {
    const base = counts.data?.[field]?.items ?? [];
    const found = active && matches.data?.[field];
    if (!found) return base;
    return [...new Map([...base, ...found.items].map((r) => [r.id, r] as const)).values()];
  };
  const requests = active ? [counts, matches] : [counts];
  return { counts, items, requests, waiting: search && !covered && typed !== asked };
}

export function useFilterOptions({
  fields,
  value,
  opened,
  text,
  onDay,
  crystal,
  authors,
}: {
  fields: readonly FilterName[];
  value: FilterValue;
  /** The list is open: everything it offers is needed. */
  opened: boolean;
  text: string;
  /** «С даты…» was picked: ask for the day. */
  onDay: () => void;
  /** The crystal of the screen: its kinds, tags and projects; none — of all crystals. */
  crystal?: string | null;
  /** How many records each author has, when the screen knows. */
  authors?: Partial<Record<Author, number>>;
}): { groups: ChipGroup[]; kinds: KindGroup[]; loading: boolean; error: boolean; retry: () => void } {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const qc = useQueryClient();
  const has = (name: FilterName) => fields.includes(name);
  /** The group is offered, and either the list is open or a chip waits for its name. */
  const needs = (name: FilterName) => has(name) && (opened || !!value[name]?.length);

  const places = value.crystal ?? [];
  const mine = places.includes("mine");
  const list = useQuery({ ...q.crystals(), enabled: needs("crystal") || needs("kind") || mine });
  const crystals = list.data?.crystals ?? [];
  const selected = places.includes("all") || !places.length ? undefined : places;
  const inside = mine ? crystals.flatMap((c) => (c.remote ? [] : [c.id])) : selected;
  const one = crystal ?? (inside?.length === 1 ? inside[0] : null);
  const vocab = useKindVocab(one ?? null, needs("kind"));
  const by = (["kind", "tag", "project"] as const).filter(has).join(",");
  const period = value.period?.[0];
  const { counts, items, requests, waiting } = useRecordCounts(
    {
      by: opened && (!mine || inside?.length) ? by : "",
      crystal: crystal ?? inside,
      kind: value.kind,
      tag: value.tag,
      author: value.author,
      status: value.status?.length ? value.status : LIVE,
      project: value.project,
      since: period ? periodStart(period)?.toISOString() : undefined,
    },
    text,
  );
  const projects = items("project");
  const missing = (value.project ?? []).filter((id) => !projects.some((p) => p.id === id));
  const names = useQueries({ queries: missing.map((id) => ({ ...q.record(id), enabled: has("project") })) });
  const kinds = kindGroups(vocab.data, lang);
  const counted = !!counts.data?.kind;
  const records = new Map(items("kind").map((r) => [r.id, r.n]));

  // a chosen value without an option (yet) keeps its chip: «…» while the answer is on its way, then the value
  const named = (name: FilterName, options: ChipOption[], waits: boolean, chip: (text: string) => string) => {
    const known = new Set(options.map((o) => o.id));
    for (const v of (value[name] ?? []) as readonly string[])
      if (!known.has(`${name}:${v}`))
        options.push({ id: `${name}:${v}`, text: v, chip: chip(waits ? "…" : v), rare: true });
    return options;
  };
  const build: Record<FilterName, () => ChipOption[]> = {
    crystal: () => {
      if (crystals.length < 2 && !value.crystal?.length) return [];
      const each = sortCrystals(crystals, lang).map((c) => ({
        id: `crystal:${c.id}`,
        text: c.name,
        chip: t("picker.crystal", { name: c.name }),
        note: c.remote ? t("picker.cloud") : undefined,
      }));
      // without a cloud crystal «Мои» and «Все» are the same
      const cloud = crystals.some((c) => c.remote) || value.crystal?.includes("mine");
      const whole = [
        ...(cloud ? [{ id: "crystal:mine", text: t("picker.mine") }] : []),
        { id: "crystal:all", text: t("crystals.all") },
      ];
      return named("crystal", [...whole, ...each], list.isLoading, (name) => t("picker.crystal", { name }));
    },
    kind: () => {
      const known = kinds.map((g) => {
        const count = g.codes.reduce((n, code) => n + (records.get(code) ?? 0), 0);
        const origins = g.packs.map((pack) => packName(pack, t)).join(", ");
        return {
          id: `kind:${g.codes[0]}`,
          text: g.label,
          note: g.also.join(", ") || undefined,
          hint: g.codes.length > 1 ? `${g.label}: ${origins}` : undefined,
          count: counted ? count : undefined,
          rare: counted && count === 0,
        };
      });
      const lost = (value.kind ?? []).filter((code) => !kindGroupOf(kinds, code));
      const chip = (code: string) => (vocab.data || vocab.isError ? code : "…");
      return [
        ...known,
        ...lost.map((code) => ({ id: `kind:${code}`, text: code, chip: chip(code), rare: true })),
      ];
    },
    tag: () =>
      named(
        "tag",
        items("tag").map((x) => ({ id: `tag:${x.id}`, text: `#${x.id}`, count: x.n })),
        false,
        (tag) => `#${tag}`,
      ),
    project: () => [
      ...projects.map((p) => ({
        id: `project:${p.id}`,
        text: p.name ?? p.id,
        chip: t("picker.project", { name: p.name ?? p.id }),
        count: p.n,
      })),
      ...missing.map((id, i) => {
        const payload = names[i]?.data?.payload as { label?: LangString } | undefined;
        const name = pickText(payload?.label, lang) || (names[i]?.isLoading ? "…" : id);
        return { id: `project:${id}`, text: name, chip: t("picker.project", { name }), rare: true };
      }),
    ],
    author: () =>
      AUTHORS.map((author) => ({
        id: `author:${author}`,
        text: author === "others" ? t("picker.others") : t(`search.scope_${author}`),
        hint: author === "others" ? t("picker.others_hint") : undefined,
        count: authors?.[author],
      })),
    status: () => STATUSES.map((status) => ({ id: `status:${status}`, text: t(`status.${status}`) })),
    period: () => {
      const words = PERIODS.map((period) => ({ id: `period:${period}`, text: t(`picker.${period}`) }));
      const day = value.period?.find((p) => /^\d/.test(p));
      const date = day && periodStart(day)?.toLocaleDateString(i18n.language, { dateStyle: "medium" });
      const since = date ? [{ id: `period:${day}`, text: t("picker.since", { date }), rare: true }] : [];
      const pick = { id: "period:pick", text: t("picker.pick"), onPick: onDay };
      return named("period", [...words, pick, ...since], false, (text) => text);
    },
  };
  const waits = waiting || [list, ...requests, ...names].some((x) => x.isFetching);
  return {
    groups: FILTERS.filter(has).map((name) => ({
      id: name,
      title: t(`picker.group.${name}`),
      options: build[name](),
    })),
    kinds,
    loading: waits || (needs("kind") && !vocab.data && !vocab.isError),
    error: [list, ...requests, vocab, ...names].some((x) => x.isError),
    retry: () =>
      void qc.refetchQueries({
        type: "active",
        predicate: (query) => query.state.status === "error" && SOURCES.has(String(query.queryKey[0])),
      }),
  };
}
