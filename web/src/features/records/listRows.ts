import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { AWAY, q, type RecordFilter } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatValue, type ValueLike } from "../../ui/format";
import type { GridRow } from "../../ui/RowGrid";
import { listStart } from "./useFilterOptions";

export type Summary = components["schemas"]["RecordSummary"];

export const away = (r: Summary) => AWAY.includes(r.status);
export const writer = (r: Summary) => r.credit?.writer ?? r.agent;
export const places = (f: RecordFilter) => (f.crystal ? [f.crystal] : (f.crystals ?? []));
export const subjects = (f: RecordFilter) => (f.about ? [f.about] : (f.subjects ?? []));

function valueText(value: unknown, lang: string) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter(Boolean).join(" ");
  if (!value || typeof value !== "object") return "";
  const v = value as ValueLike & { text?: string };
  return formatValue({ ...v, value_text: v.value_text ?? v.text }, lang);
}

export function asRow(r: Summary, kind: string, lang: string, hideAbout = false): GridRow {
  const extra = r as Summary & { value?: unknown; merged?: unknown };
  return {
    id: r.ref,
    title: r.label,
    kind: { code: r.kind_or_class, word: kind },
    value: valueText(extra.value, lang),
    about: hideAbout ? undefined : r.about?.[0]?.label,
    at: r.recorded_at,
    state: r.status,
    merged: r.status === "superseded" || !!extra.merged,
  };
}

/** The service handles a single crystal and a single subject itself, including older links. */
export function matches(f: RecordFilter) {
  const since = f.period && listStart(f.period);
  const words = f.words?.trim().toLocaleLowerCase();
  return (r: Summary) =>
    (!f.writers?.length || f.writers.includes(writer(r))) &&
    (!f.crystals?.length || (!!r.crystal && f.crystals.includes(r.crystal.id))) &&
    (!f.subjects?.length || r.about?.some((a) => f.subjects?.includes(a.ref))) &&
    (!since || new Date(r.recorded_at) >= since) &&
    (!words || r.label.toLocaleLowerCase().includes(words));
}

/** Read the later pages only for counts across the list, a local filter, or the rows requested. */
export function useListRows(folder: string | null, f: RecordFilter, take: number, enabled = true) {
  const { writers, crystals, subjects, period, words, ...server } = f;
  const local = !!(writers?.length || crystals?.length || subjects?.length || period || words);
  const list = useInfiniteQuery({ ...q.recordPages(folder, server), enabled });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const { hasNextPage, fetchNextPage, isFetching, isError } = list;
  const count = list.data?.pages[0]?.total;
  const more = enabled && hasNextPage && (local || count === undefined || take > rows.length);
  useEffect(() => {
    if (more && !isFetching && !isError) void fetchNextPage();
  }, [more, isFetching, isError, fetchNextPage]);
  const items = local ? rows.filter(matches(f)) : rows;
  const total = local ? items.length : (count ?? items.length);
  return { ...list, items, total, waiting: list.isPending || (more && !isError) };
}

/** A general review status says neither of these things. Use the actual open question. */
export function useRowNeeds(folder: string | null, crystal: string | undefined, enabled: boolean) {
  const review = useInfiniteQuery({
    ...q.reviewQueue({ state: "open", who: "person", folder: folder ?? undefined, crystal }),
    enabled,
    staleTime: 30_000,
  });
  const { hasNextPage, fetchNextPage, isFetching, isError } = review;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [enabled, hasNextPage, fetchNextPage, isFetching, isError]);
  const needs = new Map<string, "recordList.edit" | "recordList.quote">();
  if (enabled) {
    for (const page of review.data?.pages ?? []) {
      for (const item of page.items) {
        const issues = item.details?.issues;
        if (item.reason === "edit") needs.set(item.ref, "recordList.edit");
        else if (!needs.has(item.ref) && Array.isArray(issues) && issues.includes("quote_not_found"))
          needs.set(item.ref, "recordList.quote");
      }
    }
  }
  return needs;
}
