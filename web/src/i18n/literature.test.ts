// The texts of the literature work (spec 2026-12-24-amemo-literature-design, chapters 3 and 12; plan, rule 3.3):
// П2.9 — a button label is at most two words, no «бета» / "beta", every key in both languages (a program is
// «агент» / "agent", never AI: glossary.json);
// П3.3 — «Ключ» / "key" never names the cite label (on screen it is «Метка» / "Cite label"; «Ключ» is only the
// person's own key); П2.7 — every button label (a key under a `do` section) is pressed in at least one test of web/e2e.
import en from "./en.json";
import ru from "./ru.json";

type Tree = { [key: string]: string | Tree };
type Bundle = { default: Tree };

/** The literature dictionaries: each part adds its own file under these folders (plan, rule 3.3). */
const bundles = import.meta.glob<Bundle>(
  [
    "../features/documents/**/*i18n/{ru,en}.json",
    "../features/references/**/*i18n/{ru,en}.json",
    "../features/styles/**/*i18n/{ru,en}.json",
    "../features/zotero/**/*i18n/{ru,en}.json",
  ],
  { eager: true },
);
/** The literature roots inside the main dictionary. */
const MAIN_ROOTS = ["source.state", "source.check", "source.page", "nav.documents"];

const e2e = import.meta.glob<string>("../../e2e/**/*.ts", { eager: true, query: "?raw", import: "default" });

const flat = (o: Tree, p = ""): [string, string][] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [[`${p}${k}`, v]] : flat(v, `${p}${k}.`)));
const pick = (tree: Tree, root: string): [string, string][] => {
  const v = root
    .split(".")
    .reduce<string | Tree | undefined>((o, k) => (typeof o === "object" ? o[k] : undefined), tree);
  if (v === undefined) return [];
  return typeof v === "string" ? [[root, v]] : flat(v, `${root}.`);
};

/** [file, key, ru, en] of every literature text; a key missing in one language has an empty text there. */
type Text = { file: string; key: string; ru: string | undefined; en: string | undefined };
const texts: Text[] = (() => {
  const out: Text[] = [];
  const join = (file: string, ruPairs: [string, string][], enPairs: [string, string][]) => {
    const r = new Map(ruPairs);
    const e = new Map(enPairs);
    for (const key of new Set([...r.keys(), ...e.keys()]))
      out.push({ file, key, ru: r.get(key), en: e.get(key) });
  };
  for (const file of Object.keys(bundles).filter((f) => f.endsWith("/ru.json"))) {
    const pair = file.replace(/ru\.json$/, "en.json");
    join(
      file,
      flat((bundles[file] as Bundle).default),
      bundles[pair] ? flat((bundles[pair] as Bundle).default) : [],
    );
  }
  for (const root of MAIN_ROOTS) join("i18n/{ru,en}.json", pick(ru as Tree, root), pick(en as Tree, root));
  return out;
})();
const all = (t: Text) => [t.ru, t.en].filter((s): s is string => s !== undefined);
const isButton = (key: string) => key.split(".").includes("do");

/** Words of a label: a placeholder counts as one word, as «Создать {{count}}» reads «Создать 28». */
const words = (label: string) => label.trim().split(/\s+/).filter(Boolean).length;

/** Statements of the e2e tests that press something: click, double click, tap, check, a key. */
const PRESS = /\.(click|dblclick|tap|check|setChecked|press)\(/;
const statements = (source: string) => source.split(/;\s*\n/).filter((s) => PRESS.test(s));
const quoteRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A quoted literal equal to the text, a placeholder matching anything; or the key itself in quotes. */
const pressed = (sources: string[], key: string, labels: string[]): boolean => {
  const patterns = [
    new RegExp(`(["'\`])${quoteRe(key)}\\1`),
    ...labels.map(
      (label) => new RegExp(`(["'\`])${quoteRe(label).replace(/\\\{\\\{\w+\\\}\\\}/g, "[^\"'`]*")}\\1`),
    ),
  ];
  return sources.some((source) => statements(source).some((s) => patterns.some((re) => re.test(s))));
};

/** «Ключ» / "key" that a literature text may keep, with its reason. Empty: none so far. */
const KEY_OK: Record<string, string> = {};

test("the literature dictionaries are found, each in both languages", () => {
  const files = Object.keys(bundles);
  expect(files).toContain("../features/documents/i18n/ru.json");
  for (const file of files.filter((f) => f.endsWith("/ru.json")))
    expect(files, `${file} has no English pair`).toContain(file.replace(/ru\.json$/, "en.json"));
  expect(texts.length).toBeGreaterThan(0);
});

test("П2.9: every literature key is in both languages", () => {
  const missing = texts
    .filter((t) => !t.ru || !t.en)
    .map((t) => `${t.file} ${t.key}: ru «${t.ru}», en "${t.en}"`);
  expect(missing).toEqual([]);
});

test("П2.9: a button label is at most two words", () => {
  // Critics 16: say explicitly where the file will be removed.
  const allowed = new Map([
    ["docs_cloud.do.take_back", ["Убрать из облака", "Remove from the cloud"]],
    ["docs_cloud.do.remove", ["Удалить у себя"]],
  ]);
  const long = texts
    .filter((t) => isButton(t.key))
    .flatMap((t) =>
      all(t)
        .filter((s) => words(s) > 2 && !allowed.get(t.key)?.includes(s))
        .map((s) => `${t.file} ${t.key}: ${s}`),
    );
  expect(long).toEqual([]);
});

test("П2.9: no «бета» / beta", () => {
  const banned = /(?<!\p{L})(бета|beta)/iu;
  const hits = texts.flatMap((t) =>
    all(t)
      .filter((s) => banned.test(s))
      .map((s) => `${t.file} ${t.key}: ${s}`),
  );
  expect(hits).toEqual([]);
});

test("П3.3: «Ключ» / key does not name the cite label: it is «Метка» / Cite label", () => {
  // «ключевые слова» / "keywords" is another word and stays
  const key = /(?<!\p{L})(ключ(?!ев)\p{L}*|keys?(?!\p{L}))/iu;
  const hits = texts
    .filter((t) => !(t.key in KEY_OK))
    .flatMap((t) =>
      all(t)
        .filter((s) => key.test(s))
        .map((s) => `${t.file} ${t.key}: ${s}`),
    );
  expect(hits).toEqual([]);
});

test("П2.7: every button label of the literature is pressed in a test of web/e2e", () => {
  const sources = Object.values(e2e);
  expect(sources.length).toBeGreaterThan(10);
  // a label goes in quotes into the statement that presses it, or the key itself does
  const untouched = texts
    .filter((t) => isButton(t.key) && !pressed(sources, t.key, all(t)))
    .map((t) => `${t.file} ${t.key}: ${t.ru} / ${t.en}`);
  expect(untouched).toEqual([]);
});

test("the guard of П2.7 sees a press and only a press", () => {
  const spec = [
    'await page.getByRole("button", { name: "Добавить" }).click();',
    "await expect(page.getByText('Папка')).toBeVisible();",
    'await dialog\n  .getByRole("button", { name: `Создать 28` })\n  .click();',
    'await press(page, "docs.do.list").press("Enter");',
  ].join("\n");
  expect(pressed([spec], "docs.do.add", ["Добавить", "Add"])).toBe(true);
  expect(pressed([spec], "docs.do.folder", ["Папка", "Folder"])).toBe(false);
  expect(pressed([spec], "docs.do.create", ["Создать {{count}}", "Create {{count}}"])).toBe(true);
  expect(pressed([spec], "docs.do.list", ["Список", "List"])).toBe(true);
  expect(words("Создать {{count}}")).toBe(2);
  expect(words("Отправить в Zotero")).toBe(3);
});
