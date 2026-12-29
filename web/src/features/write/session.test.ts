import views from "../../mocks/fixtures/records-b.json";
import templates from "../../mocks/fixtures/templates.json";
import { authorOf, draftKey, draftMark, editKeyOf, leftDrafts, loadDraft, saveDraft } from "./drafts";
import { HAND } from "./hands";
import { type CheckIssue, type Draft, fromPayload, type Template } from "./proposal";
import {
  type Around,
  differs,
  lostBy,
  lostWords,
  note,
  type Session,
  type SessionState,
  sessionLine,
  setAside,
  settle,
  standing,
  takeUp,
  touch,
  type Waits,
  whyNot,
} from "./session";
import { sourceOf, withSource } from "./source";

const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const KEY = draftKey("edit", N1);
const stored = views[N1].payload as Record<string, unknown>;
const formOf = (kind: string) => (templates as Template[]).find((x) => x.code === kind);
const of = { by: "", crystal: null, base: { id: "r1", n: 1 } };
const opened = (): Draft => ({ ...fromPayload(stored, formOf("note"), "atom"), revision: 1 });
const typed = (state: SessionState, more: Partial<Session> = {}): Draft => ({
  ...opened(),
  label: "Мачта после бури",
  session: { ...touch(undefined, of, state), ...more },
});

const kept = () => Object.keys(window.localStorage).filter((k) => /^amemo\.(draft|aside):/.test(k));

afterEach(() => window.localStorage.clear());

const quiet: Around = {
  way: null,
  slow: false,
  news: true,
  closed: false,
  lives: false,
  lost: null,
  full: false,
};
const silent = typed("ended", { silent: { times: 1, at: 1 } });
const BAD = { source: "---\nkind: [\n---\n" };
const old = { ...typed("typing"), session: undefined };
test.each<[string, Draft, number, Partial<Around>, ReturnType<typeof standing>]>([
  ["on its way: no word", typed("ended"), 1, { way: "waits" }, { shown: true, waits: null }],
  ["on its way for long", typed("ended"), 1, { way: "going", slow: true }, { shown: true, waits: "saving" }],
  ["the record is not read again yet", typed("written", { over: 1 }), 1, {}, { shown: true, waits: null }],
  ["the record has it", typed("written", { over: 1 }), 2, {}, { shown: false, waits: null }],
  ["left where others see it", typed("held"), 1, {}, { shown: true, waits: "held" }],
  ["refused", typed("refused"), 1, {}, { shown: true, waits: "refused" }],
  ["the window was closed over it", typed("typing"), 1, {}, { shown: true, waits: "typed" }],
  ["another wrote meanwhile", typed("typing"), 2, {}, { shown: true, waits: "changed" }],
  ["its «Исходник» is mended first", typed("refused", BAD), 2, {}, { shown: true, waits: "refused" }],
  ["the access is over", typed("held"), 1, { closed: true }, { shown: true, waits: "closed" }],
  ["it is not certain that it says more", typed("typing"), 2, { news: false }, { shown: true, waits: null }],
  ["a draft of 0.1.0a19", old, 1, {}, { shown: true, waits: "typed" }],
  ["one over an older record hides nothing", old, 2, {}, { shown: false, waits: "old" }],
  ["such a one where the access is over", old, 2, { closed: true }, { shown: false, waits: "closed" }],
  ["the shared text has a line of its own", typed("shared"), 1, {}, { shown: false, waits: null }],
  ["typed in another window now", typed("typing"), 1, { lives: true }, { shown: true, waits: null }],
  ["nobody answered", silent, 1, {}, { shown: true, waits: "failed" }],
  ["there is no connection", silent, 1, { lost: "offline" }, { shown: true, waits: "offline" }],
  ["the sign-in is lost", silent, 1, { lost: "signin" }, { shown: true, waits: "signin" }],
  // the record may have it by now: it is not certain that the text says more, and it goes again all the same
  ["nobody answered, over a newer record", silent, 2, { news: false }, { shown: true, waits: "failed" }],
  ["it goes again", silent, 1, { way: "going" }, { shown: true, waits: "saving" }],
  ["the browser is full", typed("typing"), 1, { full: true }, { shown: true, waits: "full" }],
])("a typed text on the page of its record: %s", (_name, draft, revision, around, says) => {
  expect(standing(draft, { revision }, { ...quiet, ...around })).toEqual(says);
});

test("the mark explains a waiting save, an older draft, or a refusal with no reason", () => {
  expect(sessionLine("failed").why).toBe("drafts.why.silent");
  expect(sessionLine("typed").why).toBe("drafts.why.silent");
  expect(sessionLine("old").why).toBe("session.mine_why");
  expect(sessionLine("refused").why).toBe("drafts.why.rejected");
});

const line = (waits: Waits, at?: { seen: boolean; server: boolean }) => {
  const { act, sign, drop } = sessionLine(waits, "нет названия", at);
  return [act?.word ?? null, act?.does ?? null, sign, drop];
};
test("each line has one button, and ✕ only where the text does not go by itself", () => {
  const cloud = { seen: true, server: false };
  expect(line("saving")).toEqual([null, null, false, false]);
  // it goes by itself once the network is back
  expect(line("offline")).toEqual([null, null, false, false]);
  expect(line("signin")).toEqual(["session.sign_in", "signin", false, false]);
  expect(line("failed")).toEqual(["session.again", "go", true, false]);
  expect(line("full")).toEqual(["session.save", "go", true, false]);
  expect(line("typed")).toEqual(["session.again", "go", true, true]);
  // what others will see is sent, and not saved
  expect(line("held", cloud)).toEqual(["session.send", "go", false, true]);
  expect(line("refused")).toEqual(["session.fix", "open", true, true]);
  expect(line("changed")).toEqual(["session.compare", "join", true, true]);
  expect(line("old")).toEqual(["session.compare", "join", true, true]);
  expect(line("closed", cloud)).toEqual(["session.own", "own", true, true]);
  // on a page of a server nobody has a crystal of their own
  expect(line("closed", { seen: true, server: true })).toEqual(["session.copy", "copy", true, true]);
});

test("only a change is news: not a space at the end, a line end or a letter typed and taken back", () => {
  const news = (d: Draft) => differs(d, stored, formOf, () => false);
  const d = opened();
  expect(news(d)).toBe(false);
  expect(news({ ...d, body: `${d.body.replace(/\n/g, "\r\n")} \n` })).toBe(false);
  expect(news({ ...d, body: `${d.body}.` })).toBe(true);
  expect(news({ ...d, values: { ...d.values, tags: ["буря"] } })).toBe(true);
  // another record picked for the same [[name]] is news until the record has the link
  const named = { ...stored, body: { ru: "См. [[Отвес]]" } };
  const picked = { ...fromPayload(named, formOf("note"), "atom"), wiki: { отвес: A3 } };
  expect(differs(picked, named, formOf, () => false)).toBe(true);
  expect(differs(picked, named, formOf, (ref) => ref === A3)).toBe(false);
  // «Исходник»: what is typed there counts, and one that cannot be read is not thrown away
  const inSource = (text: string): Draft => ({ ...d, session: { ...touch(undefined, of), source: text } });
  const source = sourceOf(d, "ru");
  expect(news(inSource(source))).toBe(false);
  expect(news(inSource(source.replace("Отвес", "Наклон")))).toBe(true);
  expect(news(inSource(BAD.source))).toBe(true);
});

test("«Исходник» of an editor has no row it cannot read back, and what they said stays", () => {
  const page = { type: "page", value: "12" };
  const passport = { object: "0193", object_version: 1, object_name: "Паспорт мачты", selectors: [page] };
  const sources = [{ ...passport, quote: "Отвес не больше 2°" }];
  const d: Draft = { ...opened(), values: { ...opened().values, about: [A3] }, sources, basis: "default" };
  const source = sourceOf(d, "ru");
  expect(source).toMatch(/^kind: note$/m);
  expect(source).not.toMatch(/^(about|source|page|basis):/m);
  const read = withSource(d, source.replace("не больше 2°", "до 2°"));
  expect(read).toMatchObject({ values: { about: [A3] }, basis: "default" });
  expect(read.sources).toEqual([{ ...passport, quote: "Отвес до 2°" }]);
});

test("a property typed in «Исходник» gets a code the service takes; one that is a code already stays", () => {
  const source = sourceOf(opened(), "ru").replace("kind: note\n", "$&rope_2: 3 м\nСрок службы: 5 лет\n");
  expect(withSource(opened(), source).extra.slice(-2)).toEqual([
    { property: "rope_2", label: "rope_2", value: "3 м" },
    { property: "srok_sluzhby", label: "Срок службы", value: "5 лет" },
  ]);
});

test("changing a deviation's kind in the source keeps the decision after the edited text", () => {
  const d = { ...opened(), kind: "deviation", body: "Течь", decided: "Заменили" };
  const source = sourceOf(d, "ru").replace("kind: deviation", "kind: note").replace("Течь", "Течь в трубе");
  const note = withSource(d, source, { kind: "deviation", description: { ru: "Закрыли" } });
  expect(note.body).toBe("Течь в трубе\n\nЗаменили");
  expect(note.decided).toBeUndefined();
});

test("a heading «Цитата» in a record without a source stays in its text", () => {
  const d = { ...opened(), body: "Было так.\n\n## Цитата\n> Мачта стоит." };
  expect(withSource(d, sourceOf(d, "ru"))).toMatchObject({ body: d.body, sources: [] });
});

test("a text put aside is not lost, and never comes back over a newer one", () => {
  saveDraft(KEY, typed("ended"));
  const back = setAside(KEY, draftMark(KEY), "undone");
  expect(loadDraft(KEY)).toBeNull();
  expect(kept()).toEqual([expect.stringMatching(/^amemo\.aside:atm:/)]);
  saveDraft(KEY, { ...typed("typing"), label: "Новое" });
  expect(back?.()).toBe(false);
  expect(loadDraft(KEY)?.label).toBe("Новое");
  window.localStorage.removeItem(KEY);
  expect(back?.()).toBe(true);
  expect(loadDraft(KEY)?.label).toBe("Мачта после бури");
  // typed on since: what was looked at is not what lies there
  expect(setAside(KEY, "another text", "removed")).toBeNull();
  // what one puts away of a new record lies aside too, and not among the drafts one goes on with
  const NEW_KEY = draftKey("new", "quote:1a2b");
  saveDraft(NEW_KEY, typed("held"));
  const again = setAside(NEW_KEY, draftMark(NEW_KEY), "removed");
  expect(again?.key).toMatch(/^amemo\.aside:amemo\.draft:new:quote:1a2b:/);
  expect(again?.()).toBe(true);
  expect(loadDraft(NEW_KEY)?.label).toBe("Мачта после бури");
  // one that nobody put away goes on under a key of its own, and knows where it was begun
  const PLACE = draftKey("new", A3);
  saveDraft(PLACE, typed("typing"));
  const own = setAside(PLACE, draftMark(PLACE), "other")?.key ?? "";
  expect(own).toMatch(/^amemo\.draft:new:quote:/);
  expect(loadDraft(own)).toMatchObject({ label: "Мачта после бури", beside: PLACE });
});

test("why one may not write there any more, by the state of its crystal", () => {
  expect(lostBy("revoked")).toBe("closed");
  expect(lostBy("detached")).toBe("closed");
  expect(lostBy("reader")).toBe("read_only");
  expect(lostBy(null, false)).toBe("read_only");
  expect(lostBy("offline")).toBeNull();
  expect(lostWords("closed", "Полигон")).toBe("Доступ к «Полигон» закрыт.\nВаш текст не пропал.");
  expect(lostWords("closed", undefined)).toBe("Ваш текст не пропал.");
});

test("a written text goes once the record that has it is here, and not before", () => {
  saveDraft(KEY, typed("written", { over: 1, written: "r2" }));
  expect(leftDrafts()).toEqual([]); // the sign-in screen offers nothing the record has
  settle(KEY, { revision: 1, revision_id: "r1" });
  expect(loadDraft(KEY)).not.toBeNull();
  settle(KEY, { revision: 2, revision_id: "r2" });
  expect(kept()).toEqual([]);
  // the service took the private words out: the typed text keeps them, aside
  saveDraft(KEY, typed("written", { over: 1, hid: true }));
  settle(KEY, { revision: 2 });
  expect(loadDraft(KEY)).toBeNull();
  expect(kept()).toHaveLength(1);
});

test("what became of a text is noted in that very text: not in a newer one, nor in another window", () => {
  saveDraft(KEY, typed("ended"));
  const was = loadDraft(KEY)?.session as Session;
  expect(note(KEY, was, { state: "refused" })).toBe(true);
  expect(loadDraft(KEY)?.session).toMatchObject({ state: "refused", hand: HAND });
  saveDraft(KEY, { ...typed("typing"), session: touch(was, of) });
  expect(note(KEY, was, { state: "written" })).toBe(false);
  // the pencil in this window takes a text that another one had sent
  saveDraft(KEY, typed("ended", { hand: "other", silent: { times: 2, at: 1 } }));
  const theirs = loadDraft(KEY)?.session as Session;
  takeUp(KEY);
  expect(loadDraft(KEY)?.session).toMatchObject({ state: "typing", hand: HAND });
  expect(note(KEY, theirs, { state: "written" })).toBe(false);
});

test("two people of one browser: neither sees or replaces the text of the other", () => {
  const anna = authorOf({ base: "srv", agent: "person:anna", role: "member" });
  const boris = authorOf({ base: "srv", agent: "person:boris", role: "member" });
  expect(authorOf({ base: "srv", agent: "person:anna" })).toBe(""); // the own amemo has one person
  saveDraft(editKeyOf(N1, anna), { ...typed("held"), session: touch(undefined, { ...of, by: anna }) });
  expect(editKeyOf(N1, anna)).toBe(KEY);
  expect(editKeyOf(N1, boris)).not.toBe(KEY);
  saveDraft(editKeyOf(N1, boris), { ...typed("held"), session: touch(undefined, { ...of, by: boris }) });
  expect(loadDraft(KEY)?.session?.by).toBe(anna);
});

const issue = (code: string, message: string, path = ""): CheckIssue =>
  ({ code, severity: "violation", message, path, ref: "@a" }) as CheckIssue;
test.each<[string, CheckIssue[], string, Partial<Draft>, string | undefined]>([
  ["no answer", [], "amemo не отвечает", {}, undefined],
  ["no title", [issue("required", "Нужен заголовок", "label.ru")], "", { label: "" }, "нет названия"],
  ["a source", [issue("source_unresolved", "source not found: x")], "", {}, "источник не найден"],
  ["one sentence", [issue("template", "Укажите единицу. Например, мм")], "", {}, "укажите единицу"],
  ["a word in capitals stays", [], "PDF не читается.", {}, "PDF не читается"],
])("why a text was not saved, in a few words: %s", (_name, issues, message, sent, why) => {
  expect(whyNot(issues, message, { ...opened(), ...sent })).toBe(why);
});
