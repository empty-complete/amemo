// What was typed over a stored record: every way out of its editor saves it, and the page shows it from then on. At
// every moment it lies in this browser or in the record (watchWords).
import { EditorView } from "@codemirror/view";
import { useLocation } from "@tanstack/react-router";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { onTestFinished, vi } from "vitest";
import { auth } from "../../api/auth";
import { SignIn } from "../../app/shell/SignIn";
import { MAIN_CRYSTAL } from "../../mocks/db";
import views from "../../mocks/fixtures/records-b.json";
import session from "../../mocks/fixtures/session.json";
import templates from "../../mocks/fixtures/templates.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { picturesMock } from "../../mocks/pictures";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import {
  ID,
  N1,
  noDispute,
  REASON,
  revisionId,
  typedService,
  VALUE,
  watchWords,
} from "../../test/typedService";
import { ownerKey, visible } from "../chat/context";
import { forgetSaved } from "../versions/kept";
import { laidDown, layDown } from "../write/asked";
import {
  ASIDE,
  draftKey,
  dropDraft,
  editorUnsaved,
  JOINING,
  keyInUse,
  keysOf,
  loadDraft,
  ownDraftKey,
  saveDraft,
} from "../write/drafts";
import { openWith } from "../write/land";
import { type Draft, emptyDraft, fromPayload, type Template } from "../write/proposal";
import { asideOf, keyOf, type Session, touch } from "../write/session";
import { sourceOf } from "../write/source";
import { flushAll, landing, resetQueue, say } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import * as markdown from "./markdown";
import { RecordPage } from "./RecordPage";
import { Tools } from "./Tools";
import { forgetPlaces } from "./turn";

const KEY = draftKey("edit", N1);
const OLD = "Проверить крепление мачты после ветра";
const TYPED = "Крепление мачты";
// one place: the pencil, and «Готово» while one writes
const PENCIL = { name: /^(Править|Готово)$/ };

// an editor left with a text in it sends it: nothing of it goes into the next test
afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
  window.localStorage.clear();
});

/** The page of N1, its versions, or another page of the app; beside them a talk, the toasts and the sign-in. */
function Site() {
  const { pathname, searchStr } = useLocation();
  const versions = searchStr.includes("view=versions");
  return (
    <>
      {pathname.startsWith("/atom") ? (
        <RecordPage recordRef={N1} view={versions ? "versions" : undefined} />
      ) : (
        <p>Другая страница</p>
      )}
      <input aria-label="Разговор" />
      <UndoToasts />
      <SignIn />
    </>
  );
}
type User = ReturnType<typeof userEvent.setup>;
async function openPage(address = `/atom/${N1}`) {
  const user = userEvent.setup();
  const { router, client } = await renderWithApp(<Site />, address);
  const away = () => act(() => router.navigate({ to: "/records" }));
  const back = () => act(() => router.navigate({ to: "/atom/$ref", params: { ref: N1 } }));
  const search = { view: "versions" } as never;
  const versions = () => act(() => router.navigate({ to: "/atom/$ref", params: { ref: N1 }, search }));
  const previous = () => act(() => router.history.back());
  /** What the service says of the crystals and the record is read anew. */
  const again = () => act(() => client.invalidateQueries());
  return { user, away, back, versions, previous, again };
}
/** The first of them: the card under a note has «Править» too. */
const pencil = async () => (await screen.findAllByRole("button", PENCIL))[0] as HTMLElement;
/** The text for reading once it knows its source lines: before that it is drawn anew. */
const readingText = (words: string) =>
  waitFor(() => {
    const body = document.querySelector(".rec__text > .prose[data-body]");
    expect(body?.querySelector("[data-block]")).not.toBeNull();
    if (!body?.textContent?.includes(words)) throw new Error("Missing reading text");
    return body;
  });
const title = () => screen.findByRole("textbox", { name: "Название" });
const noEditor = () => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull();
const heading = () => screen.getByRole("heading", { level: 1 });
const line = async (words: string | RegExp) =>
  (await screen.findByText(words, { selector: ".sessline span" })).closest(".sessline") as HTMLElement;
const press = async (user: User, name: string, place = document.body) =>
  user.click(await within(place).findByRole("button", { name }));
/** The names of what can be pressed there. */
const buttons = (place: HTMLElement) => {
  const all = within(place).queryAllByRole("button");
  return all.map((b) => b.getAttribute("aria-label") ?? b.textContent);
};
/** A row of «⋯». */
const choose = async (user: User, name: string) => {
  await press(user, "Ещё");
  await user.click(await screen.findByRole("menuitem", { name }));
};

/** The page with the editor open and a new title typed in it. */
async function typing(text = TYPED) {
  const at = await openPage();
  await at.user.click(await pencil());
  await at.user.clear(await title());
  await at.user.type(await title(), text);
  return at;
}
type At = Awaited<ReturnType<typeof typing>>;

const WAYS: Record<string, (at: At) => Promise<unknown>> = {
  "the pencil": async ({ user }) => user.click(await pencil()),
  "Ctrl+E": ({ user }) => user.keyboard("{Control>}e{/Control}"),
  Esc: ({ user }) => user.keyboard("{Escape}"),
  "another page": ({ away }) => away(),
};
test.each(Object.keys(WAYS))("leaving the editor saves what is typed: %s", async (way) => {
  const seen = typedService();
  const at = await typing();
  const lost = watchWords(seen, TYPED);
  await WAYS[way]?.(at);
  noEditor();
  if (way !== "another page") {
    expect(heading()).toHaveTextContent(TYPED); // at once, not after the time to undo
    expect(await pencil()).toHaveFocus();
  }
  const toast = way === "another page" ? `Сохранено: «${TYPED}»` : "Сохранено";
  expect(await screen.findByText(toast)).toBeInTheDocument();
  expect(seen.sent).toEqual([]);
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toEqual([expect.objectContaining({ base_revision: 1 })]);
  expect(seen.sent[0]?.payload.label).toEqual({ ru: TYPED });
  expect(lost()).toBe(0);
});

test("the hint of «Готово» names the key that saves", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Tools writes shut={false} editing finishing opening={false} onToggle={() => {}} />);
  await user.tab();
  expect(await screen.findByRole("button", { name: "Готово" })).toHaveFocus();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Ctrl+Enter");
});

test("«Назад» saves what is typed, and the page has it when one comes again", async () => {
  const seen = typedService();
  const { user, back, previous } = await openPage("/records");
  await back();
  await user.click(await pencil());
  await user.clear(await title());
  await user.type(await title(), TYPED);
  const lost = watchWords(seen, TYPED);
  await previous();
  expect(await screen.findByText(`Сохранено: «${TYPED}»`)).toBeInTheDocument();
  await back();
  expect(await screen.findByRole("heading", { level: 1, name: TYPED })).toBeInTheDocument();
  expect(lost()).toBe(0);
});

test("the versions have what is typed at once, without the time to undo", async () => {
  const seen = typedService();
  const { versions } = await typing();
  const lost = watchWords(seen, TYPED);
  await versions();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(lost()).toBe(0);
});

test("no answer: the text stays on the page, and «Повторить» sends the very same", async () => {
  const seen = typedService();
  seen.answers = "lost";
  const { user } = await typing();
  const lost = watchWords(seen, TYPED);
  await user.click(await pencil());
  await screen.findByText("Сохранено");
  flushAll();
  const left = await line("Не записалось");
  expect(heading()).toHaveTextContent(TYPED);
  seen.answers = "ok";
  await press(user, "Повторить", left);
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.packets).toHaveLength(2);
  expect(seen.packets[1]).toEqual(seen.packets[0]);
  expect(seen.revisions).toHaveLength(2); // written once
  expect(lost()).toBe(0);
});

test("the sign-in is lost: the line leads to it, and it covers no text that waits", async () => {
  onTestFinished(() => auth.clear());
  const seen = typedService();
  seen.answers = "signin";
  const { user } = await typing();
  await user.click(await pencil());
  await screen.findByText("Сохранено");
  flushAll();
  const left = await line("Ждёт входа");
  // the first heading is of the page, the second of the sign-in
  expect(screen.getAllByRole("heading", { level: 1 })[0]).toHaveTextContent(TYPED);
  expect(editorUnsaved()).toBe(true);
  // the sign-in stands in the corner and has not taken the focus by itself
  expect(document.querySelector(".signin--aside")).not.toBeNull();
  expect(document.querySelector(".signin input")).not.toHaveFocus();
  await press(user, "Войти", left);
  expect(document.querySelector(".signin input")).toHaveFocus();
});

test("a full browser: the open editor says so, and «Готово» saves the text", async () => {
  const seen = typedService();
  const { user } = await openPage();
  await user.click(await pencil());
  await title();
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  onTestFinished(() => full.mockRestore());
  await user.type(await title(), "!");
  const left = await line("На устройстве нет места");
  expect(buttons(left)).toEqual([]); // «Готово» is the one button
  expect(loadDraft(KEY)?.label).toBe(`${OLD}!`); // in this window alone
  await user.click(await pencil());
  noEditor();
  expect(heading()).toHaveTextContent(`${OLD}!`);
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toHaveLength(1);
});

test("an editor only looked at, or one with everything typed back, sends nothing", async () => {
  typedService();
  const { user } = await openPage();
  await user.click(await pencil());
  await title();
  expect(keyInUse(KEY)).toBe(true); // «Черновики» does not count what is typed right now
  await user.click(await pencil());
  noEditor();
  expect(keyInUse(KEY)).toBe(false);
  expect(landing(ID)).toBe(false);
  await user.click(await pencil());
  await user.type(await title(), "!");
  expect(loadDraft(KEY)?.label).toBe(`${OLD}!`);
  await user.type(await title(), "{Backspace}");
  await user.click(await pencil());
  noEditor();
  expect(landing(ID)).toBe(false);
  expect(loadDraft(KEY)).toBeNull();
});

test("Esc of a list of names, or in the talk, leaves the editor open", async () => {
  typedService();
  const { user } = await typing();
  const list = document.createElement("div");
  list.className = "cm-tooltip-autocomplete";
  document.body.append(list);
  await user.keyboard("{Escape}");
  list.remove();
  expect(await title()).toHaveValue(TYPED);
  await user.click(screen.getByRole("textbox", { name: "Разговор" }));
  await user.keyboard("{Escape}");
  expect(await title()).toHaveValue(TYPED);
});

test("one Esc ends one thing: the writing, then the place beside it", async () => {
  typedService();
  const { user } = await openPage();
  await choose(user, "Сведения");
  const beside = await screen.findByRole("complementary", { name: "Сведения" });
  await user.click(await pencil());
  await user.click(await title());
  await user.keyboard("{Escape}");
  noEditor();
  expect(beside).toBeInTheDocument();
  // typed in the talk it is not meant for the page; in the place itself it closes only the place
  await user.click(await pencil());
  await title();
  await user.click(screen.getByRole("textbox", { name: "Разговор" }));
  await user.keyboard("{Escape}");
  expect(beside).toBeInTheDocument();
  act(() => within(beside).getByRole("heading", { name: "Сведения" }).focus());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(beside).not.toBeInTheDocument());
  expect(await title()).toBeInTheDocument();
});

test("between the answer and the record read again the page never goes back to the old text", async () => {
  const seen = typedService();
  let read: () => void = () => {};
  seen.slow = new Promise<void>((done) => {
    read = done;
  });
  const { user } = await typing();
  const shown = new Set<string>();
  const watch = new MutationObserver(() => {
    const text = document.querySelector("#rec-title")?.textContent;
    if (text) shown.add(text);
  });
  watch.observe(document.body, { childList: true, characterData: true, subtree: true });
  await user.click(await pencil());
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(seen.read).toBeGreaterThan(0));
  await act(async () => read());
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(await screen.findByText("2 версии")).toBeInTheDocument();
  watch.disconnect();
  expect([...shown]).toEqual([TYPED]);
});

test("«Отменить» brings the old text back, and «Вернуть» the typed one", async () => {
  const seen = typedService();
  const { user } = await typing();
  const lost = watchWords(seen, TYPED);
  await user.click(await pencil());
  await press(user, "Отменить");
  expect(heading()).toHaveTextContent(OLD);
  expect(loadDraft(KEY)).toBeNull();
  await press(user, "Вернуть");
  await waitFor(() => expect(heading()).toHaveTextContent(TYPED));
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(lost()).toBe(0);
});

test("a refused text: elsewhere a line names it, and the page of its record has it with the reason", async () => {
  const seen = typedService();
  seen.answers = "refused";
  const { user, away, back } = await typing();
  const lost = watchWords(seen, TYPED);
  await away();
  await screen.findByText(/^Сохранено/);
  flushAll();
  expect(await screen.findByText(`Не записалось: «${TYPED}». ${REASON}`)).toBeInTheDocument();
  await back();
  const why = await line("Не записалось");
  expect(buttons(why)).toEqual([`${REASON}.`, "Исправить"]);
  expect(heading()).toHaveTextContent(TYPED);
  await press(user, "Исправить", why);
  expect(await title()).toHaveValue(TYPED);
  // left as it was: not sent once more, and not away
  await user.click(await title());
  await user.keyboard("{Escape}");
  await line(/^Не записалось/);
  expect(landing(ID)).toBe(false);
  // a press sends it again
  seen.answers = "ok";
  await user.click(await pencil());
  await title();
  await user.click(await pencil());
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toHaveLength(2);
  expect(lost()).toBe(0);
});

const HIDDEN = "Правки видны только вам";
/** N1 lies in a crystal others see. */
function sharedNote() {
  connectTeam();
  server.use(
    http.get("/api/v1/live/drafts/:ref", () => problem(404, "нет")),
    http.post("/api/v1/live", () => new HttpResponse(null, { status: 204 })),
  );
  return typedService({ crystal: { id: TEAM, name: TEAM_NAME } });
}

test("where others see the crystal Esc keeps the text here, and a press sends it", async () => {
  const seen = sharedNote();
  const { user } = await typing();
  await user.keyboard("{Escape}");
  noEditor();
  const held = await line(HIDDEN);
  expect(heading()).toHaveTextContent(TYPED);
  expect(landing(ID)).toBe(false);
  // one press, and no editor in between
  await press(user, "Отправить", held);
  noEditor();
  const toast = `Сохранено, увидят в «${TEAM_NAME}»`;
  expect(await screen.findByText(toast)).toBeInTheDocument();
  expect(seen.sent).toEqual([]); // with the same time to undo
  // taken back is only the sending
  await press(user, "Отменить");
  const again = await line(HIDDEN);
  expect(heading()).toHaveTextContent(TYPED);
  await press(user, "Отправить", again);
  await screen.findByText(toast);
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
});

test("a window closed over a text that waits: the next one has it, and the caret where it was", async () => {
  sharedNote();
  const { user } = await typing();
  const body = async () =>
    EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  const view = await body();
  act(() => view?.dispatch({ selection: { anchor: 7 } }));
  fireEvent(window, new Event("pagehide"));
  cleanup();
  forgetPlaces();
  await openPage();
  await line(HIDDEN);
  await user.click(await pencil());
  expect(await title()).toHaveValue(TYPED);
  expect((await body())?.state.selection.main.head).toBe(7);
});

test("a text kept back by another page is named in a toast, which leads to it", async () => {
  const seen = sharedNote();
  const opened = vi.fn();
  onTestFinished(openWith(opened));
  const { user, away } = await typing();
  await away();
  await screen.findByText(`${HIDDEN}: «${TYPED}»`);
  await press(user, "Открыть");
  expect(opened).toHaveBeenCalledWith(N1);
  expect(seen.sent).toEqual([]);
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, session: { state: "held" } });
});

test("one leaves a text where one may write no more: the toast says why it is not recorded", async () => {
  const seen = sharedNote();
  const opened = vi.fn();
  onTestFinished(openWith(opened));
  const { user, away, again } = await typing();
  connectTeam({ state: "revoked" });
  await again();
  await line("Здесь больше нельзя писать");
  await away();
  await screen.findByText(`Не записалось: «${TYPED}». Доступ к «${TEAM_NAME}» закрыт`);
  await press(user, "Открыть");
  expect(opened).toHaveBeenCalledWith(N1);
  expect(seen.sent).toEqual([]);
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, session: { state: "held" } });
});

test("nested callouts in a single block keep their separate folds in the editor", async () => {
  const text = "> [!note]+ Утро\n>\n> > [!tip]- Тропа\n> > К реке";
  typedService({}, [{ ...views[N1].payload, body: { ru: text } }]);
  await openPage();
  const edit = await pencil();
  const body = await readingText("Утро");
  Object.defineProperty(body, "clientWidth", { value: 390 });
  const [outer, inner] = body.querySelectorAll("details");
  if (!outer || !inner) throw new Error("Missing callouts");
  inner.open = true;
  outer.open = false;
  fireEvent.click(edit);
  const editor = await screen.findByRole("textbox", { name: "Текст записи" });
  const folds = () => [...editor.querySelectorAll("details")].map((el) => el.open);
  await waitFor(() => expect(folds()).toEqual([false, true]));
});

test("Done keeps both callout signs when the first callout holds the caret", async () => {
  const text = "> [!note]+ Утро\n> Тропа\n\n> [!note]- День\n> Река";
  typedService({}, [{ ...views[N1].payload, body: { ru: text } }]);
  const { user } = await openPage();
  await user.click(await pencil());
  const body = await screen.findByRole("textbox", { name: "Текст записи" });
  Object.defineProperty(body, "clientWidth", { value: 390 });
  const view = EditorView.findFromDOM(body);
  if (!view) throw new Error("Missing editor");
  const selection = { anchor: text.indexOf("Утро") };
  act(() => view.dispatch({ selection, userEvent: "select.pointer" }));
  expect(body.querySelectorAll("details")).toHaveLength(1);
  expect(body.querySelector("details")).toHaveTextContent("День");
  await user.click(await pencil());
  const folds = () => [...document.querySelectorAll<HTMLDetailsElement>(".rec__text > .prose details")];
  await waitFor(() => expect(folds().map((el) => el.open)).toEqual([true, false]));
});

const source = () => screen.findByRole("textbox", { name: "Исходник записи" });
/** «Исходник» comes and goes by its key alone. */
const toggleSource = () => fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });

test("Done releases the note and shows the typed words if Markdown fails", async () => {
  const text = "Тропа **к реке**";
  typedService({}, [{ ...views[N1].payload, body: { ru: text } }]);
  const { user } = await openPage();
  await user.click(await pencil());
  const body = await screen.findByRole("textbox", { name: "Текст записи" });
  Object.defineProperty(body, "clientWidth", { value: 390 });
  let reject!: (error: Error) => void;
  const pending = new Promise<DocumentFragment>((_, fail) => {
    reject = fail;
  });
  const render = vi.spyOn(markdown, "renderMarkdown").mockReturnValue(pending);
  onTestFinished(() => render.mockRestore());
  await user.click(await pencil());
  expect(document.querySelector(".rec__page--still")).not.toBeNull();
  expect(document.querySelector(".rec__page[data-turn]")).not.toBeNull();
  await act(async () => reject(new Error("offline")));
  expect(document.querySelector(".rec__page--still")).toBeNull();
  expect(document.querySelector(".rec__page[data-turn]")).toBeNull();
  expect(document.querySelector(".rec__text > .prose[data-body]")).toHaveTextContent(text);
});

test("Ctrl+\\ opens source even while the note waits for the editor", async () => {
  typedService();
  await openPage();
  await pencil();
  const body = await readingText("верхний и средний");
  Object.defineProperty(body, "clientWidth", { value: 390 });
  const frames = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  try {
    fireEvent.keyDown(window, { ctrlKey: true, code: "KeyE" });
    await waitFor(() => expect(document.querySelector(".rec__page[data-turn] .bodyedit")).not.toBeNull());
    await act(async () => {});
    expect(document.querySelector(".rec__page--still")).not.toBeNull();
    toggleSource();
    expect(document.querySelector(".rec__page--still")).toBeNull();
    expect(document.querySelector(".rec__page[data-turn]")).toBeNull();
  } finally {
    frames.mockRestore();
  }
  expect(await source()).toHaveTextContent(OLD);
});

/** One part of the source of the open editor is replaced: by the person, as by typing. */
async function retype(was: string, now: string) {
  const view = EditorView.findFromDOM(await source());
  if (!view) throw new Error("Missing CodeMirror editor");
  const from = view.state.doc.toString().indexOf(was);
  const changes = { from, to: from + was.length, insert: now };
  act(() => view.dispatch({ changes, userEvent: "input.type" }));
}
async function inSource(was: string, now: string) {
  await title();
  toggleSource();
  await retype(was, now);
}

test("what is typed in «Исходник» is saved by the pencil too; one that cannot be read stays as typed", async () => {
  const seen = typedService();
  const { user } = await openPage();
  await user.click(await pencil());
  await inSource(`# ${OLD}`, `# ${TYPED}`);
  await user.click(await pencil());
  expect(heading()).toHaveTextContent(TYPED);
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent[0]?.payload.label).toEqual({ ru: TYPED });

  await user.click(await pencil());
  await inSource("kind: note", "kind: [");
  await user.click(await pencil());
  const why = await line("Не записалось");
  expect(buttons(why)).toEqual(["Исходник не читается.", "Исправить"]);
  expect(landing(ID)).toBe(false);
  await press(user, "Исправить", why);
  expect(await source()).toHaveTextContent("kind: [");
});

const note = (templates as Template[]).find((x) => x.code === "note");
/** Typed over the first revision and left; of 0.1.0a19 unless changed says more. */
const leave = (changed: Partial<Draft> = {}) =>
  saveDraft(KEY, {
    ...fromPayload(views[N1].payload, note, "atom"),
    revision: 1,
    label: TYPED,
    ...changed,
  });
const HELD = { session: touch(undefined, { by: "", crystal: null, base: null }, "held") };

test("two windows over a record: a text put aside by the other goes once it is typed on here", async () => {
  typedService();
  const { user } = await typing();
  const mine = loadDraft(KEY) as Draft;
  const aside = () => keysOf(ASIDE).map((key) => loadDraft(key)?.label);
  /** The other window typed a letter; over is what lies over the record after it. */
  const theirs = (over: () => void) =>
    act(async () => {
      saveDraft(asideOf(KEY, mine.session?.id ?? ""), { ...mine, kept: { as: "other", at: 1 } });
      over();
    });
  const session: Session = { ...HELD.session, state: "typing", hand: "another" };
  await theirs(() => saveDraft(KEY, { ...mine, label: "Растяжки", session }));
  await user.type(await title(), "!");
  expect(loadDraft(KEY)?.label).toBe(`${TYPED}!`);
  expect(aside()).toEqual(["Растяжки"]); // put aside, not away
  // its text went into the record
  await theirs(() => dropDraft(KEY));
  await user.type(await title(), "!");
  expect(loadDraft(KEY)?.label).toBe(`${TYPED}!!`);
  expect(aside()).toEqual(["Растяжки"]);
});

test("without a connection there is one line: what became of the text, else how old the record is", async () => {
  sharedNote();
  connectTeam({ state: "offline" });
  leave({ session: { ...HELD.session, state: "ended", silent: { times: 1, at: Date.now(), away: true } } });
  await openPage();
  const left = await line("Нет сети");
  expect(left.closest(".rec__meta")).not.toHaveTextContent(/данные от/);
  act(() => dropDraft(KEY));
  expect(await screen.findByText(/^Нет сети, данные от/)).toBeInTheDocument();
  expect(document.querySelector(".sessline")).toBeNull();
});

/** N1 in a crystal where the person may write no more. made: the own records asked for; ill: none is made. */
function noAccess() {
  connectTeam({ state: "revoked" });
  typedService({ crystal: { id: TEAM, name: TEAM_NAME } });
  const seen = { made: [] as unknown[], ill: false };
  server.use(
    http.get("/api/v1/live/drafts/:ref", () => problem(404, "нет")),
    http.post("/api/v1/live", () => new HttpResponse(null, { status: 204 })),
    http.post("/api/v1/records/:ref/versions/own", async ({ request }) => {
      if (seen.ill) return problem(500, "the service is ill");
      seen.made.push(await request.json());
      return HttpResponse.json({
        ref: "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b",
        created: true,
        revision: 1,
        revision_id: revisionId(2),
        changeset_id: null,
        answer: null,
        status: "needs_review",
      });
    }),
  );
  return seen;
}
const OWN = "Сохранить у себя";
const takeOwn = async (user: User) => {
  await line("Ваш текст не записан");
  await press(user, OWN);
};

test("where one may write no more, «Сохранить у себя» makes an own record of the text", async () => {
  const seen = noAccess();
  seen.ill = true;
  leave(HELD);
  const { user } = await openPage();
  await takeOwn(user);
  // not made: the reason is said, and the text is where it was
  await waitFor(() => expect(document.querySelector(".undo-failed")).not.toBeNull());
  expect(loadDraft(KEY)?.label).toBe(TYPED);
  seen.ill = false;
  await takeOwn(user);
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  const payload = expect.objectContaining({ label: { ru: TYPED } });
  expect(seen.made).toEqual([{ payload, base: revisionId(1) }]);
  expect(keysOf(ASIDE)).toEqual([]);
  expect(await screen.findByText("Сохранено в «Основной»")).toBeInTheDocument();
});

/** The record of a crystal that works goes from this computer when the answer is called; its older revisions were never
 * there. */
function goesAway(status = 404) {
  connectTeam();
  let there = true;
  const now = {
    ...views[N1],
    crystal: { id: TEAM, name: TEAM_NAME },
    revision: 2,
    revision_id: revisionId(2),
  };
  server.use(
    http.get("/api/v1/records/:ref", ({ request }) =>
      there && !new URL(request.url).searchParams.has("revision")
        ? HttpResponse.json(now)
        : problem(status, "нет"),
    ),
  );
  return () => {
    there = false;
  };
}
const GONE = `Этой записи в «${TEAM_NAME}» больше нет. Ваш текст не пропал.`;
const BODY = "Хомуты, «ё» и отвес.\n\nВторой абзац";

test("the record is gone, and the text lies over a revision that is not here: all of it is saved", async () => {
  const seen = noAccess();
  const goes = goesAway();
  leave({ ...HELD, body: BODY });
  const { user, again } = await openPage();
  await waitFor(() => expect(heading()).toHaveTextContent(TYPED));
  goes();
  await again();
  expect(buttons(await line("Ваш текст не записан"))).toEqual([GONE]);
  await press(user, OWN);
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  const payload = expect.objectContaining({ label: { ru: TYPED }, body: { ru: BODY } });
  expect(seen.made).toEqual([{ payload }]);
});

test.each([
  [404, GONE],
  [403, `Доступ к «${TEAM_NAME}» закрыт. Ваш текст не пропал.`],
])("a page opened anew over a record that is gone (%s): the text, and its way out", async (status, why) => {
  const seen = noAccess();
  goesAway(status)();
  const away: unknown[] = [];
  server.use(
    http.post("/api/v1/records/away", async ({ request }) => {
      away.push(await request.json());
      return HttpResponse.json({ done: [], skipped: [] });
    }),
  );
  leave({ body: BODY, session: { ...HELD.session, crystal: TEAM, base: { id: revisionId(1), n: 1 } } });
  const typed = window.localStorage.getItem(KEY);
  const { user } = await openPage();
  const LEFT = "Ваш текст не записан";
  expect(buttons(await line(LEFT))).toEqual([why]);
  expect(heading()).toHaveTextContent(TYPED);
  const text = () => document.querySelector(".rec__text");
  await waitFor(() => expect(text()).toHaveTextContent("Второй абзац"));
  expect(text()).toHaveTextContent("Хомуты, «ё» и отвес.");
  expect(screen.queryByRole("button", PENCIL)).toBeNull();
  // put away, and brought back
  await choose(user, "Убрать мой текст");
  await waitFor(() => expect(text()).toBeNull());
  await press(user, "Вернуть");
  await line(LEFT);
  expect(window.localStorage.getItem(KEY)).toBe(typed);
  await press(user, OWN);
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  const payload = expect.objectContaining({ kind: "note", label: { ru: TYPED }, body: { ru: BODY } });
  expect(seen.made).toEqual([{ payload, base: revisionId(1) }]);
  await press(user, "Отменить");
  await line(LEFT);
  expect(away).toHaveLength(1);
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, body: BODY });
});

/** The window was closed over «Исходник», where one part was replaced; the fields are those of before. */
function leaveSource(was: string, now: string, more: Partial<Session> = {}) {
  const text = sourceOf(fromPayload(views[N1].payload, note, "atom"), "ru").replace(was, now);
  leave({ label: OLD, session: { ...HELD.session, state: "typing", source: text, ...more } });
}
const BROKEN = "kind: [";
const THEIRS = { ...views[N1].payload, label: { ru: "Мачта и растяжки" } };
const JOIN = "Объединить…";
/** «Сохранить» of the joining, once the two texts are laid out. */
async function saveJoined(user: User) {
  const button = () => screen.findByRole("button", { name: "Сохранить" });
  await waitFor(async () => expect(await button()).not.toHaveAttribute("aria-disabled"));
  await user.click(await button());
  await screen.findByText("Версии объединены");
}

const LAST: Record<string, (at: At) => Promise<unknown>> = {
  "Ctrl+E": ({ user }) => user.keyboard("{Control>}e{/Control}"),
  "Ctrl+Enter": async () => fireEvent.keyDown(window, { key: "Enter", ctrlKey: true }),
  Esc: ({ user }) => user.keyboard("{Escape}"),
  "another page": async ({ away, back }) => {
    await away();
    await back();
  },
  "the window closed": async () => {
    fireEvent(window, new Event("pagehide"));
    cleanup();
    forgetPlaces();
    await openPage();
  },
};
test.each(Object.keys(LAST))("the right to write goes in writing: no letter is lost by %s", async (way) => {
  const seen = sharedNote();
  const at = await typing();
  connectTeam({ state: "revoked" });
  await at.again();
  const now = await line("Здесь больше нельзя писать");
  const why = `Доступ к «${TEAM_NAME}» закрыт. Ваш текст не пропал.`;
  expect(buttons(now)).toEqual([why]);
  // the letters can still be typed, and nothing that needs the right to write is offered
  await at.user.type(await title(), " «ё»");
  expect(await title()).toHaveValue(`${TYPED} «ё»`);
  expect(screen.queryByRole("button", { name: "Готово" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Все поля" })).toBeNull();
  await press(at.user, "Ещё");
  const rows = (await screen.findAllByRole("menuitem")).map((x) => x.textContent);
  expect(rows).toEqual(["Скопировать текст", "Скачать текст", "Убрать мой текст"]);
  await at.user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await at.user.click(await title());
  await LAST[way]?.(at);
  const left = await line("Ваш текст не записан");
  expect(buttons(left)).toEqual([why]);
  noEditor();
  expect(heading()).toHaveTextContent(`${TYPED} «ё»`);
  expect(screen.getByRole("button", { name: OWN })).toBeInTheDocument();
  expect(loadDraft(KEY)).toMatchObject({ label: `${TYPED} «ё»`, revision: 1, session: { state: "held" } });
  expect(landing(ID)).toBe(false);
  expect(seen.sent).toEqual([]);
});

test("without a network «Готово» promises nothing: one line, and the text goes at once", async () => {
  const seen = sharedNote();
  const { user, again } = await typing();
  connectTeam({ state: "offline" });
  seen.answers = "away";
  await again();
  const one = await line("Нет сети");
  const why = "Текст сохранён на этом устройстве. Когда появится сеть, он отправится сам.";
  expect(buttons(one)).toEqual([why]);
  await user.click(await pencil());
  await waitFor(() => expect(seen.sent).toHaveLength(1)); // with nothing to undo
  noEditor();
  expect(buttons(await line("Нет сети"))).toEqual([why]);
  expect(screen.queryByText(/^Сохранено/)).toBeNull();
  expect(heading()).toHaveTextContent(TYPED);
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, session: { state: "ended" } });
});

test("«Сохранить у себя» leaves an «Исходник» that cannot be read in «Черновики»", async () => {
  const seen = noAccess();
  leaveSource("kind: note", BROKEN);
  const { user } = await openPage();
  await takeOwn(user);
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.made).toHaveLength(1);
  expect(keysOf(ASIDE).map((key) => loadDraft(key)?.session?.source)).toEqual([
    expect.stringContaining(BROKEN),
  ]);
});

test("a draft of 0.1.0a19 is on the page with a line; «⋯» puts it away, and «Вернуть» brings it back", async () => {
  const seen = typedService();
  leave();
  const { user } = await openPage();
  await line("Не записалось");
  expect(heading()).toHaveTextContent(TYPED);
  await choose(user, "Убрать мой текст");
  expect(heading()).toHaveTextContent(OLD);
  expect(screen.getByText("Убрано")).toBeInTheDocument();
  await press(user, "Вернуть");
  const again = await line("Не записалось");
  expect(buttons(again)).toEqual(["amemo не отвечает. Ваш текст не пропал.", "Повторить"]);
  expect(heading()).toHaveTextContent(TYPED);
  // it goes out only with a press
  expect(landing(ID)).toBe(false);
  expect(seen.sent).toEqual([]);
  await press(user, "Повторить", again);
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toHaveLength(1);
});

test("a picture typed over the record is named to the service, one that was in it is not", async () => {
  const [was, now] = ["https://example.org/was.png", "https://example.org/now.png"];
  const text = `![Было](${was})`;
  typedService({}, [{ ...views[N1].payload, body: { ru: text } }]);
  leave({ body: `${text}\n\n![Стало](${now})` });
  await openPage();
  await line("Не записалось");
  await waitFor(() =>
    expect(picturesMock.asked.at(-1)).toEqual({ ref: N1, urls: [was, now], typed: [now], load: false }),
  );
});

test("over a newer record such a draft hides nothing: a line joins it, and «⋯» puts it away", async () => {
  typedService({}, [views[N1].payload, THEIRS]);
  leave();
  const { user } = await openPage();
  const left = await line("Ваши правки не записаны");
  expect(heading()).toHaveTextContent("Мачта и растяжки");
  expect(within(left).getByRole("button", { name: JOIN })).toBeInTheDocument();
  // the record stays as it is, and the text goes to «Черновики», not away
  await choose(user, "Убрать мой текст");
  expect(heading()).toHaveTextContent("Мачта и растяжки");
  expect(loadDraft(KEY)).toBeNull();
  expect(keysOf(ASIDE).map((key) => loadDraft(key))).toEqual([
    expect.objectContaining({ label: TYPED, kept: expect.objectContaining({ as: "removed" }) }),
  ]);
});

test("the person has put another text in the place of the typed one: the line names nobody", async () => {
  // written without a key: the service knows no name
  typedService({ credit: { writer: "person:anna", person: null } }, [views[N1].payload, THEIRS]);
  leave(HELD);
  await openPage();
  const left = await line("Ваши правки не записаны");
  expect(buttons(left)).toEqual(["Запись изменилась, пока вы писали. Ваш текст не пропал.", JOIN]);
  expect(heading()).toHaveTextContent(TYPED);
});

test("a text left in «Исходник» is joined with the text of another, who is named", async () => {
  const person = { uid: ID, name: "Анна Белова" };
  const credit = { writer: "person:ann", person };
  const seen = typedService({ credit }, [views[N1].payload, THEIRS]);
  noDispute();
  leaveSource(`# ${OLD}`, `# ${TYPED}`);
  const { user } = await openPage();
  await press(user, JOIN, await line("Есть правка: Анна Белова"));
  await saveJoined(user);
  // «Отменить» takes back the joining, not the text
  await press(user, "Отменить");
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, revision: 1 });
  await press(user, JOIN, await line("Есть правка: Анна Белова"));
  await saveJoined(user);
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toMatchObject([{ base_revision: 2, payload: { label: { ru: TYPED } } }]);
});

const [MAST, NAME] = [ownDraftKey("a1"), "Мачта 2"];
/** «О чём» of the text waits for a record begun there, whose own text is typed. */
function asking(changed: Partial<Draft> = {}) {
  saveDraft(MAST, { ...emptyDraft(), label: NAME, wanted: { kinds: [] } });
  const asked = [{ key: MAST, label: NAME, at: "values.about" }];
  leave({ ...HELD, asked, ...changed });
  return asked;
}

test("a field that waits holds its text over a newer record, until that went out without it", async () => {
  typedService({}, [views[N1].payload, THEIRS]);
  const label = THEIRS.label.ru;
  const asked = asking({ label });
  await openPage();
  await line("Есть правка");
  expect(loadDraft(KEY)?.asked).toEqual(asked);
  // the window was closed before the answer to it, and the record says all of it
  const session: Session = { ...HELD.session, state: "ended" };
  const sent = { key: keyOf(session), body: { proposals: [], links: [] } };
  act(() => void asking({ label, session: { ...session, sent } }));
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
});

test("the last waiting field is gone: the newer record needs no joining", async () => {
  typedService({}, [views[N1].payload, THEIRS]);
  asking({ label: OLD });
  await openPage();
  await line("Есть правка");
  act(() => dropDraft(MAST));
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(heading()).toHaveTextContent(THEIRS.label.ru);
  expect(screen.queryByRole("button", { name: JOIN })).toBeNull();
});

test("a text is joined with the field that waits: with the link, or a line says there is none", async () => {
  const seen = typedService({}, [views[N1].payload, THEIRS]);
  noDispute();
  asking();
  const { user } = await openPage();
  const join = async () => {
    await press(user, JOIN, await line("Есть правка"));
    await saveJoined(user);
  };
  await join();
  expect(await screen.findByText(`«${NAME}» ещё не записана: связи нет`)).toBeInTheDocument();
  await press(user, "Отменить");
  expect(loadDraft(KEY)?.asked).toHaveLength(1);
  // the record is written by now. Taking the joining back leaves the link in the text of before
  act(() => layDown(MAST, { ref: VALUE, label: NAME, by: "" }));
  const about = [...views[N1].payload.about, VALUE];
  await join();
  await press(user, "Отменить");
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, revision: 1, values: { about } });
  await join();
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toMatchObject([{ base_revision: 2, payload: { label: { ru: TYPED }, about } }]);
});

test("a joining names a missing field and undo gives it back with its waiting record", async () => {
  typedService({}, [views[N1].payload, { ...THEIRS, kind: "artifact" }]);
  noDispute(undefined, "artifact");
  const asked = asking();
  layDown(MAST, { ref: VALUE, label: NAME, by: "" });
  const { user } = await openPage();
  await press(user, JOIN, await line("Есть правка"));
  await saveJoined(user);
  expect(await screen.findByText(`Нет поля для связи с «${NAME}»`)).toBeInTheDocument();
  await press(user, "Отменить");
  expect(loadDraft(KEY)?.asked).toEqual(asked);
  expect(laidDown(MAST)?.ref).toBe(VALUE);
});

test("undoing a personal copy restores a waiting field absent from the kind in the source", async () => {
  const seen = noAccess();
  server.use(http.post("/api/v1/records/away", () => HttpResponse.json({ done: [], skipped: [] })));
  const draft = fromPayload(views[N1].payload, note, "atom");
  const source = sourceOf(draft, "ru").replace("kind: note", "kind: artifact");
  const asked = asking({ session: { ...HELD.session, source } });
  const { user } = await openPage();
  await takeOwn(user);
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.made).toMatchObject([{ payload: { kind: "artifact" } }]);
  expect(keysOf(ASIDE)).toEqual([]);
  await press(user, "Отменить");
  await waitFor(() => expect(loadDraft(KEY)).toMatchObject({ kind: "note", asked, session: { source } }));
  expect(loadDraft(MAST)?.label).toBe(NAME);
});

test("an own record takes the field that waits: with the link, or a line says there is none", async () => {
  const seen = noAccess();
  server.use(http.post("/api/v1/records/away", () => HttpResponse.json({ done: [], skipped: [] })));
  asking();
  const { user } = await openPage();
  await takeOwn(user);
  expect(await screen.findByText(`«${NAME}» ещё не записана: связи нет`)).toBeInTheDocument();
  expect(loadDraft(KEY)).toBeNull();
  expect(loadDraft(MAST)?.label).toBe(NAME);
  expect(keysOf(ASIDE).map((key) => loadDraft(key)?.asked)).toEqual([
    [{ key: MAST, label: NAME, at: "values.about" }],
  ]);
  await press(user, "Отменить");
  await waitFor(() => expect(loadDraft(KEY)?.asked).toHaveLength(1));
  expect(keysOf(ASIDE)).toEqual([]);
  // the record is written by now. Taking the own one back leaves the link in the text
  act(() => layDown(MAST, { ref: VALUE, label: NAME, by: "" }));
  const had = views[N1].payload.about;
  const about = [...had, VALUE];
  await takeOwn(user);
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(laidDown(MAST)).toBeNull();
  expect(seen.made).toMatchObject([{ payload: { about: had } }, { payload: { about } }]);
  await press(user, "Отменить");
  await waitFor(() => expect(loadDraft(KEY)).toMatchObject({ label: TYPED, values: { about } }));
  expect(loadDraft(KEY)?.asked).toBeUndefined();
});

test("a joining that is taken back is a draft again: what was typed in it outlives the window", async () => {
  typedService({}, [views[N1].payload, THEIRS]);
  const texts = { base: "Было.", mine: "Хомуты целы.", other: "Хомуты сняты." };
  const at = { field: "body", slot: "ru", name: null, lang: "ru", part: 1 };
  noDispute({ id: "body.ru.1~a1", ...at, ...texts, own_text: true, both_allowed: true });
  leave(HELD);
  const { user } = await openPage();
  await press(user, JOIN, await line("Есть правка"));
  await user.click(await screen.findByRole("radio", { name: /^Свой текст/ }));
  const own = () => screen.findByRole("textbox", { name: /Свой текст$/ });
  await user.type(await own(), " Проверил «ё».");
  await saveJoined(user);
  await press(user, "Отменить");
  forgetSaved(); // another window has opened
  const begun = JSON.parse(window.localStorage.getItem(`${JOINING}${N1}`) ?? "{}");
  const words = "Хомуты целы. Проверил «ё».";
  // the row of «Черновики» is that of the text, and leads into the joining: both name the same revision
  const picked = { "body.ru.1~a1": { take: "text", text: words } };
  expect(begun).toMatchObject({ way: "draft", heads: { mine: revisionId(1) }, choices: picked });
  expect(begun).not.toHaveProperty("over");
  const session = { state: "apart", base: { id: revisionId(1), n: 1 } };
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, revision: 1, session });
  await press(user, JOIN, await line("Есть правка"));
  expect(await own()).toHaveValue(words);
});

test("what stands in <private>…</private> is kept aside when the text is joined without it", async () => {
  typedService({}, [views[N1].payload, THEIRS]);
  noDispute();
  const body = "Хомуты <private>у Бориса</private> затянуты.";
  leave({ ...HELD, body });
  const { user } = await openPage();
  await press(user, JOIN, await line("Есть правка"));
  await saveJoined(user);
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(keysOf(ASIDE).map((key) => loadDraft(key))).toMatchObject([{ body, kept: { as: "private" } }]);
});

test("an «Исходник» that cannot be read is mended first, and joined after it", async () => {
  const seen = typedService({}, [views[N1].payload, THEIRS]);
  noDispute();
  leaveSource("kind: note", BROKEN, { state: "refused", why: "исходник не читается" });
  const { user } = await openPage();
  await press(user, "Исправить", await line("Не записалось"));
  expect(await source()).toHaveTextContent(BROKEN);
  await retype(BROKEN, "kind: note");
  await retype(`# ${OLD}`, `# ${TYPED}`);
  // the page is drawn anew meanwhile: the editor is not taken from under the hand
  await act(async () => say("atm:other", "Готово", "Вернуть", () => {}));
  expect(await source()).toBeInTheDocument();
  await user.click(await pencil());
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toMatchObject([{ base_revision: 2, payload: { label: { ru: TYPED } } }]);
});

test("a copy and the talk take the typed text, as words that no revision holds yet", async () => {
  typedService({ crystal: { id: MAIN_CRYSTAL, name: "Основной" } });
  leave({ ...HELD, body: "Хомуты затянуты." });
  const { user } = await openPage();
  await line(HIDDEN);
  const offered = () => visible(ownerKey(session.base, session.agent));
  await waitFor(() => expect(offered()).toEqual([expect.objectContaining({ kind: "draft" })]));
  expect(offered()[0]).toMatchObject({ atom: ID, passive: true, quote: "Хомуты затянуты." });
  await choose(user, "Сведения");
  await press(user, "Исходник");
  await press(user, "Скопировать");
  await waitFor(async () => expect(await navigator.clipboard.readText()).toContain("Хомуты затянуты."));
});

test("the versions say that a text is not saved: they save it, or lead back to its editor", async () => {
  const seen = typedService();
  seen.answers = "refused";
  leave(HELD);
  const { user } = await openPage(`/atom/${N1}?view=versions`);
  await press(user, "Сохранить", await line(HIDDEN));
  await screen.findByText("Сохранено");
  flushAll();
  await press(user, "Исправить", await line("Не записалось"));
  expect(await title()).toHaveValue(TYPED);
  expect(seen.sent).toHaveLength(1);
});
