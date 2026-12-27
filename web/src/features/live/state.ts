// What the strip of a record says about who edits it (spec «Сейчас», «Запись, чтение» and «Обычный редактор»): one
// line, the first that fits. Pure functions: the stream (stream.ts) gives the people, the page draws the line.

export interface LivePerson {
  uid: string;
  name: string | null;
  since?: string;
  room?: string | null;
  /** Only on my own uid: the other computer I edit on. */
  device?: string | null;
}

export type LiveLine =
  | { key: "you_there"; name: string }
  | { key: "one" | "too"; a: string; since?: string }
  | { key: "few"; names: string }
  | { key: "many"; a: string; count: number };

/** The people who edit, in the order they began, without me on this computer; me on another computer stays. */
export function others(people: LivePerson[] | undefined, you: string | undefined): LivePerson[] {
  return [...(people ?? [])]
    .filter((p) => p.uid !== you || !!p.device)
    .sort((x, y) => (x.since ?? "").localeCompare(y.since ?? ""));
}

/** The line: my other computer first, then «Анна правит» (in the editor «Анна тоже правит»), «Анна, Борис правят»,
 * and from four people «Анна и ещё 3 правят». */
export function liveLine(
  people: LivePerson[] | undefined,
  you: string | undefined,
  editing: boolean,
  someone: string,
): LiveLine | null {
  const list = others(people, you);
  if (!list.length) return null;
  const mine = list.find((p) => p.uid === you);
  const rest = list.filter((p) => p.uid !== you);
  if (!rest.length && mine) return { key: "you_there", name: mine.device ?? someone };
  const name = (p: LivePerson) => p.name?.trim() || someone;
  const [first] = rest;
  if (!first) return null;
  if (rest.length === 1) return { key: editing ? "too" : "one", a: name(first), since: first.since };
  if (rest.length <= 3) return { key: "few", names: rest.map(name).join(", ") };
  return { key: "many", a: name(first), count: rest.length - 1 };
}

/** «с 14:05»: the time of day the first editor began, in the person's own clock. */
export function sinceTime(since: string | undefined, lang: string): string | null {
  if (!since) return null;
  const at = new Date(since);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
}
