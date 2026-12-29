// What stands under the field: the recent things before anything is typed, then the answer of GET /find together with
// what the page knows itself (known.ts). One question at a time: the rows of the last answer stay until the next one
// has come, and then all of them change at once.
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import type { operations } from "../../api/schema";
import { useTabs } from "../../app/tabs/store";
import { useHeld } from "../../ui/motion/useHeld";
import { useNeeds } from "../settings/needs";
import type { Action } from "./actions";
import { type Chip, narrow, own } from "./chips";
import { draftPage } from "./draft";
import { tabWith } from "./go";
import { useKnown } from "./known";
import type { Met } from "./people";
import { seenKey, useRecent } from "./recent";
import type { Group, Row } from "./rows";
import { useOpenThing, useOwner } from "./Seeing";

export const SECTIONS = ["all", "records", "documents", "people", "actions"] as const;
export type Section = (typeof SECTIONS)[number];

/** Rows of each group under «Всё»; a chosen section shows many and, scrolled to the end, most. */
const SHOWN = { records: 5, documents: 3, people: 2, crystals: 2, tags: 2, actions: 2 };
export const MANY = 20;
export const MOST = 50;
const RECENT = 6;
const REST_MS = 60;
/** «Похожие записи»: after such a rest, from so many letters, when fewer records than that were found. */
const SIMILAR = { ms: 400, letters: 3, under: 3, rows: 3 };

export interface View {
  text: string;
  sec: Section;
  people: readonly Met[] | undefined;
  chips: readonly Chip[];
  /** The authors only stand there since the window opened: that is no question yet. */
  still: boolean;
  many: number;
  /** «Открыть в новой вкладке». */
  tab: boolean;
}

export interface Answer {
  /** Nothing has come yet: grey rows. */
  waiting: boolean;
  /** The rows answer an earlier question than the one in the field. */
  behind: boolean;
  fail?: "failed" | "offline";
  /** Asked again and failed again. */
  again: boolean;
  busy: boolean;
  retry: () => void;
  say?: string;
  groups: Group[];
  /** How many things were found. */
  count: number;
  /** The chosen section has more rows. */
  more: boolean;
  /** The words the rows answer, and the whole question: under another one the choice starts from the first row. */
  text: string;
  question: string;
}

type Query = NonNullable<operations["find"]["parameters"]["query"]>;
type Ask = {
  text: string;
  many: number;
  sec: "all" | "records" | "documents";
  by: ReturnType<typeof narrow>;
};

const found = (ask: Ask) =>
  queryOptions({
    queryKey: ["find", ask],
    queryFn: async ({ signal }) => {
      const { text, many, sec, by } = ask;
      const get = async (query: Query) => data(await api.GET("/find", { params: { query }, signal }));
      const all = sec === "all";
      // one more than is shown: the thing typed whole leaves its group
      const limit = all && text ? SHOWN.records + 1 : many;
      // under any filter the service leaves the tags out, but an author does not narrow them
      const alone = all && text && by.author && !by.crystal && !by.kind && !by.tag && !by.since;
      const [main, tags] = await Promise.all([
        get({ ...by, limit, ...(text ? { q: text } : {}), ...(all ? {} : { in: [sec] }) }),
        alone ? get({ q: text, limit, in: ["tags"] }) : null,
      ]);
      return { ...main, tags: main.tags ?? tags?.tags };
    },
    // the service is on this computer: it answers also without a network
    networkMode: "always",
    retry: false,
    staleTime: 0,
    gcTime: 60_000,
    refetchOnWindowFocus: false,
  });

const similar = (text: string) =>
  queryOptions({
    queryKey: ["find", "similar", text],
    queryFn: async ({ signal }) =>
      data(await api.GET("/search", { params: { query: { q: text, limit: 5, quiet: "1" } }, signal })).items,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: false,
  });

/** The value once it has rested; without a rest at once. */
function useRest<T>(value: T, ms: number): T {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setRested(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return ms ? rested : value;
}

/** ask: opens Catalyst's panel with the words; null — he is not here. */
export function useAnswer(
  view: View,
  actions: readonly Action[],
  ask: ((text: string) => void) | null,
): Answer {
  const { t } = useTranslation();
  const router = useRouter();
  useTabs(); // a page opened beside gets its mark at once
  const { sec, chips, many, tab } = view;
  const typed = view.text.trim();
  const text = useRest(typed, typed ? REST_MS : 0);
  const first = !text && sec === "all" && (!chips.length || view.still);
  const { met, known: metKnown } = useNeeds();
  const known = useKnown({ tab, letters: !!typed, people: view.people, chips, actions });

  const openKey = useOpenThing().key;
  const owner = useOwner();
  const recents = useRecent(owner)
    .filter((x) => seenKey(x) !== openKey)
    .flatMap((x) => known.seen(x) ?? [])
    .slice(0, tab ? RECENT - 1 : RECENT);

  const service = sec !== "people" && sec !== "actions";
  const answer = useQuery({
    ...found({ text, many, sec: service ? sec : "all", by: narrow(chips) }),
    enabled: service && !first,
  });
  const newest = useQuery({
    ...q.pick("atom", "", RECENT + 1),
    enabled: first && metKnown && !recents.length,
    networkMode: "always",
    retry: false,
  });
  const request = first ? (recents.length ? null : newest) : service ? answer : null;
  const ready = !request || request.isSuccess || request.isError;
  const come = useRef(false);
  if (ready) come.current = true;
  const shown = useHeld(
    {
      text,
      sec,
      chips,
      many,
      first,
      error: request?.isError ? request.error : null,
      again: (request?.errorUpdateCount ?? 0) > 1,
      found: answer.data,
      newest: newest.data,
    },
    ready,
  );

  const s = shown.text;
  const all = shown.sec === "all";
  const rested = useRest(s, s ? SIMILAR.ms : 0);
  const few = all && !shown.chips.length && (shown.found?.records?.items.length ?? 0) < SIMILAR.under;
  const near = useQuery({
    ...similar(rested),
    enabled: few && ready && !shown.error && rested === s && s.length >= SIMILAR.letters,
  });

  const groups: Group[] = [];
  const add = (id: string, rows: Row[], name?: string) => {
    if (rows.length) groups.push({ id, name, rows });
  };
  const deeds = t(tab ? "find.pages" : "find.actions");
  const offline = shown.error instanceof ApiError && shown.error.status === 0;
  const base = {
    waiting: !come.current,
    behind: !ready || typed !== shown.text,
    again: shown.again,
    busy: !!shown.error && !!request?.isFetching,
    retry: () => void request?.refetch(),
    text: s,
    question: JSON.stringify([s, shown.sec, shown.chips]),
    groups,
    more: false,
  };
  const marked = (rows: Row[]) =>
    rows.map((x) => (x.page && tabWith(router, x.page) ? { ...x, there: true } : x));

  if (shown.error) {
    // the page still knows its own; without a connection the lists it has are of no use, a deed is
    if (all && s && !offline) {
      add("crystals", marked(known.crystals(s).slice(0, 5)), t("find.crystals"));
      add("people", known.people(s).slice(0, SHOWN.people), t("find.people"));
    }
    const rows = s ? known.actions(s) : known.firsts();
    if (all || offline) add("actions", rows.slice(0, offline ? 6 : 3), deeds);
    return { ...base, fail: offline ? "offline" : "failed", count: 0 };
  }

  if (shown.first) {
    const rows = recents.length
      ? recents
      : (shown.newest?.items ?? [])
          .filter((x) => `record:${x.ref}` !== openKey)
          .slice(0, tab ? RECENT - 1 : RECENT)
          .flatMap(({ ref: id, label: name, kind }) => known.seen({ of: "record", id, name, kind }) ?? []);
    add("recent", marked(rows), t(recents.length ? "find.recent" : "find.changed"));
    add("actions", known.firsts(), deeds);
    return { ...base, say: rows.length ? undefined : t("find.none_yet"), count: rows.length };
  }

  const on = (id: Section) => all || shown.sec === id;
  // an author narrows records and documents; people, crystals, tags and deeds are found as without him
  const free = !own(shown.chips).length && (!!s || !all);
  const cap = (id: keyof typeof SHOWN) => (all && s ? SHOWN[id] : id === "actions" ? 100 : shown.many);
  const { exact, records, documents, tags } = shown.found ?? {};
  const rows = {
    records: on("records") ? marked((records?.items ?? []).map((r) => known.record(r, shown.chips))) : [],
    documents: on("documents") ? marked((documents?.items ?? []).map(known.document)) : [],
    people: free && on("people") ? known.people(s) : [],
    crystals: free && all ? marked(known.crystals(s)) : [],
    tags: free && all ? (tags?.items ?? []).map(known.tag) : [],
    actions: free && on("actions") ? known.actions(s) : [],
  };
  if (s && all) {
    // a name or a mark typed whole stands above the groups; a tag would push away the records about it
    const whole = (x: Row) => x.id === exact || x.name.toLowerCase() === s.toLowerCase();
    for (const id of ["records", "documents", "people", "crystals", "actions"] as const) {
      const at = rows[id].findIndex(whole);
      if (at < 0) continue;
      add("exact", rows[id].splice(at, 1));
      break;
    }
  }
  const more = {
    records: !!records?.more || rows.records.length > cap("records"),
    documents: !!documents?.more,
    people: rows.people.length > cap("people"),
  };
  for (const id of ["records", "documents", "people", "crystals", "tags", "actions"] as const) {
    // the rows of a chosen section and the newest under the chips need no name
    const name = id === "actions" ? deeds : t(`find.${id}`);
    add(id, rows[id].slice(0, cap(id)), all && s ? name : undefined);
  }
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  if (more.records && (all || shown.many === MOST))
    groups
      .find((g) => g.id === "records")
      ?.rows.push({ id: "more", icon: "search", name: t("find.more"), key: "Shift ↵", every: true });

  const instead: Row[] = [];
  if (!count && (shown.chips.length || !all)) {
    const filtered = !!shown.chips.length;
    instead.push({
      id: "wide",
      icon: filtered ? "cross" : "search",
      name: t(filtered ? "filters.clear" : "find.in_all"),
      wide: true,
    });
  }
  if (s && ask && (all || !count || shown.sec === "records"))
    instead.push({ id: "ask", icon: "catalyst", name: t("find.ask", { q: s }), run: () => ask(s) });
  if (s && !count && met.has("writes"))
    instead.push({
      id: "write",
      icon: "note",
      name: t("find.write", { q: s }),
      make: () => draftPage(s),
    });
  if (instead.length) groups.push({ id: "last", last: true, rows: instead });

  if (few && rested === s && near.data) {
    const have = new Set(groups.flatMap((g) => g.rows.map((x) => x.id)));
    const like = near.data
      .filter((hit) => !have.has(hit.ref))
      .slice(0, SIMILAR.rows)
      .flatMap((hit) => known.hit(hit) ?? []);
    add("similar", marked(like), t("find.similar"));
  }
  const section = shown.sec;
  return {
    ...base,
    say: count ? undefined : t("find.nothing"),
    count,
    more: shown.many < MOST && section !== "all" && section !== "actions" && more[section],
  };
}
