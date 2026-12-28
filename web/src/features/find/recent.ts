// What was opened on this computer, newest first: «Недавние» of the search window. The list belongs to a base and a
// person, as the tabs do: another person on the same computer sees their own.
import { useSyncExternalStore } from "react";
import { z } from "zod";

const seenShape = z.object({
  of: z.enum(["record", "document", "person", "crystal", "folder"]),
  /** The ref of a record, the id of a file, of a person or of a crystal, the path of a folder. */
  id: z.string(),
  name: z.string(),
  /** The code of the kind of a record, «pdf» of a file. */
  kind: z.string().optional(),
  /** The crystal of a folder, or whose kind this is. */
  crystal: z.string().optional(),
});
export type Seen = z.infer<typeof seenShape>;
const listShape = z.object({ owner: z.string(), items: z.array(seenShape) });
/** The one who was here last stands first. */
const savedShape = z.object({ v: z.literal(1), people: z.array(listShape) });
type List = z.infer<typeof listShape>;

const KEY = "amemo.recent";
const ITEMS = 50;
const PEOPLE = 3;
const NOTHING: readonly Seen[] = [];

/** A folder is itself only within its crystal; the other things have an id of their own. */
export const seenKey = (x: Pick<Seen, "of" | "id" | "crystal">) =>
  `${x.of}:${x.id}${x.of === "folder" ? `:${x.crystal ?? ""}` : ""}`;

function read(): List[] {
  try {
    const got = savedShape.safeParse(JSON.parse(window.localStorage.getItem(KEY) ?? "null"));
    return got.success ? got.data.people : [];
  } catch {
    return [];
  }
}

let people: List[] | null = null;
const subs = new Set<() => void>();
const emit = () => {
  for (const f of subs) f();
};
/** Another window of amemo writes the same list. */
const changed = (e: StorageEvent) => {
  if (e.key !== KEY && e.key !== null) return;
  people = null;
  emit();
};
function subscribe(f: () => void) {
  if (!subs.size) window.addEventListener("storage", changed);
  subs.add(f);
  return () => {
    subs.delete(f);
    if (!subs.size) window.removeEventListener("storage", changed);
  };
}
const all = () => {
  people ??= read();
  return people;
};

function write(owner: string, items: Seen[]) {
  people = [{ owner, items }, ...all().filter((x) => x.owner !== owner)].slice(0, PEOPLE);
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ v: 1, people }));
  } catch {
    // no storage or no room in it: the list lives until the window closes
  }
  emit();
}

export const recent = {
  of: (owner: string | undefined): readonly Seen[] =>
    all().find((x) => x.owner === owner)?.items ?? NOTHING,
  /** Opened now: it comes to the beginning, under the name it has now. */
  add(owner: string, seen: Seen) {
    const key = seenKey(seen);
    const [first] = recent.of(owner);
    if (first && JSON.stringify(first) === JSON.stringify(seen)) return;
    write(owner, [seen, ...recent.of(owner).filter((x) => seenKey(x) !== key)].slice(0, ITEMS));
  },
  /** It is gone from the base. */
  drop(owner: string, key: string) {
    const items = recent.of(owner);
    if (items.some((x) => seenKey(x) === key))
      write(
        owner,
        items.filter((x) => seenKey(x) !== key),
      );
  },
  dropRecords(owner: string, refs: string[]) {
    const gone = new Set(refs);
    const before = recent.of(owner);
    const kept = before.filter((x) => x.of !== "record" || !gone.has(x.id));
    if (kept.length !== before.length) write(owner, kept);
  },
  /** «Выйти»: nothing of the pages stays in this browser. */
  forget() {
    people = [];
    try {
      window.localStorage.removeItem(KEY);
    } catch {
      // no storage: nothing was kept in it
    }
    emit();
  },
};

export const useRecent = (owner: string | undefined) =>
  useSyncExternalStore(subscribe, () => recent.of(owner));

/** What page an address is, for the list; null — a page that is not a thing: a list, the map, the news. */
export function placeOf(pathname: string, search: Record<string, unknown>): Omit<Seen, "name"> | null {
  const [, at, id] = /^\/(atom|object)\/([^/]+)$/.exec(pathname) ?? [];
  if (at && id) return { of: at === "atom" ? "record" : "document", id: decode(id) };
  if (pathname !== "/records") return null;
  const { crystal, folder, author, ...rest } = search;
  // under a filter it is a list, not the crystal; whose records are shown is a choice of the view
  if (typeof crystal !== "string" || author === "memory") return null;
  if (Object.values(rest).some((v) => v !== undefined && !(Array.isArray(v) && !v.length))) return null;
  if (folder === undefined) return { of: "crystal", id: crystal };
  // «-»: the records without a folder
  return typeof folder === "string" && folder !== "-" ? { of: "folder", id: folder, crystal } : null;
}

function decode(id: string) {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}
