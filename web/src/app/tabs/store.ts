// The tabs, each a way through pages. The program holds many, in localStorage. A browser has tabs of its own:
// there this holds one, in the sessionStorage of that browser tab, so two never overwrite each other.
import type { HistoryLocation } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { IconName } from "../../ui/icons";
import { inApp } from "../shell/WindowControls";

/** What the router keeps beside an address: its key, its number and what a link handed over. */
export type PlaceState = HistoryLocation["state"];

/** What a page keeps for the way back to it: its scroll, and small values by name (memory.ts). */
type Kept = { top?: number; memory?: Record<string, unknown> };

/** One step of the way of a tab. */
export type Entry = Kept & {
  /** The address with /ui, as a link carries it. */
  href: string;
  state: PlaceState;
  /** The step itself: a rewritten address (replace) gets a new key and stays this step. */
  slot: string;
};

export type Tab = {
  id: string;
  entries: Entry[];
  index: number;
  name?: string;
  nameKey?: string;
  mark?: IconName;
  /** The larger, the later it was in front; 0 is never. */
  seen: number;
};

/** What one press closed, with the places in the row; stand is the «Запись» put for the last tab. */
type Closed = { gone: { tab: Tab; at: number }[]; stand?: string };

export type TabSet = { owner: string; tabs: Tab[]; front: string; closed: Closed[] };

/** «Запись», the page amemo starts with. */
export const HOME = "/ui/";

const KEY = "amemo.tabs";
const SAVE_MS = 300;
/** At most so many steps in a tab, closed tabs, and people with tabs of their own on this computer. */
const STEPS = 50;
const CLOSED = 25;
const PEOPLE = 3;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const tabShape = z
  .object({
    id: z.string(),
    entries: z
      .array(
        z.object({
          href: z.string().startsWith("/"),
          state: z.looseObject({ __TSR_key: z.string(), __TSR_index: z.number() }),
          slot: z.string(),
          top: z.number().optional(),
          memory: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .min(1),
    index: z.int().nonnegative(),
    name: z.string().optional(),
    nameKey: z.string().optional(),
    mark: z.string().optional(),
    seen: z.number(),
  })
  .refine((tab) => tab.index < tab.entries.length);
/** people: the one who was here last stands first. */
const savedShape = z.object({
  v: z.literal(1),
  people: z.array(
    z
      .object({
        owner: z.string(),
        tabs: z.array(tabShape).min(1),
        front: z.string(),
        closed: z.array(
          z.object({
            gone: z.array(z.object({ tab: tabShape, at: z.int() })).min(1),
            stand: z.string().optional(),
          }),
        ),
      })
      .refine((set) => set.tabs.some((tab) => tab.id === set.front)),
  ),
});

const newId = () => Math.random().toString(36).slice(2, 10);
const newState = (): PlaceState => {
  const key = newId();
  return { key, __TSR_key: key, __TSR_index: 0 };
};
/** One spelling of an address, the one the window gives back: letters of the search are encoded in it. */
const spell = (href: string) => {
  const url = new URL(href, "http://amemo");
  return url.pathname + url.search + url.hash;
};
const newEntry = (href: string, state = newState()): Entry => ({
  href: spell(href),
  state,
  slot: state.__TSR_key ?? newId(),
});
const newTab = (href: string): Tab => ({ id: newId(), entries: [newEntry(href)], index: 0, seen: 0 });
const newSet = (owner: string, tab: Tab): TabSet => ({
  owner,
  tabs: [{ ...tab, seen: 1 }],
  front: tab.id,
  closed: [],
});
const pathOf = (href: string) => href.split(/[?#]/, 1)[0];

/** The page a tab shows. */
export const pageOf = (tab: Tab): Entry => tab.entries[tab.index] ?? (tab.entries[0] as Entry);

/** «Запись» alone: there is nothing to close. */
export const isHome = (tab: Tab) => pageOf(tab).href === HOME;

/** The last closed tabs. One press comes back whole, so the newest one is kept whatever its size. */
function lately(closed: Closed[]): Closed[] {
  let count = 0;
  return closed.filter((deed, i) => {
    count += deed.gone.length;
    return i === 0 || count <= CLOSED;
  });
}

export type Tabs = ReturnType<typeof createTabs>;

/** many: the program; without it there is one tab and it follows the history of the browser. */
export function createTabs({ many, store }: { many: boolean; store: Store | null }) {
  let data = newSet("", newTab(HOME));
  let others: TabSet[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** After «Выйти» nothing is saved until somebody is named again or a page is opened. */
  let left = false;
  let onFront = () => {};
  /** The tab opened last behind the front one: the next one goes after it, so several keep the order of presses. */
  let behind: string | undefined;
  const subs = new Set<() => void>();
  const emit = () => {
    for (const f of subs) f();
  };

  function read(): TabSet[] {
    try {
      const got = savedShape.safeParse(JSON.parse(store?.getItem(KEY) ?? "null"));
      return got.success ? (got.data.people as unknown as TabSet[]) : [];
    } catch {
      return [];
    }
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (left) return;
    try {
      store?.setItem(KEY, JSON.stringify({ v: 1, people: [data, ...others] }));
    } catch {
      // no storage or no room in it: the tabs live until the window closes
    }
  }
  function commit(next: TabSet) {
    data = next;
    timer ??= setTimeout(flush, SAVE_MS);
    emit();
  }
  /** Another page is in front now: the history shows it. */
  function turn(next: TabSet) {
    const seen = Math.max(...next.tabs.map((tab) => tab.seen)) + 1;
    behind = undefined;
    commit({ ...next, tabs: next.tabs.map((tab) => (tab.id === next.front ? { ...tab, seen } : tab)) });
    onFront();
  }

  const front = () => data.tabs.find((tab) => tab.id === data.front) ?? (data.tabs[0] as Tab);
  const write = (tab: Tab) =>
    commit({ ...data, tabs: data.tabs.map((other) => (other.id === tab.id ? tab : other)) });
  /** The page in front alone, without what was kept for it. */
  function bare(owner: string): TabSet {
    const { href, state, slot } = pageOf(front());
    return newSet(owner, { ...newTab(href), id: data.front, entries: [{ href, state, slot }] });
  }
  const every = () => [...data.tabs, ...data.closed.flatMap((deed) => deed.gone.map((x) => x.tab))];
  const holds = (tab: Tab, key: string) => tab.entries.some((e) => e.state.__TSR_key === key);
  const tabOf = (key = "") => every().find((tab) => holds(tab, key));
  const entry = (key = "") => tabOf(key)?.entries.find((e) => e.state.__TSR_key === key);

  function push(href: string, state?: PlaceState) {
    left = false;
    const tab = front();
    const entries = [...tab.entries.slice(0, tab.index + 1), newEntry(href, state)].slice(-STEPS);
    write({ ...tab, entries, index: entries.length - 1 });
  }
  function replace(href: string, state?: PlaceState) {
    const tab = front();
    const was = pageOf(tab);
    const next = newEntry(href, state);
    // the same page under another address keeps its values; another page in this step begins anew
    const memory = pathOf(was.href) === pathOf(next.href) ? was.memory : undefined;
    const step = { ...next, memory, slot: was.slot };
    write({ ...tab, entries: tab.entries.map((e) => (e === was ? step : e)) });
  }
  /** The history of the browser went to this place (how: the library's word for it). */
  function follow(href: string, state: PlaceState | undefined, how: string) {
    const tab = front();
    const index = tab.entries.findIndex((e) => e.state.__TSR_key === state?.__TSR_key);
    if (how === "PUSH") push(href, state);
    else if (how === "REPLACE") replace(href, state);
    else if (index >= 0) write({ ...tab, index });
    // a step this tab does not know: the way to it is unknown too
    else write({ ...tab, entries: [newEntry(href, state)], index: 0 });
  }
  function show(id: string) {
    if (id !== data.front && data.tabs.some((tab) => tab.id === id)) turn({ ...data, front: id });
  }
  /** Beside the front tab, behind it or (go) in front; a page another tab shows is not opened twice. */
  function open(href: string, { go, name, mark }: { go?: boolean; name?: string; mark?: IconName } = {}) {
    const there = data.tabs.find((tab) => pageOf(tab).href === spell(href));
    if (there || !many) {
      if (there && go) show(there.id);
      return { id: there?.id ?? data.front, made: false };
    }
    left = false;
    const tab = newTab(href);
    Object.assign(tab, { name, nameKey: name ? pageOf(tab).state.__TSR_key : undefined, mark });
    const after = !go && data.tabs.some((other) => other.id === behind) ? behind : data.front;
    const next = data.tabs.flatMap((other) => (other.id === after ? [other, tab] : [other]));
    if (go) turn({ ...data, tabs: next, front: tab.id });
    else {
      behind = tab.id;
      commit({ ...data, tabs: next });
    }
    return { id: tab.id, made: true };
  }
  function shut(ids: string[]) {
    const gone = data.tabs.flatMap((tab, at) => (ids.includes(tab.id) ? [{ tab, at }] : []));
    const tabs = data.tabs.filter((tab) => !ids.includes(tab.id));
    const first = gone[0];
    if (!first) return;
    const next = tabs[Math.min(first.at, tabs.length - 1)];
    if (!next) {
      // the last tab gives way to «Запись»; «Запись» itself stays
      if (isHome(first.tab)) return;
      const stand = newTab(HOME);
      const closed = lately([{ gone, stand: stand.id }, ...data.closed]);
      return turn({ ...newSet(data.owner, stand), closed });
    }
    const closed = lately([{ gone }, ...data.closed]);
    if (tabs.some((tab) => tab.id === data.front)) return commit({ ...data, tabs, closed });
    // the one that was in front before, not the neighbour; the neighbour when the others were never opened
    const back = tabs.reduce((a, b) => (b.seen > a.seen ? b : a), next);
    turn({ ...data, tabs, front: back.id, closed });
  }

  return {
    get: () => data,
    subscribe(f: () => void) {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    /** f runs when another tab comes to the front (history.ts). */
    whenFront(f: () => void) {
      onFront = f;
    },
    front,
    tabOf,
    entry,

    /** Once, before the router is made: the saved tabs and the address the window was opened with, with the
     * state a browser keeps for it. */
    start(href: string, state?: PlaceState) {
      const [last, ...rest] = read();
      others = rest;
      data = last ?? newSet("", newTab(href));
      if (!many) follow(href, state, "GO");
      // «Запись» is what the program always opens; any other address is a page somebody asked for
      else if (last && href !== HOME) open(href, { go: true });
    },
    /** The tabs belong to a base and a person: another one gets their own back, else «Запись». */
    belong(owner: string) {
      if (owner === data.owner) return;
      left = false;
      if (!data.owner) return commit({ ...data, owner });
      // in a browser the page stays, and what the other person kept in this tab goes
      if (!many) return commit(bare(owner));
      const own = others.find((set) => set.owner === owner);
      others = [data, ...others.filter((set) => set !== own)].slice(0, PEOPLE - 1);
      turn(own ?? newSet(owner, newTab(HOME)));
    },
    /** «Выйти»: nothing of the pages stays in this browser. */
    forget() {
      left = true;
      data = bare("");
      others = [];
      clearTimeout(timer);
      timer = undefined;
      try {
        store?.removeItem(KEY);
      } catch {
        // no storage: nothing was kept in it
      }
      emit();
    },
    flush,

    // the history of the front tab (history.ts)
    push,
    replace,
    follow,
    step(n: number) {
      const tab = front();
      write({ ...tab, index: Math.min(Math.max(tab.index + n, 0), tab.entries.length - 1) });
    },

    // the row of tabs
    show,
    open,
    close(id: string) {
      if (many) shut([id]);
    },
    closeOthers(id: string) {
      shut(data.tabs.flatMap((tab) => (tab.id === id ? [] : [tab.id])));
    },
    /** What the last press closed, back at its places; one tab alone comes to the front. */
    reopen(): Tab[] {
      const [deed, ...closed] = data.closed;
      if (!deed) return [];
      // the «Запись» that stood in for the last tab goes, unless something was done in it
      const tabs = data.tabs.filter(
        (tab) => tab.id !== deed.stand || tab.entries.length > 1 || pageOf(tab).href !== HOME,
      );
      for (const { tab, at } of deed.gone) tabs.splice(at, 0, tab);
      const back = deed.gone.map((x) => x.tab);
      const [one, more] = back;
      if (one && !more) turn({ ...data, tabs, front: one.id, closed });
      else commit({ ...data, tabs, closed });
      return back;
    },
    move(id: string, to: number) {
      const tab = data.tabs.find((other) => other.id === id);
      if (!tab) return;
      const tabs = data.tabs.filter((other) => other !== tab);
      tabs.splice(to, 0, tab);
      commit({ ...data, tabs });
    },
    /** A page tells its name and mark; its tab shows them while it shows that page (names.ts). */
    tell(key: string | undefined, name: string, mark?: IconName) {
      const tab = data.tabs.find((other) => pageOf(other).state.__TSR_key === key);
      if (key && tab && (tab.nameKey !== key || tab.name !== name || tab.mark !== mark))
        write({ ...tab, name, nameKey: key, mark });
    },
    /** The tab keeps its last name until a page tells its own. Only that page can reuse it. */
    nameFor(key: string | undefined) {
      return key ? data.tabs.find((tab) => tab.nameKey === key)?.name : undefined;
    },

    // the memory of a page (memory.ts), also of one in a tab behind or closed
    keep(key: string | undefined, { top, memory }: Kept) {
      const was = entry(key);
      if (!key || !was || (!memory && top === (was.top ?? 0))) return;
      const next: Entry = { ...was, top: top ?? was.top };
      if (memory) next.memory = { ...was.memory, ...memory };
      const inTab = (tab: Tab): Tab =>
        holds(tab, key) ? { ...tab, entries: tab.entries.map((e) => (e === was ? next : e)) } : tab;
      const closed = data.closed.map((deed) => ({
        ...deed,
        gone: deed.gone.map((x) => ({ ...x, tab: inTab(x.tab) })),
      }));
      commit({ ...data, tabs: data.tabs.map(inTab), closed });
    },
    /** Whether going from one place to the other stays in one step: the address was only rewritten. The
     * number alone does not tell, every tab counts from 0. */
    stays(from: PlaceState, to: PlaceState): boolean {
      if (from.__TSR_key === to.__TSR_key) return true;
      return from.__TSR_index === to.__TSR_index && !entry(from.__TSR_key);
    },
    /** The step of this place, the same while its address is rewritten. */
    slot: (state: PlaceState): string => entry(state.__TSR_key)?.slot ?? String(state.__TSR_index),
  };
}

function storage(): Store | null {
  try {
    return inApp ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export const tabs = createTabs({ many: inApp, store: storage() });

/** The row of tabs, the front one and the closed ones, for what draws them. */
export const useTabs = () => useSyncExternalStore(tabs.subscribe, tabs.get, tabs.get);
