// The options of the one picker of the lists (FilterField): crystals, kinds, tags, projects, authors,
// statuses and the period, with the numbers of records where the service counts them. They load when the list
// opens, or for a chosen chip that needs its name.
import { queryOptions, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { LIVE, q } from "../../api/queries";
import type { components } from "../../api/schema";
import type { ChipGroup, ChipOption } from "../../ui/ChipField";
import { langOf } from "../../ui/lang";
import { sortCrystals } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { type KindGroup, kindGroupOf, kindGroups, packName } from "./kindGroups";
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

/** The moment a period starts, from the local midnight; null — not a period. */
export function periodStart(period: string, now = new Date()): Date | null {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  // a month before the 31st is the last day of that month, not a day of the next one
  const same = (year: number, month: number) =>
    new Date(year, month, Math.min(d, new Date(year, month + 1, 0).getDate()));
  if (period === "today") return new Date(y, m, d);
  if (period === "week") return new Date(y, m, d - 7);
  if (period === "month") return same(y, m - 1);
  if (period === "year") return same(y - 1, m);
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(period);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : null;
}

/** The list offers this calendar year. The shared picker keeps its rolling year. */
export function listStart(period: string, now = new Date()) {
  return period === "year" ? new Date(now.getFullYear(), 0, 1) : periodStart(period, now);
}

/** Every tag with its number of records; without a crystal the same answer as q.tagsAll(). */
export const tagsOf = (crystal: string | null) => {
  const query = { all: true, ...(crystal ? { crystal } : {}) };
  return queryOptions({
    queryKey: ["tags", query],
    queryFn: async () => data(await api.GET("/tags", { params: { query } })),
    staleTime: 30_000,
  });
};

/** Every project, page by page: not only those among the newest records. */
const projectsOf = (crystal: string | null) =>
  queryOptions({
    queryKey: ["records", "of-kind", "project", "all", crystal],
    queryFn: async () => {
      const found: { ref: string; label: string }[] = [];
      let cursor: string | null = null;
      do {
        const page: components["schemas"]["RecordList"] = data(
          await api.GET("/records", {
            params: {
              query: {
                kind: ["project"],
                status: LIVE,
                limit: 200,
                ...(crystal ? { crystal } : {}),
                ...(cursor ? { cursor } : {}),
              },
            },
          }),
        );
        for (const r of page.items) found.push({ ref: r.ref, label: r.label });
        cursor = page.next_cursor ?? null;
      } while (cursor);
      return found;
    },
    staleTime: 30_000,
  });

const SOURCES = new Set(["vocab", "templates", "tags", "records", "crystals"]);

export function useFilterOptions({
  fields,
  value,
  opened,
  onDay,
  crystal,
  authors,
}: {
  fields: readonly FilterName[];
  value: FilterValue;
  /** The list has been opened: everything it offers is needed. */
  opened: boolean;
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

  const list = useQuery({ ...q.crystals(), enabled: needs("crystal") || needs("kind") });
  const crystals = list.data?.crystals ?? [];
  const picked = value.crystal?.length === 1 ? crystals.find((c) => c.id === value.crystal?.[0])?.id : null;
  const one = crystal ?? picked ?? null;
  const vocab = useKindVocab(one, needs("kind"));
  const places = value.crystal ?? [];
  const inside = crystals.filter(
    (c) =>
      !places.length ||
      places.includes("all") ||
      places.includes(c.id) ||
      (places.includes("mine") && !c.remote),
  );
  const counts = useQueries({
    queries: (one ? [one] : inside.map((c) => c.id)).map((id) => ({
      ...q.templates(undefined, id),
      enabled: has("kind") && opened,
    })),
  });
  const tags = useQuery({ ...tagsOf(one), enabled: has("tag") && opened });
  const projects = useQuery({ ...projectsOf(one), enabled: needs("project") });

  const kinds = kindGroups(vocab.data, lang);
  // a kind is «without records» only when every crystal has answered
  const counted = counts.length > 0 && counts.every((c) => c.data);
  const records = new Map<string, number>();
  for (const answer of counts)
    for (const form of answer.data ?? [])
      records.set(form.code, (records.get(form.code) ?? 0) + (form.records ?? 0));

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
        [...(tags.data ?? [])]
          .sort((a, b) => b.count - a.count)
          .map((x) => ({ id: `tag:${x.tag}`, text: `#${x.tag}`, count: x.count })),
        false,
        (tag) => `#${tag}`,
      ),
    project: () =>
      named(
        "project",
        (projects.data ?? []).map((p) => ({
          id: `project:${p.ref}`,
          text: p.label,
          chip: t("picker.project", { name: p.label }),
        })),
        projects.isLoading,
        (name) => t("picker.project", { name }),
      ),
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
  const waits = [list, tags, projects, ...counts].some((x) => x.isLoading);
  return {
    groups: FILTERS.filter(has).map((name) => ({
      id: name,
      title: t(`picker.group.${name}`),
      options: build[name](),
    })),
    kinds,
    loading: waits || (needs("kind") && !vocab.data && !vocab.isError),
    error: [list, tags, projects, vocab, ...counts].some((x) => x.isError),
    retry: () =>
      void qc.refetchQueries({
        type: "active",
        predicate: (query) => query.state.status === "error" && SOURCES.has(String(query.queryKey[0])),
      }),
  };
}
