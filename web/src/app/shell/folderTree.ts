// Состояние дерева папок на этом устройстве: какие разделы раскрыты и сколько уровней вложенности разрешено.
import { useSyncExternalStore } from "react";
import type { TreeAuthor } from "../../api/queries";

const OPEN = "amemo.folders.open";
const NEW_IN = "amemo.folders.new";
const DEPTH = "amemo.folders.depth";
/** По умолчанию — один уровень: папку внутри папки не создают (уже созданные показываются как есть). */
export const DEPTH_DEFAULT = 1;

const read = <T>(key: string, fallback: T): T => {
  try {
    const v = window.localStorage.getItem(key);
    return v == null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
const write = (key: string, v: unknown) => {
  try {
    window.localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // нет хранилища — состояние просто не запомнится
  }
};

let open = new Set<string>(read<string[]>(OPEN, []));
let depth = read<number>(DEPTH, DEPTH_DEFAULT);
let newIn = read<string>(NEW_IN, "");
const subs = new Set<() => void>();
const emit = () => {
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** Снимок для окна переноса: меняется только дерево в окне. */
export const openFolders = (): ReadonlySet<string> => open;

export function setFolderOpen(path: string, value: boolean) {
  if (open.has(path) === value) return;
  open = new Set(open);
  if (value) open.add(path);
  else open.delete(path);
  write(OPEN, [...open]);
  emit();
}

export const inFolder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

export const remapFolderPath = (path: string, from: string, to: string) =>
  inFolder(path, from) ? to + path.slice(from.length) : path;

export function moveFolderPreferences(from: string, to: string) {
  const next = new Set<string>();
  for (const path of open) {
    if (!inFolder(path, to)) next.add(remapFolderPath(path, from, to));
  }
  for (let i = to.indexOf("/"); i >= 0; i = to.indexOf("/", i + 1)) next.add(to.slice(0, i));
  open = next;
  write(OPEN, [...open]);
  const destination = remapFolderPath(newIn, from, to);
  if (newIn !== destination) {
    newIn = destination;
    write(NEW_IN, newIn);
  }
  emit();
}

/** Раскрыт ли раздел дерева; key — путь папки. */
export function useOpen(key: string): [boolean, () => void] {
  const isOpen = useSyncExternalStore(subscribe, () => open.has(key));
  return [isOpen, () => setFolderOpen(key, !open.has(key))];
}

export function useFolderDepth(): [number, (n: number) => void] {
  const n = useSyncExternalStore(subscribe, () => depth);
  return [
    n,
    (v: number) => {
      depth = Math.max(1, Math.min(9, Math.round(v)));
      write(DEPTH, depth);
      emit();
    },
  ];
}

/** Куда класть новые записи этого интерфейса, как в Obsidian: «» — корень (без папки), иначе путь папки. */
export const newNoteFolder = () => newIn;

export function setNewNoteFolder(path: string) {
  newIn = path;
  write(NEW_IN, path);
  emit();
}

export function useNewNoteFolder(): [string, (path: string) => void] {
  return [useSyncExternalStore(subscribe, () => newIn), setNewNoteFolder];
}

/** Свернуть все разделы дерева (Shift+C). */
export function collapseAll() {
  open = new Set();
  write(OPEN, []);
  emit();
}

/** «Новая папка» asked for outside of the tree. The tree gives the deed while the person here may make folders. */
let make: (() => void) | null = null;
export const folderMaker = {
  bind(next: (() => void) | null) {
    make = next;
  },
  can: () => make !== null,
  run: () => make?.(),
};

// выбор записей в дереве: отметка у строки и пробел — добавить или снять, Shift — диапазон по порядку в панели
let picked = new Set<string>();
let anchor: string | null = null;
const pickSubs = new Set<() => void>();
const pickEmit = () => {
  for (const f of pickSubs) f();
};
const pickSub = (f: () => void) => {
  pickSubs.add(f);
  return () => pickSubs.delete(f);
};

export const treePick = {
  get: () => picked,
  set(refs: string[], last: string | null = refs[refs.length - 1] ?? null) {
    picked = new Set(refs);
    anchor = last;
    pickEmit();
  },
  toggle(ref: string) {
    picked = new Set(picked);
    if (picked.has(ref)) picked.delete(ref);
    else picked.add(ref);
    anchor = ref;
    pickEmit();
  },
  /** Диапазон от прошлой выбранной (или открытой — from) до ref по порядку строк в панели (order — ссылки сверху
   * вниз): заменяет выбор, с add — добавляет к нему. */
  range(
    ref: string,
    order: string[],
    { add = false, from = null }: { add?: boolean; from?: string | null } = {},
  ) {
    const start = anchor && order.includes(anchor) ? anchor : from;
    const a = start ? order.indexOf(start) : -1;
    const b = order.indexOf(ref);
    if (a < 0 || b < 0) return treePick.set([ref]);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    picked = new Set([...(add ? picked : []), ...order.slice(lo, hi + 1)]);
    anchor = start;
    pickEmit();
  },
  clear() {
    if (!picked.size) return;
    picked = new Set();
    anchor = null;
    pickEmit();
  },
};

export const useTreePick = () => useSyncExternalStore(pickSub, () => picked);

/** Whose records: the person, the agents, Catalyst, other people. */
export const WRITERS = ["mine", "agents", "keeper", "others"] as const;
export type Writer = (typeof WRITERS)[number];
/** The filter of authors, one for the whole program: everybody, or some writers with commas between them. */
export type LibraryAuthor = "all" | Writer | `${Writer},${string}`;
/** The writers a filter names, in the order of the menu; [] — it hides nobody. */
export const writersOf = (author: string | undefined): Writer[] => {
  const named = author?.split(",") ?? [];
  return WRITERS.filter((w) => named.includes(w));
};
export const authorOf = (writers: readonly Writer[]) =>
  (WRITERS.filter((w) => writers.includes(w)).join(",") || "all") as LibraryAuthor;
/** What the tree and its lists ask the service for: Catalyst's own notes stand in a node of their own under
 * the tree, so «Все» and «Каталист» leave them out — else that node would count them a second time. */
export const treeAuthor = (a: LibraryAuthor): Exclude<TreeAuthor, "all" | "ai"> =>
  a === "all" ? "library" : writersOf(a).includes("keeper") ? `library,${a}` : a;
/** The author of an address (/records?author=): the same words in their own order; words nobody knows are no filter. */
export function addressAuthor(value: string): TreeAuthor | undefined {
  if (value === "library" || value === "memory") return value;
  const a = authorOf(writersOf(value));
  if (a === "all") return undefined;
  return value.startsWith("library,") ? `library,${a}` : a;
}
const AUTHOR = "amemo.library.author";
let author = authorOf(writersOf(String(read<unknown>(AUTHOR, "all"))));

export function useLibraryAuthor(): [LibraryAuthor, (a: LibraryAuthor) => void] {
  return [
    useSyncExternalStore(subscribe, () => author),
    (a: LibraryAuthor) => {
      author = authorOf(writersOf(a));
      write(AUTHOR, author);
      emit();
    },
  ];
}
