import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { AWAY, q, type RecordFilter } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatValue, isCatalyst, KEEPER_AGENT, MERGING_AGENT, programOf } from "../../ui/format";
import type { GridRow } from "../../ui/RowGrid";
import { AUTHORS, listStart } from "./useFilterOptions";

export type Summary = components["schemas"]["RecordSummary"];

export const away = (r: Pick<Summary, "status">) => AWAY.includes(r.status);
/** One program of several members is one writer: on a server its name carries the member. */
export function writer(r: Summary) {
  const id = r.credit ? (r.credit.writer ?? "unknown") : r.agent;
  return isCatalyst(id) ? KEEPER_AGENT : programOf(id);
}
export const places = (f: RecordFilter) => (f.crystal ? [f.crystal] : (f.crystals ?? []));
export const subjects = (f: RecordFilter) => (f.about ? [f.about] : (f.subjects ?? []));

export function asRow(r: Summary, kind: string, lang: string, hideAbout = false): GridRow {
  return {
    id: r.ref,
    title: r.label,
    kind: { code: r.kind_or_class, word: kind },
    value: formatValue(r.value, lang),
    about: hideAbout ? undefined : r.about?.[0]?.label,
    at: r.recorded_at,
    state: r.status,
    merged: "merged" in r && r.merged === true,
  };
}

const authorOf: Record<NonNullable<Summary["author"]>, string> = {
  owner: "mine",
  agent: "agents",
  keeper: "keeper",
  person: "others",
  unknown: "others",
};

/** The service handles a single crystal and a single subject itself, including older links. */
export function matches(f: RecordFilter) {
  const since = f.period && listStart(f.period);
  const words = f.words?.trim().toLocaleLowerCase();
  return (r: Summary) =>
    (!f.writers?.length ||
      f.writers.includes(writer(r)) ||
      (r.author && f.writers.includes(authorOf[r.author]))) &&
    (!f.crystals?.length || (!!r.crystal && f.crystals.includes(r.crystal.id))) &&
    (!f.subjects?.length || r.about?.some((a) => f.subjects?.includes(a.ref))) &&
    (!since || new Date(r.recorded_at) >= since) &&
    (!words || r.label.toLocaleLowerCase().includes(words));
}

export const writerId = (id: string) => /^(person|model):[a-z0-9_.-]+$/.test(id);

/** The menu owns its pages. Closing it detaches the observer and cancels any outstanding page. */
export function useListRows(folder: string | null, f: RecordFilter, take: number | "counts", enabled = true) {
  const { writers, crystals, subjects, period, words, ...rest } = f;
  // The service adds writer ids together. A narrower library scope needs their intersection instead.
  const direct =
    (!f.author || f.author === "all" || f.author === "library") &&
    writers?.every((id) => writerId(id) || AUTHORS.some((scope) => scope === id));
  const names = writers?.includes(KEEPER_AGENT) ? [...writers, MERGING_AGENT] : writers;
  const server = direct && names?.length ? { ...rest, writers: names } : rest;
  const local = !!((!direct && writers?.length) || crystals?.length || subjects?.length || period || words);
  const group = take === "counts" ? (enabled ? "values" : "closed") : take === 0 ? "total" : "pages";
  const list = useInfiniteQuery({
    ...q.recordPages(folder, server, true, group),
    enabled,
    ...(take === "counts" ? { gcTime: 0, retry: false } : {}),
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const { hasNextPage, fetchNextPage, isFetching, isError } = list;
  const count = list.data?.pages[0]?.total;
  const partial = hasNextPage && (local || count === undefined);
  const more = enabled && take !== 0 && hasNextPage && (partial || take === "counts" || take > rows.length);
  useEffect(() => {
    if (more && !isFetching && !isError) void fetchNextPage();
  }, [more, isFetching, isError, fetchNextPage]);
  const items = local ? rows.filter(matches(f)) : rows;
  const total = local ? items.length : (count ?? items.length);
  return { ...list, items, total, partial, waiting: list.isPending || (more && !isError) };
}

function useOpenReviews(
  folder: string | null,
  crystal: string | undefined,
  enabled: boolean,
  reason?: string,
) {
  const review = useInfiniteQuery({
    ...q.reviewQueue({ state: "open", who: "person", folder: folder ?? undefined, crystal, reason }),
    enabled,
    staleTime: 30_000,
  });
  const { hasNextPage, fetchNextPage, isFetching, isError } = review;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [enabled, hasNextPage, fetchNextPage, isFetching, isError]);
  return enabled ? (review.data?.pages ?? []) : [];
}

export function useRowNeeds(folder: string | null, crystal: string | undefined, enabled: boolean) {
  const questions = useOpenReviews(folder, crystal, enabled);
  // A missing quote can be quiet. Ask for warnings by reason without paging through all semantic checks.
  const warnings = useOpenReviews(folder, crystal, enabled, "warning");
  const needs = new Map<string, "recordList.edit" | "recordList.quote">();
  for (const page of [...questions, ...warnings]) {
    for (const item of page.items) {
      const issues = item.details?.issues;
      if (item.reason === "edit") needs.set(item.ref, "recordList.edit");
      else if (!needs.has(item.ref) && Array.isArray(issues) && issues.includes("quote_not_found"))
        needs.set(item.ref, "recordList.quote");
    }
  }
  return needs;
}
