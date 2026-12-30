import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { usePagePlace } from "../../app/tabs/memory";
import type { Need, S, Wait } from "./kinds";

export const needs = queryOptions({
  queryKey: ["needs"],
  queryFn: async ({ client, signal }) => {
    // the first answer about the session makes this window the person's: a question asked before it is refused
    await client.ensureQueryData(q.session());
    return data(await api.GET("/needs", { signal }));
  },
  retry: false,
  staleTime: 5_000,
  refetchOnWindowFocus: true,
  refetchInterval: (query) => (query.state.data?.items.some((r) => r.kind === "signin") ? 3_000 : 30_000),
});

export type DoneGroup = S["CatalystDone"]["days"][number]["groups"][number];
export type Taken = { day: string; group: DoneGroup["group"]; rows: S["CatalystDoneRow"][]; index?: number };
export type Restored = S["NeedUndone"] & { total?: number };

export type Answer = {
  action: string | null;
  undo?: string | null;
  who?: string;
  together?: string;
  when?: string;
  wait?: Wait;
  grant?: string;
};

export const mark = (key: string) => key.replace(/\.[a-f0-9]{8}$/, "");
export const isValueQuestion = (row: Need) => row.kind === "two_values" || row.kind === "refuted";
export const flat = (rows: Need[]) => rows.flatMap((r) => [r, ...r.items]);
export const single = (row: Need) => (row.items.length ? row.items : [row]);
export const openItems = (row: Need, answers: Record<string, Answer>) =>
  single(row).filter((r) => !answers[r.key]);

/** The service breaks up a group below four. Keep the list where it stood and address only the remaining keys.
 * A new stamp of a single question is a new question, never a continuation of its earlier answer. */
export function reconcile(
  previous: Need[],
  fresh: Need[],
  answers: Record<string, Answer>,
  holding = new Set<string>(),
): Need[] {
  const active = fresh.filter((r) => !r.late);
  const known = new Map(active.flatMap(single).map((r) => [r.key, r]));
  const taken = new Set<string>();
  const result: Need[] = [];
  for (const old of previous) {
    if (!old.items.length) {
      if (taken.has(old.key)) continue;
      const now = known.get(old.key);
      if (answers[old.key] || holding.has(old.key) || active.some((r) => r.key === old.key)) {
        result.push(now ?? old);
        taken.add(old.key);
      } else if (isValueQuestion(old)) {
        const next = active.find((r) => mark(r.key) === mark(old.key));
        if (next && !taken.has(next.key)) {
          result.push(next);
          taken.add(next.key);
        }
      }
      continue;
    }
    // A later group can have the same author and kind. It was never part of a completed answer.
    const group = answers[old.key] ? undefined : active.find((r) => mark(r.key) === mark(old.key));
    const items = old.items.flatMap((r) => {
      const now = known.get(r.key);
      return now ? [now] : answers[r.key] || holding.has(r.key) ? [r] : [];
    });
    for (const item of group?.items ?? []) {
      if (!items.some((r) => r.key === item.key)) items.push(item);
    }
    if (items.length) {
      for (const r of items) taken.add(r.key);
      result.push({ ...(group ?? old), key: old.key, items, n: items.length });
    }
  }
  for (const row of active) {
    const left = single(row).filter((item) => !taken.has(item.key));
    if (left.length === single(row).length) result.push(row);
    else if (left.length) result.push({ ...row, items: left, n: left.length });
  }
  return result;
}

/** One visit, also while reading the source, a record or the values. No requests, ids or codes in tab storage. */
export class Visit {
  rows: Need[] = [];
  checking = new Map<string, number>();
  answers: Record<string, Answer> = {};
  holding = new Set<string>();
  receipts = new Map<string, { result: Restored; taken?: Taken }>();
  open = new Set<string>();
  more = new Set<string>();
  stack: string[] = [];
  focus = "";
  change?: { key: string; answer?: Answer };
  reading = "";
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = () => this.version;
  changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  receipt(id: string, result?: Restored, taken?: Taken) {
    if (result) this.receipts.set(id, { result, taken });
    else this.receipts.delete(id);
    this.changed();
  }

  toggle(key: string) {
    if (this.open.has(key)) this.open.delete(key);
    else this.open.add(key);
    this.changed();
  }

  all(key: string) {
    this.more.add(key);
    this.changed();
  }

  answer(row: Need, answer: Answer) {
    this.answers[row.key] = answer;
    this.change = { key: row.key, answer };
    this.stack = this.stack.filter((key) => key !== row.key);
    if (answer.undo) this.stack.push(row.key);
    this.focus = row.key;
    this.changed();
  }

  forget(row: Need, skipped: S["NeedUndone"]["skipped"] = []) {
    this.change = { key: row.key };
    const id = this.answers[row.key]?.undo;
    for (const item of single(row)) {
      this.holding.add(item.key);
      if (this.answers[item.key]?.undo === id && !skipped.some((s) => s.key === item.key))
        delete this.answers[item.key];
    }
    for (const group of this.rows) {
      if (group.items.some((i) => i.key === row.key)) delete this.answers[group.key];
    }
    if (row.items.length) delete this.answers[row.key];
    this.stack = this.stack.filter((key) => this.answers[key]?.undo);
    this.focus = row.key;
    this.changed();
  }
}

// A 409 needs a successful read, even when the data in the query cache looks unchanged.
export function useQuestions(visit: Visit) {
  const client = useQueryClient();
  const list = useQuery(needs);
  const [gone, setGone] = useState("");
  const reads = client.getQueryState(needs.queryKey)?.dataUpdateCount ?? 0;
  const fresh = list.isSuccess && !list.isFetching ? list.data.items : undefined;
  useLayoutEffect(() => {
    if (!fresh) return;
    if (gone && fresh.some((r) => !r.late && mark(r.key) === mark(gone))) setGone("");
    for (const [key, at] of visit.checking) {
      if (reads === at) continue;
      visit.checking.delete(key);
      const current = fresh.find((r) => !r.late && mark(r.key) === mark(key));
      if (!current) setGone(key);
      if (visit.focus === key) visit.focus = current?.key ?? "";
      visit.changed();
    }
  }, [visit, fresh, reads, gone]);
  return { list, gone };
}

const visits = new WeakMap<QueryClient, Map<string, Visit>>();

export function useVisit(from?: string) {
  const client = useQueryClient();
  const here = usePagePlaceKey();
  const id = from || here;
  const pages = visits.get(client) ?? new Map<string, Visit>();
  visits.set(client, pages);
  const generation = useSyncExternalStore(auth.subscribe, auth.generation, auth.generation);
  const scope = String(generation) + "/" + id;
  const visit = pages.get(scope) ?? new Visit();
  pages.set(scope, visit);
  if (pages.size > 30) pages.delete([...pages.keys()][0] ?? "");
  useSyncExternalStore(visit.subscribe, visit.snapshot);
  return { visit, id };
}

function usePagePlaceKey() {
  return usePagePlace().__TSR_key ?? "news";
}

export const needId = (row: Need) =>
  mark(row.key)
    .replace(/^cloud\.[^.]+\./, "")
    .split(":")
    .slice(1)
    .join(":");

/** Called by the settings after their own service call succeeded. */
export function told(qc: QueryClient, kind: string, id: string, yes: boolean) {
  for (const [scope, visit] of visits.get(qc) ?? []) {
    if (!scope.startsWith(String(auth.generation()) + "/")) continue;
    const row = flat(visit.rows).find((r) => r.kind === kind && needId(r) === id);
    if (row && !visit.answers[row.key]) visit.answer(row, { action: yes ? "right" : "left" });
  }
  void qc.invalidateQueries({ queryKey: needs.queryKey });
}
