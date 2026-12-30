// Typed texts whose page or window is gone (Sessions.tsx): what goes by itself, what waits, and what the person is told.
import { act, cleanup, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Tab } from "../../app/tabs/store";
import { useTroubled } from "../../app/tabs/troubled";
import views from "../../mocks/fixtures/records-b.json";
import templates from "../../mocks/fixtures/templates.json";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { ID, N1, typedService, VALUE, watchWords } from "../../test/typedService";
import { laidDown, layDown } from "./asked";
import {
  draftKey,
  draftMark,
  holdKey,
  keysOf,
  LAID_JOINING,
  loadDraft,
  MADE,
  ownDraftKey,
  saveDraft,
  saveText,
} from "./drafts";
import { type Draft, emptyDraft, fromPayload, type Template } from "./proposal";
import { newQuickDraft, type QuickDraft, readQuickDrafts, storeQuickDraft } from "./quickDrafts";
import Sessions from "./Sessions";
import { asideOf, type Session, type SessionState, touch } from "./session";
import { landing, resetQueue } from "./submitQueue";
import { UndoToasts } from "./UndoToast";

const KEY = draftKey("edit", N1);
const TYPED = "Крепление мачты";
const note = (templates as Template[]).find((x) => x.code === "note");
const typed: Draft = { ...fromPayload(views[N1].payload, note, "atom"), revision: 1, label: TYPED };
const of = { by: "", crystal: null, base: null };

/** A text left by a window that is gone. */
const lay = (state: SessionState, more: Partial<Session> = {}) =>
  saveDraft(KEY, { ...typed, session: { ...touch(undefined, of, state), hand: "gone", at: 1, ...more } });

/** amemo is opened on the list of records. */
const start = () =>
  renderWithApp(
    <>
      <Sessions />
      <UndoToasts />
    </>,
    "/records",
  );
const button = async (words: string, name: string) => {
  const line = (await screen.findByText(words)).closest(".undo") as HTMLElement;
  return within(line).getByRole("button", { name });
};

beforeEach(() => window.localStorage.setItem("amemo.session.found", "1"));
afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
  window.localStorage.clear();
});

test.each<SessionState>(["typing", "ended"])(
  "the window was closed over a text (%s): it is a version at the next start, and a line leads to it",
  async (state) => {
    const seen = typedService();
    lay(state);
    const lost = watchWords(seen, TYPED);
    const { router } = await start();
    const open = await button(`Набранное сохранено: «${TYPED}»`, "Открыть");
    expect(seen.sent.map((x) => x.payload.label)).toEqual([{ ru: TYPED }]);
    await waitFor(() => expect(loadDraft(KEY)).toBeNull());
    expect(lost()).toBe(0);
    await userEvent.click(open);
    await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${N1}`));
  },
);

test("a window closed over the starting text of a kind alone leaves no record", async () => {
  const seen = typedService();
  const [bare, begun] = [draftKey("new", null), draftKey("new", N1)];
  const given = "## Решили\n";
  const session = { ...touch(undefined, of), hand: "gone", at: 1 };
  const draft: Draft = { ...emptyDraft("decision"), body: given, start: given, session };
  saveDraft(bare, draft);
  saveDraft(begun, { ...draft, body: "Трос М-2" });
  await start();
  await waitFor(() => expect([bare, begun].map(loadDraft)).toEqual([null, null]));
  expect(seen.sent.map((x) => x.payload.label)).toEqual([{ ru: "Трос М-2" }]);
});

const waits = (key: string) => ({ key, label: "Мачта 2", at: "values.about" });
const made = { ref: VALUE, label: "Мачта 2", by: "" };

test("a window closed over a text and a record begun from it: both are written, and tied", async () => {
  const seen = typedService();
  const mast = ownDraftKey("a1");
  const session = { ...touch(undefined, of), hand: "gone", at: 1 };
  saveDraft(mast, { ...emptyDraft(), label: "Мачта 2", wanted: { kinds: [] }, session });
  lay("typing");
  saveDraft(KEY, { ...(loadDraft(KEY) as Draft), asked: [waits(mast)] });
  await start();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent.map((x) => x.payload.label)).toEqual([{ ru: "Мачта 2" }, { ru: TYPED }]);
  expect(seen.sent[1]?.payload.about).toEqual([...views[N1].payload.about, VALUE]);
  expect(keysOf(MADE)).toEqual([]);
});

test("the address of a record goes once no text waits for it, or after 7 days", async () => {
  typedService();
  const [asked, old, free] = [ownDraftKey("a1"), ownDraftKey("b2"), ownDraftKey("c3")];
  layDown(asked, made);
  saveText(`${MADE}b2`, JSON.stringify({ ...made, at: 1 }));
  layDown(free, made);
  saveDraft(KEY, { ...typed, asked: [asked, old].map(waits), session: touch(undefined, of) });
  await start();
  await waitFor(() => expect(laidDown(free)).toBeNull());
  expect(laidDown(old)).toBeNull();
  expect(laidDown(asked)).toMatchObject(made);
});

test.each<[SessionState, string, number]>([
  ["typing", "nobody pressed anything: it waits for a press", 0],
  ["ended", "it was pressed, and only did not get there", 1],
])("in a crystal that others see a left text (%s): %s", async (state, _why, sent) => {
  connectTeam();
  const seen = typedService({ crystal: { id: TEAM, name: TEAM_NAME } });
  lay(state, { crystal: TEAM });
  await start();
  await waitFor(() => expect(loadDraft(KEY)?.session?.state ?? "gone").toBe(sent ? "gone" : "held"));
  expect(seen.sent).toHaveLength(sent);
  expect(landing(ID)).toBe(false);
});

test("a left text that is refused stays, and the red line leads to its record", async () => {
  const seen = typedService();
  seen.answers = "refused";
  lay("typing");
  const { router } = await start();
  const open = await button(`Не записалось: «${TYPED}». Укажите единицу измерения`, "Открыть");
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, session: { state: "refused" } });
  // the tab of the record says it too
  const troubled = renderHook(useTroubled).result.current;
  const tab = (ref: string) => ({ entries: [{ href: `/ui/atom/${ref}` }], index: 0 }) as unknown as Tab;
  expect([N1, "atm:7"].map((ref) => troubled(tab(ref)))).toEqual([true, false]);
  await userEvent.click(open);
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${N1}`));
});

test("a text nobody answered goes at the next start, and once the network is back", async () => {
  const seen = typedService();
  seen.answers = "away";
  lay("ended", { silent: { times: 1, at: 1 } });
  await start();
  await waitFor(() => expect(loadDraft(KEY)?.session?.silent?.times).toBe(2));
  await waitFor(() => expect(landing(ID)).toBe(false));
  seen.answers = "ok";
  act(() => void window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.packets[1]).toEqual(seen.packets[0]);
});

test("a single old draft is announced without a count", async () => {
  window.localStorage.removeItem("amemo.session.found");
  typedService();
  saveDraft(KEY, typed);
  await start();
  expect(await button("Есть черновик", "Показать")).toBeInTheDocument();
});

test("the texts of 0.1.0a19 are told of once; they are neither sent nor dropped", async () => {
  window.localStorage.removeItem("amemo.session.found");
  const seen = typedService();
  const keys = [KEY, draftKey("new", null), draftKey("new", "quote:1a2b")];
  for (const key of keys) saveDraft(key, typed);
  // the person types already while the service is asked
  const now = draftKey("new", "quote:now");
  const free = holdKey(now);
  saveDraft(now, typed);
  const { router } = await start();
  await userEvent.click(await button("Черновики: 3", "Показать"));
  free();
  await waitFor(() => expect(router.state.location.pathname).toBe("/drafts"));
  cleanup();
  // the next start, seen by a text put aside long ago
  const old = asideOf(KEY, "old");
  saveDraft(old, { ...typed, kept: { as: "removed", at: 1 } });
  await start();
  await waitFor(() => expect(loadDraft(old)).toBeNull());
  expect(screen.queryByText(/^Черновики: 3/)).toBeNull();
  expect(keys.map((key) => loadDraft(key)?.label)).toEqual([TYPED, TYPED, TYPED]);
  expect(seen.sent).toEqual([]);
});

test("a text the person put away goes after 7 days, but not one that nobody put away", async () => {
  typedService();
  const days = (n: number) => Date.now() - n * 24 * 3600_000;
  const lie = (id: string, as: NonNullable<Draft["kept"]>["as"], at: number) => {
    saveDraft(asideOf(KEY, id), { ...typed, kept: { as, at } });
    return asideOf(KEY, id);
  };
  const old = lie("a", "removed", days(8));
  const rest = [
    lie("b", "private", days(8)),
    lie("c", "other", days(8)),
    lie("d", "undone", days(8)),
    lie("e", "removed", days(6)),
  ];
  // a joining and a thought of the capture field lie there for the same week
  const joining = (id: string, away: number) => {
    const key = `${LAID_JOINING}${N1}:${id}`;
    const choices = { p1: { take: "mine", mine: "А", other: "Б" } };
    saveText(key, JSON.stringify({ at: 1, heads: { mine: "m", other: "o" }, choices, away }));
    return key;
  };
  const thought = (text: string, away: QuickDraft["away"]) =>
    storeQuickDraft({ ...newQuickDraft(null, "ru"), text, away });
  const [gone, stays] = [joining("a", days(8)), joining("b", days(6))];
  thought("Давно убрана", { at: days(8) });
  thought("Убрана вчера", { at: days(1) });
  // a deleted one waits only for the «Отменить» of its toast
  thought("Удалена", { at: Date.now() - 10 * 60_000, over: true });
  thought("Удалена сейчас", { at: Date.now(), over: true });
  await start();
  await waitFor(() => expect(loadDraft(old)).toBeNull());
  expect(rest.map((key) => loadDraft(key)?.label)).toEqual([TYPED, TYPED, TYPED, TYPED]);
  await waitFor(() => expect(readQuickDrafts()).toHaveLength(2));
  const left = readQuickDrafts().map((d) => d.text);
  expect(left.sort()).toEqual(["Убрана вчера", "Удалена сейчас"]);
  expect([gone, stays].map((key) => draftMark(key) !== null)).toEqual([false, true]);
});
