import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { AWAY, q, type RecordFilter } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatValue, isCatalyst, KEEPER_AGENT, programOf } from "../../ui/format";
import type { GridRow } from "../../ui/RowGrid";
import { useTypedTitles } from "../drafts/typedTitles";

export type Summary = components["schemas"]["RecordSummary"];

export const away = (r: Pick<Summary, "status">) => AWAY.includes(r.status);
/** One program of several members is one writer: on a server its name carries the member. */
export function writerChoice(id: string) {
  const name = programOf(id);
  return isCatalyst(name) ? KEEPER_AGENT : name;
}
export function writer(r: Summary) {
  return writerChoice(r.credit ? (r.credit.writer ?? "unknown") : r.agent);
}
export const places = (f: RecordFilter) => (f.crystal ? [f.crystal] : (f.crystals ?? []));
export const subjects = (f: RecordFilter) => (f.about ? [f.about] : (f.subjects ?? []));

export function asRow(
  r: Summary,
  kind: string,
  lang: string,
  hideAbout = false,
  need?: GridRow["need"],
): GridRow {
  return {
    id: r.ref,
    title: r.label,
    kind: { code: r.kind_or_class, word: kind },
    value: formatValue(r.value, lang).trim(),
    about: hideAbout ? undefined : r.about?.find((a) => a.label.trim())?.label,
    need,
    at: r.recorded_at,
    state: r.status,
    merged: r.merged,
  };
}

export const writerId = (id: string) => /^(person|model):[a-z0-9_.-]+$/.test(id);

/** After a filter change, stop as soon as every chosen record is accounted for. */
export function useListRows(
  folder: string | null,
  f: RecordFilter,
  take: number,
  enabled = true,
  check?: ReadonlySet<string>,
) {
  const list = useInfiniteQuery({
    ...q.recordPages(folder, f, true, take === 0 ? "total" : "pages"),
    enabled,
    placeholderData: (previous, query) => {
      const before = query?.queryKey[3] as RecordFilter | undefined;
      return take && query?.queryKey[1] === folder && before?.crystal === f.crystal ? previous : undefined;
    },
  });
  const titled = useTypedTitles();
  const items = list.data?.pages.flatMap((p) => p.items.map(titled)) ?? [];
  const { hasNextPage, fetchNextPage, isFetching, isError, isPlaceholderData } = list;
  const missing = new Set(check);
  if (missing.size) {
    for (const r of items) missing.delete(r.ref);
  }
  const more = enabled && !isPlaceholderData && hasNextPage && (take > items.length || missing.size > 0);
  useEffect(() => {
    if (more && !isFetching && !isError) void fetchNextPage();
  }, [more, isFetching, isError, fetchNextPage]);
  const total = list.data?.pages[0]?.total ?? items.length;
  return { ...list, items, total, waiting: list.isPending || isPlaceholderData || (more && !isError) };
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

/** One mark a row: a waiting edit, else a question of Catalyst (asks), else a quote that does not match. */
export function useRowNeeds(
  folder: string | null,
  crystal: string | undefined,
  enabled: boolean,
  rows: readonly Pick<Summary, "ref" | "asks">[],
) {
  const questions = useOpenReviews(folder, crystal, enabled);
  // A missing quote can be quiet. Ask for warnings by reason without paging through all semantic checks.
  const warnings = useOpenReviews(folder, crystal, enabled, "warning");
  const needs = new Map<string, "recordList.edit" | "recordList.asks" | "recordList.quote">();
  for (const r of rows) if (r.asks) needs.set(r.ref, "recordList.asks");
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
