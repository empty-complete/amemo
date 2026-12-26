// Every string bundle of the interface, the lazy ones included: the same keys in ru and en, no word from the «do not
// write» column of glossary.json, no Russian in an English text, no English sentence in a Russian one, no long text.
import chat from "../../../amemo/agents/glossary.json";
import glossary from "./glossary.json";

type Bundle = { default: object };
const bundles = import.meta.glob<Bundle>("../**/*i18n/{ru,en}.json", { eager: true });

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
  const hits = files.flatMap((file) =>
    flat((bundles[file] as Bundle).default).flatMap(([key, text]) =>
      rules
        .filter((r) => r.l === lang(file) && r.re.test(text))
        .map((r) => `${file} ${key} (${r.term}): ${text}`),
    ),
  );
  expect(hits).toEqual([]);
});

// the chat's own words (term tips, «Вопросы», first questions) live outside the bundles and keep the same rules
const chatTexts = (l: "ru" | "en") => [
  ...chat.terms.flatMap((term) => [term[l].what, term[l].use]),
  ...chat.questions.flatMap((question) => [question[l].q, question[l].a]),
  ...Object.values(chat.starters).map((s) => s[l]),
];

test("the chat's glossary uses no word from the «do not write» column and no other language", () => {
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

test("the chat's glossary explains the words of the cloud", () => {
  expect(chat.terms.map((term) => term.id)).toEqual(
    expect.arrayContaining(["cloud_crystal", "provider", "account", "exchange"]),
  );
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

/**
 * Texts that may stay longer than 90 characters, each with its reason. Every other text says it in fewer words: a
 * long text goes to the guide in docs behind a «Как?» link, not on the screen.
 */
const LONG_OK: Record<string, string> = {
  "changes.reverted": "four counts of one undo in one line; the placeholders alone take 40 characters",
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

/**
 * No new text says «агент» or agent: on the screen it is «AI» (people-network-shared, sections 6 and 9). These keys
 * said it before the rule; the list only gets shorter.
 */
const AGENT_WORD = /агент|agent/iu;
const AGENT_OLD = new Set([
  "agents.codexNote",
  "agents.lead",
  "agents.title",
  "bundles.from",
  "carousel.review",
  "changes.model",
  "chat.activity.disconnected",
  "chat.errors.client_error",
  "chat.errors.timeout",
  "crystals.project_unbind_confirm",
  "crystals.projects_empty",
  "crystals.projects_intro",
  "crystals.purpose_agent_inbox",
  "done.find",
  "done.write",
  "edit.summary_ph",
  "error.code.agent_bad_output",
  "error.code.agent_failed",
  "error.code.agent_limit",
  "error.code.agent_missing",
  "error.code.agent_signed_out",
  "error.code.agent_timeout",
  "error.code.bad_agent",
  "error.code.executor_unsupported",
  "error.code.task_claimed",
  "install.stages.agents",
  "join.token_once",
  "keeper.destination_agent_inbox",
  "keeper.destination_agent_inbox_hint",
  "keeper.pick",
  "kind.by_agents",
  "kind.change_keeps",
  "kind.open",
  "kind.pinned",
  "kind.suggestions",
  "kind.unpin",
  "lang.lead",
  "linkhistory.withdraw_hint",
  "maintenance.reason.auth_required",
  "maintenance.reason.cancelled",
  "maintenance.reason.client_error",
  "maintenance.reason.executor_incompatible",
  "maintenance.reason.executor_missing",
  "maintenance.reason.executor_unsupported",
  "maintenance.reason.exit",
  "maintenance.reason.killed",
  "maintenance.reason.output_undecodable",
  "maintenance.reason.spawn_failed",
  "maintenance.reason.timeout",
  "maintenance.reason.usage_limit",
  "map.empty_agents",
  "record.agent_view",
  "record.hint.summary",
  "record.mode_agent",
  "roles.author_agent",
  "roles.scope_agents",
  "search.authorAgent",
  "search.scope_agents",
  "source.ask_agent",
  "source.task_open",
  "source.task_set",
  "start.paused.lead",
]);

test("no new text says agent", () => {
  const hits = files.flatMap((file) =>
    flat((bundles[file] as Bundle).default)
      .filter(([key, text]) => AGENT_WORD.test(text) && !AGENT_OLD.has(key))
      .map(([key, text]) => `${file} ${key}: ${text}`),
  );
  expect(hits).toEqual([]);
});

test("every old key with agent still says it", () => {
  const texts = files.flatMap((file) => flat((bundles[file] as Bundle).default));
  const still = new Set(texts.filter(([, text]) => AGENT_WORD.test(text)).map(([key]) => key));
  expect([...AGENT_OLD].filter((key) => !still.has(key))).toEqual([]);
});
