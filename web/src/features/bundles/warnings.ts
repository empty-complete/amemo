// The service writes the warnings of a bundle as English sentences with record ids («atm:…: the folder 'a' is not
// set: …»). The screen says each known one in the reader's language, the same ones once with their number; a sentence
// not known here is shown as it came.

type TFn = (key: string, options?: Record<string, unknown>) => string;

const RULES: [RegExp, string, (m: RegExpMatchArray) => Record<string, string>][] = [
  [/^packs of kinds from the bundle are installed: (.+)$/, "packs", (m) => ({ list: m[1] ?? "" })],
  [
    /^(\S+): \S+ (['"])(.*)\2 is already in the crystal as obj:.*; versions \[(.+)\], which sources do not refer to/,
    "known_source_part",
    (m) => ({ name: m[3] || (m[1] ?? ""), list: m[4] ?? "" }),
  ],
  [
    /^(\S+): \S+ (['"])(.*)\2 is already in the crystal as obj:/,
    "known_source",
    (m) => ({ name: m[3] || (m[1] ?? "") }),
  ],
  [/ — the local one stays$/, "local_stays", () => ({})],
  [/: the path (.+) already belongs to the object obj:/, "path", (m) => ({ path: m[1] ?? "" })],
  [/: the file of version (\d+) is not kept — /, "file_lost", (m) => ({ n: m[1] ?? "" })],
  [/ — the bundle does not change it: retiring is decided here$/, "record_stays", () => ({})],
  [/^link .+: retired in the bundle, but .+: it is not retired$/, "link_stays", () => ({})],
  [/^link .+: (withdrawn locally by the owner|retired locally) — it stays /, "link_removed", () => ({})],
  [/^split '.*': /, "split", () => ({})],
  [/^molecule '.*': /, "group", () => ({})],
  [/: own check against the file — no_file$/, "quote_no_file", () => ({})],
  [/: own check against the file — \w+$/, "quote", () => ({})],
  [/^\S+: the folder (['"])(.*)\1 is not set: /, "folder", (m) => ({ path: m[2] ?? "" })],
  [/^concept ([^\s:]+): .+ — skipped$/, "concept", (m) => ({ code: m[1] ?? "" })],
  [/^(.+): the text below the amemo marker is not brought in: /, "below", (m) => ({ path: m[1] ?? "" })],
  [/^(.+): записи \S+ в кристалле нет — загружается как новая$/, "fresh", (m) => ({ path: m[1] ?? "" })],
  [/^(\d+) other versions of records in the bundle /, "other_versions", (m) => ({ n: m[1] ?? "" })],
  [/^\d+ files are not here and are left out: (.+)$/, "no_files", (m) => ({ list: m[1] ?? "" })],
];

function say(t: TFn, text: string): string {
  for (const [re, key, args] of RULES) {
    const m = text.match(re);
    if (m) return t(`bundles.warn.${key}`, args(m));
  }
  return text;
}

/** The warnings in the reader's language; the same one said of several records stands once, with their number. */
export function bundleWarnings(t: TFn, warnings: string[]): string[] {
  const times = new Map<string, number>();
  for (const w of warnings) {
    const text = say(t, w);
    times.set(text, (times.get(text) ?? 0) + 1);
  }
  return [...times].map(([text, n]) => (n > 1 ? `${text} · ${n}` : text));
}
