// Every string bundle of the interface, the lazy ones included: the same keys in ru and en, no word from the «do not
// write» column of glossary.json, no Russian in an English text and no English sentence in a Russian one.
import glossary from "./glossary.json";

type Bundle = { default: object };
const bundles = import.meta.glob<Bundle>("../**/*i18n/{ru,en}.json", { eager: true });

/** Bundles of the Catalyst (chat, keeper settings, team): part B of the interface pass changes them; a rule that fails
 * there is noted here with its reason, and part B empties this list. */
const PART_B: Record<string, string> = {
  "../features/chat/dialogue-i18n/ru.json": "«учётная запись» in the sign-in sentences of the providers",
  "../features/team/i18n/ru.json": "«учётной записи» in team.device",
};

/** English that a Russian text keeps on purpose: menu paths of other programs, names of their buttons. */
const RU_LATIN_KEYS = new Set(["plugin.menu"]);

const flat = (o: object, p = ""): [string, string][] =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === "object" && v ? flat(v, `${p}${k}.`) : typeof v === "string" ? [[`${p}${k}`, v]] : [],
  );

const files = Object.keys(bundles).sort();
const lang = (file: string) => (file.endsWith("/ru.json") ? "ru" : "en");
const pairs = files
  .filter((f) => lang(f) === "ru")
  .map((ru) => [ru, ru.replace(/ru\.json$/, "en.json")] as const);

test("all bundles are found, each in both languages", () => {
  expect(pairs.length).toBeGreaterThanOrEqual(10);
  for (const [, en] of pairs) expect(files).toContain(en);
});

test.each(pairs)("%s and its English pair have the same keys", (ru, en) => {
  const keys = (file: string) =>
    flat((bundles[file] as Bundle).default)
      .map(([k]) => k)
      .sort();
  expect(keys(en)).toEqual(keys(ru));
});

test("no word from the «do not write» column of the glossary", () => {
  const rules = glossary.terms.flatMap((term) =>
    (["ru", "en"] as const).flatMap((l) =>
      term.do_not_write[l].map((source) => ({ l, re: new RegExp(source, "iu"), term: term.id })),
    ),
  );
  const hits = files
    .filter((file) => !(file in PART_B))
    .flatMap((file) =>
      flat((bundles[file] as Bundle).default).flatMap(([key, text]) =>
        rules
          .filter((r) => r.l === lang(file) && r.re.test(text))
          .map((r) => `${file} ${key} (${r.term}): ${text}`),
      ),
    );
  expect(hits).toEqual([]);
});

test("no Russian in English bundles, no English sentence in Russian ones", () => {
  const hits = files.flatMap((file) =>
    flat((bundles[file] as Bundle).default)
      .filter(([key, text]) => {
        if (lang(file) === "en") return /[А-Яа-яЁё]/.test(text) && !key.startsWith("lang.");
        if (RU_LATIN_KEYS.has(key)) return false;
        // placeholders, commands of the terminal, paths and file names are not words of a sentence
        const words = text
          .replace(/\{\{[^}]*\}\}/g, " ")
          .replace(/\b(amemo|gh)( [a-z-]+)+/g, " ")
          .replace(/\S*[/.]\S*/g, " ");
        return /\b[a-z]{2,} [a-z]{2,}\b/.test(words);
      })
      .map(([key, text]) => `${file} ${key}: ${text}`),
  );
  expect(hits).toEqual([]);
});
