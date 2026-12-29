import firstEn from "../app/first/i18n/en.json";
import firstRu from "../app/first/i18n/ru.json";
import bundlesEn from "../features/bundles/i18n/en.json";
import bundlesRu from "../features/bundles/i18n/ru.json";
import dialogueEn from "../features/chat/dialogue-i18n/en.json";
import dialogueRu from "../features/chat/dialogue-i18n/ru.json";
import filesEn from "../features/chat/file-i18n/en.json";
import filesRu from "../features/chat/file-i18n/ru.json";
import chatEn from "../features/chat/i18n/en.json";
import chatRu from "../features/chat/i18n/ru.json";
import connectionsEn from "../features/connections/i18n/en.json";
import connectionsRu from "../features/connections/i18n/ru.json";
import aboutEn from "../features/crystals/about/i18n/en.json";
import aboutRu from "../features/crystals/about/i18n/ru.json";
import crystalsEn from "../features/crystals/i18n/en.json";
import crystalsRu from "../features/crystals/i18n/ru.json";
import docsEn from "../features/documents/i18n/en.json";
import docsRu from "../features/documents/i18n/ru.json";
import keeperEn from "../features/keeper/i18n/en.json";
import keeperRu from "../features/keeper/i18n/ru.json";
import kindsEn from "../features/kinds/i18n/en.json";
import kindsRu from "../features/kinds/i18n/ru.json";
import liveEn from "../features/live/i18n/en.json";
import liveRu from "../features/live/i18n/ru.json";
import newsEn from "../features/news/i18n/en.json";
import newsRu from "../features/news/i18n/ru.json";
import peopleEn from "../features/people/i18n/en.json";
import peopleRu from "../features/people/i18n/ru.json";
import passEn from "../features/people/pass-i18n/en.json";
import passRu from "../features/people/pass-i18n/ru.json";
import notesEn from "../features/record/notes-i18n/en.json";
import notesRu from "../features/record/notes-i18n/ru.json";
import recordsEn from "../features/records/i18n/en.json";
import recordsRu from "../features/records/i18n/ru.json";
import refsEn from "../features/references/i18n/en.json";
import refsRu from "../features/references/i18n/ru.json";
import settingsEn from "../features/settings/i18n/en.json";
import settingsRu from "../features/settings/i18n/ru.json";
import identityEn from "../features/settings/identity/i18n/en.json";
import identityRu from "../features/settings/identity/i18n/ru.json";
import fieldEn from "../features/speech/field-i18n/en.json";
import fieldRu from "../features/speech/field-i18n/ru.json";
import speechEn from "../features/speech/i18n/en.json";
import speechRu from "../features/speech/i18n/ru.json";
import statusbarEn from "../features/statusbar/i18n/en.json";
import statusbarRu from "../features/statusbar/i18n/ru.json";
import stylesEn from "../features/styles/i18n/en.json";
import stylesRu from "../features/styles/i18n/ru.json";
import talkEn from "../features/talk/i18n/en.json";
import talkRu from "../features/talk/i18n/ru.json";
import updatesEn from "../features/updates/i18n/en.json";
import updatesRu from "../features/updates/i18n/ru.json";
import writeEn from "../features/write/i18n/en.json";
import writeRu from "../features/write/i18n/ru.json";
import zoteroEn from "../features/zotero/i18n/en.json";
import zoteroRu from "../features/zotero/i18n/ru.json";
import uiEn from "../ui/i18n/en.json";
import uiRu from "../ui/i18n/ru.json";
import en from "./en.json";
import ru from "./ru.json";

const flat = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]));

test("ru и en имеют одинаковые ключи", () => {
  expect(flat(en).sort()).toEqual(flat(ru).sort());
  expect(flat(keeperEn).sort()).toEqual(flat(keeperRu).sort());
  expect(flat(filesEn).sort()).toEqual(flat(filesRu).sort());
  expect(flat(chatEn).sort()).toEqual(flat(chatRu).sort());
  expect(flat(crystalsEn).sort()).toEqual(flat(crystalsRu).sort());
  expect(flat(dialogueEn).sort()).toEqual(flat(dialogueRu).sort());
  expect(flat(settingsEn).sort()).toEqual(flat(settingsRu).sort());
  expect(flat(newsEn).sort()).toEqual(flat(newsRu).sort());
  expect(flat(docsEn).sort()).toEqual(flat(docsRu).sort());
  expect(flat(refsEn).sort()).toEqual(flat(refsRu).sort());
  expect(flat(stylesEn).sort()).toEqual(flat(stylesRu).sort());
  expect(flat(zoteroEn).sort()).toEqual(flat(zoteroRu).sort());
  expect(flat(liveEn).sort()).toEqual(flat(liveRu).sort());
  expect(flat(aboutEn).sort()).toEqual(flat(aboutRu).sort());
  expect(flat(fieldEn).sort()).toEqual(flat(fieldRu).sort());
  expect(flat(speechEn).sort()).toEqual(flat(speechRu).sort());
  expect(flat(updatesEn).sort()).toEqual(flat(updatesRu).sort());
  expect(flat(connectionsEn).sort()).toEqual(flat(connectionsRu).sort());
  expect(flat(bundlesEn).sort()).toEqual(flat(bundlesRu).sort());
  expect(flat(statusbarEn).sort()).toEqual(flat(statusbarRu).sort());
  expect(flat(uiEn).sort()).toEqual(flat(uiRu).sort());
  expect(flat(recordsEn).sort()).toEqual(flat(recordsRu).sort());
  expect(flat(notesEn).sort()).toEqual(flat(notesRu).sort());
  expect(flat(firstEn).sort()).toEqual(flat(firstRu).sort());
  expect(flat(peopleEn).sort()).toEqual(flat(peopleRu).sort());
  expect(flat(passEn).sort()).toEqual(flat(passRu).sort());
  expect(flat(identityEn).sort()).toEqual(flat(identityRu).sort());
  expect(flat(talkEn).sort()).toEqual(flat(talkRu).sort());
  expect(flat(kindsEn).sort()).toEqual(flat(kindsRu).sort());
  expect(flat(writeEn).sort()).toEqual(flat(writeRu).sort());
  const keys = [
    en,
    keeperEn,
    chatEn,
    filesEn,
    crystalsEn,
    settingsEn,
    newsEn,
    docsEn,
    liveEn,
    stylesEn,
    aboutEn,
    zoteroEn,
    refsEn,
    fieldEn,
    speechEn,
    updatesEn,
    connectionsEn,
    bundlesEn,
    statusbarEn,
    uiEn,
    recordsEn,
    notesEn,
    firstEn,
    peopleEn,
    passEn,
    identityEn,
    talkEn,
    kindsEn,
    writeEn,
  ].flatMap((bundle) => flat(bundle));
  expect(new Set(keys).size).toBe(keys.length);
});

test.each([
  ["Каталист везде назван Каталистом: ни «хранитель», ни keeper в текстах", /хранител|\bkeeper/i],
  ["карточка человека на всех языках — Pass Card", /визитк|business card/i],
])("%s", (_, old) => {
  const bundles = import.meta.glob<{ default: object }>("../**/*i18n/*.json", { eager: true });
  const values = (o: object): string[] =>
    Object.values(o).flatMap((v) =>
      typeof v === "object" && v ? values(v) : typeof v === "string" ? [v] : [],
    );
  expect(Object.keys(bundles).length).toBeGreaterThanOrEqual(16);
  // glossary.json is the list of words not to write, not a bundle of texts
  const named = Object.entries(bundles)
    .filter(([file]) => !file.endsWith("/glossary.json"))
    .flatMap(([file, bundle]) =>
      values(bundle.default)
        .filter((text) => old.test(text))
        .map((text) => `${file}: ${text}`),
    );
  expect(named).toEqual([]);
});

test("Catalyst names the work in progress and its outcome in both languages", () => {
  const words = [newsRu.news.next, newsEn.news.next];
  for (const { crystal, maintenance, statusbar } of [ru, en]) {
    words.push(...Object.values(crystal.pass), ...Object.values(maintenance.reason));
    words.push(statusbar.finished, statusbar.pass_running, statusbar.pass_requested);
  }
  expect(words.join(" ")).not.toMatch(/обход|проход|\bpass\b/i);
});

test("no record status or retired queue in screen text", () => {
  const bundles = import.meta.glob<{ default: object }>("../**/*i18n/{ru,en}.json", { eager: true });
  const allowed = new Set([
    "refs.draft", // a card in a list of references
  ]);
  const status = /^(черновик|проверено( автоматически)?|draft|verified|automatically verified)$/i;
  const queue = /жд[ёуе]т проверки|на проверку|очередь проверки/i;
  const review = /awaiting review|needs review|wait for review|review queue/i;
  const stale: string[] = [];
  function scan(o: object, prefix = "") {
    for (const [k, v] of Object.entries(o)) {
      const key = prefix + k;
      if (typeof v === "object" && v) scan(v, key + ".");
      if (typeof v !== "string" || allowed.has(key)) continue;
      if (status.test(v) || queue.test(v) || review.test(v) || /\bAI\b/.test(v)) stale.push(key + " — " + v);
    }
  }
  expect(Object.keys(bundles).length).toBeGreaterThan(16);
  for (const bundle of Object.values(bundles)) scan(bundle.default);
  expect(stale).toEqual([]);
});
