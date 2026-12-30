// The way of a typed text to the service without its page (land.ts): at every moment the words are in this browser or
// in the record, and the record gets them once.
import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { onTestFinished } from "vitest";
import { auth } from "../../api/auth";
import { q } from "../../api/queries";
import { teamQ } from "../../api/queries/team";
import { setNewNoteFolder } from "../../app/shell/folderTree";
import views from "../../mocks/fixtures/records-b.json";
import me from "../../mocks/fixtures/session.json";
import templates from "../../mocks/fixtures/templates.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { connectTeam, remote, TEAM, TEAM_NAME } from "../../mocks/team";
import {
  ID,
  N1,
  noDispute,
  REASON,
  revisionId,
  type Service,
  typedService,
  VALUE,
  watchWords,
} from "../../test/typedService";
import { laidDown, layDown } from "./asked";
import { ASIDE, authorOf, draftKey, keysOf, loadDraft, ownDraftKey, saveDraft } from "./drafts";
import { HAND, livingHands } from "./hands";
import { endText, type Fate, landText, nextTry, tryAgain } from "./land";
import { type Draft, emptyDraft, fromPayload, type Template } from "./proposal";
import { type Session, type SessionState, touch } from "./session";
import { sourceOf } from "./source";
import { flushAll, resetQueue, undo, usePending, wayOf } from "./submitQueue";

const KEY = draftKey("edit", N1);
const TYPED = "Крепление мачты";
const of = { by: "", crystal: null, base: { id: revisionId(1), n: 1 } };
const note = (templates as Template[]).find((x) => x.code === "note");

/** A new title over the first revision; its editor is gone. */
function lay(more: Partial<Session> = {}, state: SessionState = "ended") {
  const text: Draft = { ...fromPayload(views[N1].payload, note, "atom"), revision: 1, label: TYPED };
  saveDraft(KEY, { ...text, session: { ...touch(undefined, of, state), ...more } });
}
/** What the pages know of the person and the crystals. */
function known(who: object = me, updatedAt?: number) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(q.session().queryKey, who as never, { updatedAt });
  qc.setQueryData(q.crystals().queryKey, { crystals: [] } as never);
  return qc;
}
/** The same, with a cloud crystal beside one's own. */
function knownTeam(state = "in_sync") {
  const qc = known();
  const crystals = [{ id: TEAM, name: TEAM_NAME, main: false, remote: remote({ state }) }];
  qc.setQueryData(q.crystals().queryKey, { crystals } as never);
  return qc;
}
/** The text goes out, nobody answers, and its packet has left the queue. */
async function unanswered(qc: QueryClient) {
  expect(await landText(qc, KEY, {}, true)).toBe("silent");
  await vi.waitFor(() => expect(wayOf(ID)).toBeNull());
}
const gone = () => vi.waitFor(() => expect(loadDraft(KEY)).toBeNull());

afterEach(() => {
  resetQueue();
  auth.clear();
  window.localStorage.clear();
});

test.each<[Service["answers"], Fate, SessionState]>([
  ["ok", "written", "written"],
  ["refused", "kept", "refused"],
  ["lost", "silent", "ended"],
  ["unlinked", "silent", "ended"],
  ["away", "silent", "ended"],
  ["signin", "silent", "ended"],
  ["old", "silent", "ended"],
])("the answer is «%s»: the text is %s, and its words are always somewhere", async (answers, fate, state) => {
  const seen = typedService();
  seen.answers = answers;
  // the record is read again only after the answer was noted
  let read: () => void = () => {};
  seen.slow = new Promise<void>((done) => {
    read = done;
  });
  lay();
  const lost = watchWords(seen, TYPED);
  expect(await landText(known(), KEY, {}, true)).toBe(fate);
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, session: { state } });
  read();
  if (fate === "written") await gone();
  expect(lost()).toBe(0);
});

test("a voice replacement keeps its reason when packed anew until someone types", async () => {
  const seen = typedService();
  lay({ voice: true });
  const qc = known();
  seen.answers = "away";
  await unanswered(qc);
  seen.answers = "refused";
  expect(await landText(qc, KEY, {}, true)).toBe("kept");
  expect(seen.packets).toHaveLength(3);
  expect(seen.packets[2]).toMatchObject({ reason: "voice" });
  expect(seen.packets[2]?.client_key).not.toBe(seen.packets[0]?.client_key);
  typeOn({ label: TYPED + " М-2" });
  seen.answers = "ok";
  expect(await landText(qc, KEY, {}, true)).toBe("written");
  await gone();
  expect(seen.packets.at(-1)).not.toHaveProperty("reason");
});

const LOST: Service["answers"][] = ["lost", "unlinked"];
test.each(LOST)("no answer (%s): the very same goes again under its key, and is written once", async (no) => {
  const seen = typedService();
  seen.answers = no;
  lay();
  const qc = known();
  await unanswered(qc);
  seen.answers = "ok";
  tryAgain(qc, "", true);
  await gone();
  expect(seen.packets).toHaveLength(2);
  expect(seen.packets[1]).toEqual(seen.packets[0]);
  expect(seen.revisions).toHaveLength(2);
});

test("letters typed after a packet nobody answered go over it, not beside it", async () => {
  const seen = typedService();
  seen.answers = "lost";
  lay();
  const qc = known();
  await landText(qc, KEY, {}, true);
  const left = loadDraft(KEY) as Draft;
  saveDraft(KEY, { ...left, label: `${TYPED} М-2`, session: touch(left.session, of, "ended") });
  seen.answers = "ok";
  expect(await landText(qc, KEY, {}, true)).toBe("written");
  expect(seen.packets[1]).toEqual(seen.packets[0]); // whether it was written is asked first
  expect(seen.sent.map((x) => x.base_revision)).toEqual([1, 1, 2]);
  expect(seen.revisions.map((x) => x.label)).toEqual([
    views[N1].payload.label,
    { ru: TYPED },
    { ru: `${TYPED} М-2` },
  ]);
});

test("after a lost answer the next edit uses the other language from the confirmed revision", async () => {
  const seen = typedService();
  seen.answers = "lost";
  lay();
  const copied = { label: { ru: TYPED, en: "Mast" } };
  saveDraft(KEY, { ...(loadDraft(KEY) as Draft), copied });
  const qc = known();
  await unanswered(qc);
  const label = { ru: TYPED, en: "Main mast" };
  seen.revisions[1] = { ...seen.revisions[1], label };
  typeOn({ label: "Мачта М-2" });
  seen.answers = "ok";
  expect(await landText(qc, KEY, {}, true)).toBe("written");
  expect(seen.revisions.at(-1)?.label).toEqual({ ru: "Мачта М-2", en: label.en });
});

test("a text another window took meanwhile is not sent by this one", async () => {
  const seen = typedService();
  lay();
  void landText(known(), KEY);
  await vi.waitFor(() => expect(wayOf(ID)).toBe("waits"));
  const left = loadDraft(KEY) as Draft;
  const session = { ...touch(left.session, of), hand: "another" };
  window.localStorage.setItem(KEY, JSON.stringify({ ...left, label: `${TYPED} М-2`, session }));
  window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
  flushAll();
  expect(seen.sent).toEqual([]);
  expect(loadDraft(KEY)?.label).toBe(`${TYPED} М-2`);
});

test("typed while the record was one's own and published since: it waits there for a press", async () => {
  connectTeam();
  const seen = typedService({ crystal: { id: TEAM, name: TEAM_NAME } });
  lay();
  const qc = knownTeam();
  expect(await landText(qc, KEY, {}, true)).toBe("kept");
  expect(seen.sent).toEqual([]);
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, session: { state: "held", crystal: TEAM } });
  // the press is for those who see it there
  expect(await endText(qc, KEY, "press", {}, true)).toBe("written");
  expect(seen.sent).toHaveLength(1);
});

test("no way to the server of its crystal: the text has no time to undo, and waits as it is", async () => {
  const seen = typedService({ crystal: { id: TEAM, name: TEAM_NAME } });
  seen.answers = "unlinked";
  lay({ crystal: TEAM });
  const qc = knownTeam("offline");
  // it is sent at once: no line says «Сохранено» of what is not saved
  expect(await landText(qc, KEY)).toBe("silent");
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, session: { state: "ended", silent: { away: true } } });
  resetQueue();
  // a record its server does not know yet is written on this computer, as any other
  lay({ crystal: TEAM });
  qc.setQueryData(teamQ.records(TEAM).queryKey, { records: [{ ref: N1, state: "unsent" }] } as never);
  void landText(qc, KEY);
  await vi.waitFor(() => expect(wayOf(ID)).toBe("waits"));
});

test("a text left in the room of a shared one goes out as such: its letters may be those of others", async () => {
  const seen = typedService();
  lay({ room: { id: "R", others: true } }, "held");
  const left = loadDraft(KEY) as Draft;
  const session = touch(left.session, of, "held"); // letters typed over it later do not make it one's own
  saveDraft(KEY, { ...left, label: `${TYPED} М-2`, session });
  expect(await endText(known(), KEY, "press", {}, true)).toBe("written");
  expect(seen.sent).toMatchObject([{ payload: { label: { ru: `${TYPED} М-2` } }, room: "R" }]);
});

test("joined by itself without what stands in <private>…</private>: the typed words stay aside", async () => {
  const seen = typedService({}, [views[N1].payload, views[N1].payload]);
  noDispute();
  lay();
  const body = "Хомуты <private>у Бориса</private> затянуты.";
  saveDraft(KEY, { ...(loadDraft(KEY) as Draft), body });
  expect(await landText(known(), KEY, {}, true)).toBe("written");
  await gone();
  expect(seen.sent).toMatchObject([{ base_revision: 2, payload: { body: { ru: "Хомуты  затянуты." } } }]);
  expect(keysOf(ASIDE).map((key) => loadDraft(key)?.body)).toEqual([body]);
});

test("links alone wait as a text does when nobody answers, and go again as they were", async () => {
  const seen = typedService();
  seen.answers = "away";
  const taken: string[] = [];
  let away = true;
  server.use(
    http.post("/api/v1/links/:id/withdraw", ({ params }) => {
      if (away) return problem(503, "away");
      taken.push(String(params.id));
      return HttpResponse.json({ veto_id: "v-1", retired_link_id: String(params.id), withdrawn: 1 });
    }),
  );
  const other = { ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000014", label: "Точка росы", kind: "term" };
  const text: Draft = { ...fromPayload(views[N1].payload, note, "atom"), revision: 1 };
  const links = { ties: [{ rel: "see_also", other }], untied: [{ id: "l-1", ref: other.ref }] };
  saveDraft(KEY, { ...text, ...links, session: touch(undefined, of, "ended") });
  const qc = known();
  await unanswered(qc);
  expect(loadDraft(KEY)).toMatchObject({ ...links, session: { state: "ended" } });
  expect(taken).toEqual([]);
  seen.answers = "ok";
  await unanswered(qc);
  // the new link is there: only the other one is still to be taken away
  expect(loadDraft(KEY)?.ties).toBeUndefined();
  away = false;
  expect(await landText(qc, KEY, {}, true)).toBe("written");
  expect(seen.packets).toHaveLength(2);
  expect(seen.packets[1]).toEqual(seen.packets[0]);
  expect(seen.packets[1]).toMatchObject({ proposals: [], links: [{ src: N1, dst: other.ref }] });
  expect(taken).toEqual(["l-1"]);
  await gone();
});

const speed = (amount: number) => [
  { property: "speed", label: "Скорость", raw: `${amount}`, value: { amount, unit: "MTS" } },
];
/** A value of the thing, typed with its text or alone (label: that of the record). */
function layValue(label = views[N1].payload.label.ru) {
  lay();
  saveDraft(KEY, { ...(loadDraft(KEY) as Draft), label, facts: speed(5) });
}
/** One more letter after the packet nobody answered. */
function typeOn(more: Partial<Draft>) {
  const left = loadDraft(KEY) as Draft;
  saveDraft(KEY, { ...left, ...more, session: touch(left.session, of, "ended") });
}
/** The numbers of the records made of values, in the order they were written. */
const amounts = (seen: Service) =>
  seen.beside.map((x) => (x.payload.content as { values: { amount: number }[] }).values[0]?.amount);

test.each([
  ["with the text", TYPED],
  ["alone", undefined],
])("a value %s, no answer, one more letter: the value is written once", async (_, label) => {
  const seen = typedService();
  seen.answers = "lost";
  layValue(label);
  const qc = known();
  await unanswered(qc);
  typeOn({ label: `${TYPED} М-2` });
  seen.answers = "ok";
  expect(await landText(qc, KEY, {}, true)).toBe("written");
  expect(amounts(seen)).toEqual([5]);
  expect(seen.revisions.at(-1)?.label).toEqual({ ru: `${TYPED} М-2` });
});

test("a value typed over after its packet went out changes the record made of it", async () => {
  const seen = typedService();
  seen.answers = "lost";
  layValue();
  const qc = known();
  await unanswered(qc);
  typeOn({ facts: speed(6) });
  seen.answers = "ok";
  expect(await landText(qc, KEY, {}, true)).toBe("written");
  expect(amounts(seen)).toEqual([5, 6]);
  expect(seen.beside[1]).toMatchObject({ record_id: VALUE.slice(4), base_revision: 1 });
});

test("a value alone goes into the folder for new records", async () => {
  typedService();
  const moved: unknown[] = [];
  server.use(
    http.post("/api/v1/records/move", async ({ request }) => {
      moved.push(await request.json());
      return HttpResponse.json({ moved: [], count: 0 });
    }),
  );
  setNewNoteFolder("Замеры");
  onTestFinished(() => setNewNoteFolder(""));
  layValue();
  expect(await landText(known(), KEY, {}, true)).toBe("written");
  expect(moved).toEqual([{ refs: [VALUE], folder: "Замеры", create: false }]);
});

test.each<[string, boolean]>([
  ["", false],
  [" М-2", false],
  ["", true],
  [" М-2", true],
])("no answer, then published (typed since: «%s», a new start: %s): it waits too", async (more, anew) => {
  connectTeam();
  const page: { crystal?: object } = {};
  const seen = typedService(page);
  seen.answers = "away";
  lay();
  let qc = knownTeam();
  await unanswered(qc);
  const left = loadDraft(KEY) as Draft;
  const label = `${TYPED}${more}`;
  const session = { ...touch(left.session, of, "ended"), silent: left.session?.silent };
  if (more) saveDraft(KEY, { ...left, label, session });
  // another window publishes it: this one still has it as one's own, and a new start has not read it
  page.crystal = { id: TEAM, name: TEAM_NAME };
  seen.answers = "ok";
  if (anew) {
    qc = knownTeam();
    expect(await endText(qc, KEY, "leave", {}, true)).toBe("kept");
  } else tryAgain(qc, "", true);
  const held = { label, session: { state: "held", crystal: TEAM } };
  await vi.waitFor(() => expect(loadDraft(KEY)).toMatchObject(held));
  expect(seen.packets).toHaveLength(1);
  expect(await endText(qc, KEY, "press", {}, true)).toBe("written");
  expect(seen.revisions.at(-1)?.label).toEqual({ ru: label });
});

test("after a sign-in a text goes only for the one who typed it", async () => {
  const seen = typedService();
  const person = (agent: string) => ({ ...me, agent, role: "member" });
  const [anna, boris] = [person("person:anna"), person("person:boris")];
  const by = authorOf(anna);
  lay({ by, silent: { times: 1, at: 1 } });
  const qc = known(anna, 1);
  // signed in anew, and the service has not said yet who it is
  auth.set("token", false);
  expect(await landText(qc, KEY, {}, true)).toBe("silent");
  qc.setQueryData(q.session().queryKey, boris as never);
  expect(nextTry(authorOf(boris))).toBeNull();
  expect(await landText(qc, KEY, {}, true)).toBe("gone");
  expect(seen.sent).toEqual([]);
  expect(loadDraft(KEY)?.label).toBe(TYPED);
  qc.setQueryData(q.session().queryKey, anna as never);
  expect(await landText(qc, KEY, {}, true)).toBe("written");
});

test("a text nobody answered goes again after 5 s, 30 s and then each 2 min; no other one does", () => {
  const next = (more: Partial<Session>, state?: SessionState) => {
    lay(more, state);
    return nextTry("");
  };
  const at = 1000;
  expect(next({ silent: { times: 1, at } })).toBe(6_000);
  expect(next({ silent: { times: 2, at } })).toBe(31_000);
  expect(next({ silent: { times: 9, at } })).toBe(121_000);
  expect(next({ silent: { times: 1, at }, hand: "another" })).toBeNull();
  expect(next({})).toBeNull();
  expect(next({}, "held")).toBeNull();
});

test("a text is left alone while the window that types it is there", async () => {
  // a page over plain http has no locks: two minutes without a letter say that the window is gone
  let lives = await livingHands();
  expect(lives({ hand: HAND, at: 0 })).toBe(true);
  expect(lives({ hand: "another", at: Date.now() - 60_000 })).toBe(true);
  expect(lives({ hand: "another", at: Date.now() - 180_000 })).toBe(false);
  const query = async () => ({ held: [{ name: "amemo.hand:another" }] });
  Object.defineProperty(navigator, "locks", { configurable: true, value: { query } });
  lives = await livingHands();
  Reflect.deleteProperty(navigator, "locks");
  expect(lives({ hand: "another", at: 0 })).toBe(true);
  expect(lives({ hand: "a closed one", at: Date.now() })).toBe(false);
});

const [FRESH, MAST, NAME] = [draftKey("new", null), ownDraftKey("a1"), "Мачта 2"];
const ABOUT = views[N1].payload.about;
const made = { ref: VALUE, label: NAME, by: "" };
/** «О чём» of a text that ended waits for a record begun there. */
function ask(key = KEY) {
  if (key === KEY) lay();
  else saveDraft(key, { ...emptyDraft(), label: TYPED, session: touch(undefined, of, "ended") });
  const asked = [{ key: MAST, label: NAME, at: "values.about" }];
  saveDraft(key, { ...(loadDraft(key) as Draft), asked });
}
/** The text of that record. */
function begun(state: SessionState = "ended", more: Partial<Session> = {}) {
  const session = { ...touch(undefined, of, state), ...more };
  saveDraft(MAST, { ...emptyDraft(), label: NAME, wanted: { kinds: [] }, session });
}
const waits = (key: string) => vi.waitFor(() => expect(wayOf(key)).toBe("waits"));
const lines = () => {
  const { result, unmount } = renderHook(usePending);
  unmount();
  return result.current;
};
const labels = (seen: Service) => seen.sent.map((x) => (x.payload.label as { ru: string }).ru);

test("a change in the source left in another window checks the field before taking its record", async () => {
  const seen = typedService();
  ask();
  const left = loadDraft(KEY) as Draft;
  const source = sourceOf(left, "ru").replace("kind: note", "kind: artifact");
  saveDraft(KEY, { ...left, session: { ...touch(undefined, of, "held"), source } });
  layDown(MAST, made);
  expect(await endText(known(), KEY, "press", {}, true)).toBe("written");
  expect(lines().map((x) => x.toast)).toContain(`Нет поля для связи с «${NAME}»`);
  expect(seen.sent[0]?.payload.kind).toBe("artifact");
  expect(laidDown(MAST)?.ref).toBe(VALUE);
});

test.each([
  ["over a record", KEY],
  ["of a new one", FRESH],
])("both texts end within a second (%s): the record begun from the field goes first", async (_, key) => {
  const seen = typedService();
  const qc = known();
  ask(key);
  begun();
  void landText(qc, MAST);
  await waits(MAST);
  expect(await landText(qc, key, {}, true)).toBe("written");
  expect(labels(seen)).toEqual([NAME, TYPED]);
  expect(seen.sent[1]?.payload.about).toEqual(key === KEY ? [...ABOUT, VALUE] : [VALUE]);
  expect(laidDown(MAST)).toBeNull();
});

test("the record ended in another window: its address is waited for and goes with the text", async () => {
  const seen = typedService();
  ask();
  begun("ended", { hand: "another" });
  const fate = landText(known(), KEY, {}, true);
  await vi.waitFor(() => expect(wayOf(ID)).toBe("going"));
  layDown(MAST, made);
  expect(await fate).toBe("written");
  expect(labels(seen)).toEqual([TYPED]);
  expect(seen.sent[0]?.payload.about).toEqual([...ABOUT, VALUE]);
});

const NO_LINK = `«${NAME}» ещё не записана: связи нет`;
test.each<[string, (qc: QueryClient) => unknown, boolean]>([
  ["is still typed", () => begun("typing"), true],
  ["is of another person", () => begun("ended", { by: "boris" }), true],
  [
    "was taken back",
    async (qc) => {
      begun();
      void landText(qc, MAST);
      await waits(MAST);
      undo(lines()[0]?.id ?? "");
    },
    true,
  ],
  ["was thrown away", () => layDown(MAST, { ...made, by: "boris" }), false],
])("the record begun from a field %s: the text goes without it", async (_, put, says) => {
  const seen = typedService();
  const qc = known();
  await put(qc);
  ask();
  void landText(qc, KEY);
  await waits(ID);
  expect(lines().map((x) => x.toast === NO_LINK)).toEqual([says]);
  flushAll();
  await gone();
  expect(labels(seen)).toEqual([TYPED]);
  expect(seen.sent[0]?.payload.about).toEqual(ABOUT);
});

test("the record begun from a field is refused: the text stays, and says why", async () => {
  const seen = typedService();
  seen.answers = "refused";
  ask();
  begun();
  const qc = known();
  expect(await landText(qc, KEY, {}, true)).toBe("kept");
  expect(labels(seen)).toEqual([NAME]);
  const why = `«${NAME}» не записана: ${REASON.charAt(0).toLowerCase()}${REASON.slice(1)}`;
  const session = { state: "refused", why };
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, asked: [{ key: MAST }], session });
});

test("nobody answers for the record begun from a field: both texts wait, and go again", async () => {
  const seen = typedService();
  seen.answers = "away";
  ask();
  begun();
  const qc = known();
  await unanswered(qc);
  expect([MAST, KEY].map((key) => loadDraft(key)?.session?.silent?.times)).toEqual([1, 1]);
  await vi.waitFor(() => expect(wayOf(MAST)).toBeNull());
  seen.answers = "ok";
  tryAgain(qc, "", true);
  await gone();
  expect(labels(seen)).toEqual([NAME, NAME, TYPED]);
  expect(seen.sent[2]?.payload.about).toEqual([...ABOUT, VALUE]);
});

test("a text that went out goes again as it was: a record written since does not come into it", async () => {
  const seen = typedService();
  seen.answers = "lost";
  ask();
  begun("typing");
  const qc = known();
  await unanswered(qc);
  layDown(MAST, made);
  seen.answers = "ok";
  tryAgain(qc, "", true);
  await gone();
  expect(seen.packets).toHaveLength(2);
  expect(seen.packets[1]).toEqual(seen.packets[0]);
});
