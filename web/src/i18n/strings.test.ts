// Every string bundle of the interface, the lazy ones included: the same keys in ru and en, no word from the «do not
// write» column of glossary.json, no Russian in an English text, no English sentence in a Russian one, no long text.
import chat from "../../../amemo/agents/glossary.json";
import glossary from "./glossary.json";

type Bundle = { default: object };
const bundles = import.meta.glob<Bundle>("../**/{ru,en}.json", { eager: true });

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

// Only the settings heading and the name of the built-in kind may stand alone.
// In the Git error and the file count, check the rest of the sentence too.
function glossaryText(key: string, text: string) {
  if (key === "settings.s_atoms" && /^(Атомы|Atoms)$/.test(text)) return "";
  if (key === "page.kinds.object" && /^(объект|object)$/iu.test(text)) return "";
  if (key === "codes.invalid_git_object") return text.replace(/объект|\bobject\b/iu, "");
  if (key === "bundles.counts") return text.replaceAll("{{objects}}", "");
  // the person has to find this very word on the page of Tailscale
  if (key === "apps.site.forbidden_why") return text.replace("Funnel", "");
  return text;
}

const rules = glossary.terms.flatMap((term) =>
  (["ru", "en"] as const).flatMap((l) =>
    term.do_not_write[l].map((source) => ({ l, re: new RegExp(source, "iu"), term: term.id })),
  ),
);

function forbidden(language: "ru" | "en", key: string, text: string) {
  const value = glossaryText(key, text);
  return rules.filter((r) => r.l === language && r.re.test(value));
}

test("the kind name and the file count do not excuse a generic label", () => {
  expect(forbidden("ru", "page.kinds.object", "Объект")).toHaveLength(0);
  expect(forbidden("ru", "page.kinds.object", "Объекты")).toHaveLength(1);
  expect(forbidden("en", "edit.add_record", "Object")).toHaveLength(1);
  expect(forbidden("en", "bundles.counts", "{{objects}} objects")).toHaveLength(1);
});

test("no word from the «do not write» column of the glossary", () => {
  const hits = files.flatMap((file) =>
    flat((bundles[file] as Bundle).default).flatMap(([key, text]) =>
      forbidden(lang(file), key, text).map((r) => `${file} ${key} (${r.term}): ${text}`),
    ),
  );
  expect(hits).toEqual([]);
});

// the words Catalyst is given live outside the bundles and keep the same rules: he says them to a person
const chatTexts = (l: "ru" | "en") => chat.terms.map((term) => term[l].what);

test("the words of Catalyst use no word from the «do not write» column and no other language", () => {
  const hits = glossary.terms.flatMap((term) =>
    (["ru", "en"] as const).flatMap((l) =>
      term.do_not_write[l].flatMap((source) =>
        chatTexts(l)
          .filter((text) => new RegExp(source, "iu").test(text))
          .map((text) => `${term.id}: ${text}`),
      ),
    ),
  );
  expect(hits).toEqual([]);
  expect(chatTexts("en").filter((text) => /[А-Яа-яЁё]/.test(text))).toEqual([]);
});

test("the words of Catalyst explain the cloud", () => {
  expect(chat.terms.map((term) => term.id)).toEqual(
    expect.arrayContaining(["cloud_crystal", "provider", "account", "exchange"]),
  );
});

test("no Russian in English bundles, no English sentence in Russian ones", () => {
  const hits = files.flatMap((file) =>
    flat((bundles[file] as Bundle).default)
      .filter(([key, text]) => {
        if (lang(file) === "en") return /[А-Яа-яЁё]/.test(text) && !/^(lang|refs\.languages)\./.test(key);
        if (RU_LATIN_KEYS.has(key)) return false;
        // placeholders, commands of the terminal, paths and file names are not words of a sentence
        const words = text
          .replace(/\{\{[^}]*\}\}/g, " ")
          .replace(/\b(amemo|gh|git|pip|docker)( [a-z-]+)+/g, " ")
          .replace(/\S*[/.]\S*/g, " ");
        return /\b[a-z]{2,} [a-z]{2,}\b/.test(words);
      })
      .map(([key, text]) => `${file} ${key}: ${text}`),
  );
  expect(hits).toEqual([]);
});

const TASK = "a task told to a helper, read and changed in a field of several lines";
/**
 * Texts that may stay longer than 90 characters, each with its reason. Every other text says it in fewer words: a
 * long text goes to the guide in docs behind a «Как?» link, not on the screen.
 */
const LONG_OK: Record<string, string> = {
  "keeper.helper.linker.task": TASK,
  "keeper.helper.verifier.task": TASK,
  "keeper.helper.librarian.task": TASK,
};
const LIMIT = 90;

test(`no text longer than ${LIMIT} characters, except the listed ones`, () => {
  const long = files.flatMap((file) =>
    flat((bundles[file] as Bundle).default)
      .filter(([key, text]) => text.length > LIMIT && !(key in LONG_OK))
      .map(([key, text]) => `${file} ${key} (${text.length}): ${text}`),
  );
  expect(long).toEqual([]);
});

test("every exception of the length check is still long", () => {
  const texts = new Map(files.flatMap((file) => flat((bundles[file] as Bundle).default)));
  const stale = Object.keys(LONG_OK).filter((key) => (texts.get(key)?.length ?? 0) <= LIMIT);
  expect(stale).toEqual([]);
});

/** «Ключ» is only the secret; the open part is always «id» (people-network-shared, section 9). */
const ID_WORD = /\bid\b/i;
const KEY_WORD = /ключ|\bkeys?\b/iu;

test("a text with id does not say key", () => {
  const hits = files.flatMap((file) =>
    flat((bundles[file] as Bundle).default)
      .filter(([, text]) => ID_WORD.test(text) && KEY_WORD.test(text))
      .map(([key, text]) => `${file} ${key}: ${text}`),
  );
  expect(hits).toEqual([]);
});
