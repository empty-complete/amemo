// The migration service writes its warnings and the reasons of a refusal as English sentences («the folder is deeper
// than 8 levels — placed into …», «kind 'x': the loaded packs have no such code»). The screen shows them in the
// reader's language: each known sentence has its own text; an unknown one is replaced by a plain sentence (the copy
// of the list keeps the original for a report).

type TFn = (key: string, options?: Record<string, unknown>) => string;

const RULES: [RegExp, string, (m: RegExpMatchArray) => Record<string, string>][] = [
  [
    /^(.+): the folder is deeper than (\d+) levels — placed into (.+)$/,
    "deep",
    (m) => ({ path: m[1] ?? "", n: m[2] ?? "", folder: m[3] ?? "" }),
  ],
  [/^kind '([^']*)': the loaded packs have no such code$/, "no_kind", (m) => ({ code: m[1] ?? "" })],
  [
    /^link type '([^']*)': the loaded packs have no such code$/,
    "no_link_type",
    (m) => ({ code: m[1] ?? "" }),
  ],
  [/^[a-z][a-z ]* '([^']*)': the loaded packs have no such code$/, "no_code", (m) => ({ code: m[1] ?? "" })],
  [/^(.+): a symbolic link — skipped$/, "symlink", (m) => ({ path: m[1] ?? "" })],
  [/^the text below the amemo marker is not brought in: move it above the marker$/, "below", () => ({})],
  [/^the record belongs to a connected cloud crystal: change it there$/, "cloud", () => ({})],
  [
    /^the record belongs to a disconnected cloud crystal: connect it again to change it$/,
    "cloud_detached",
    () => ({}),
  ],
  [/^the record lies in the crystal «(.*)»$/, "away", (m) => ({ crystal: m[1] ?? "" })],
  [
    /^(.+): carries the amemo_id of (.+) \(.*\): written as a note of its own$/,
    "same_id",
    (m) => ({ path: m[1] ?? "", other: m[2] ?? "" }),
  ],
  [
    /^(.+): another note of the notebook has the same created time and title — matched as «.*» by its order in the file$/,
    "same_note",
    (m) => ({ path: m[1] ?? "" }),
  ],
  [
    /^(.+): a second notebook named «(.*)» — read as «(.*)»$/,
    "second_book",
    (m) => ({ file: m[1] ?? "", name: m[2] ?? "", next: m[3] ?? "" }),
  ],
  [
    /^(.+): a resource of «(.*)» is not read: over the limit of \d+ bytes$/,
    "resource_big",
    (m) => ({ file: m[1] ?? "", title: m[2] ?? "" }),
  ],
  [
    /^(.+): a resource of «(.*)» is not read: the base64 data is .+$/,
    "resource_broken",
    (m) => ({ file: m[1] ?? "", title: m[2] ?? "" }),
  ],
  [
    /^(.+): «(.*)» is over \d+ characters — not read$/,
    "note_big",
    (m) => ({ file: m[1] ?? "", title: m[2] ?? "" }),
  ],
  [
    /^(.+): the folder is not accepted \(.*\) — placed without a folder$/,
    "no_folder",
    (m) => ({ path: m[1] ?? "" }),
  ],
  [/^\S+ → \S+: the link is not written: .*$/, "no_link", () => ({})],
  [/^revision_stale$/, "stale", () => ({})],
  [/^unknown_code$/, "unknown_code", () => ({})],
  [/^rejected by the check$/, "rejected", () => ({})],
];

function known(t: TFn, text: string): string | null {
  for (const [re, key, args] of RULES) {
    const m = text.match(re);
    if (m) return t(`migrate.svc.${key}`, args(m));
  }
  return null;
}

/** One part of a reason: a known sentence, or the same after what it starts with: the place it names (a path or a
 * note's title stays, «Книга.md: …») or the check's code (dropped, «unknown_code: kind 'x': …»). */
function part(t: TFn, text: string): string | null {
  const whole = known(t, text);
  if (whole !== null) return whole;
  const colon = text.indexOf(": ");
  if (colon <= 0) return null;
  const head = text.slice(0, colon);
  const rest = part(t, text.slice(colon + 2));
  if (rest === null) return null;
  // a field of the program, «items[0]» included, is not shown
  return /^[a-z0-9_]+(\[\d+\])*$/.test(head) ? rest : `${head}: ${rest}`;
}

/** A warning or a reason of the service in the reader's language; parts are joined by «; ». */
export function serviceText(t: TFn, text: string): string {
  // the whole first: the name of a note may have «; » in it
  const whole = known(t, text.trim());
  if (whole !== null) return whole;
  const parts = text.split("; ").map((p) => part(t, p.trim()) ?? (/[А-Яа-яЁё]/.test(p) ? p : null));
  const shown = parts.filter((p): p is string => p !== null);
  return shown.length ? [...new Set(shown)].join("; ") : t("migrate.svc.other");
}
