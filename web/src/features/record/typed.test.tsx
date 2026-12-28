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
import { ID, N1, REASON, revisionId, typedService, watchWords } from "../../test/typedService";
import { ownerKey, visible } from "../chat/context";
import {
  ASIDE,
  draftKey,
  dropDraft,
  editorUnsaved,
  keyInUse,
  keysOf,
  loadDraft,
  saveDraft,
} from "../write/drafts";
import { type Draft, fromPayload, type Template } from "../write/proposal";
import { asideOf, type Session, touch } from "../write/session";
import { sourceOf } from "../write/source";
import { flushAll, landing, resetQueue, say } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import * as markdown from "./markdown";
import { RecordPage } from "./RecordPage";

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
  return { user, client, away, back, versions };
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
const title = () => screen.findByRole("textbox", { name: "Заголовок" });
const noEditor = () => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull();
const heading = () => screen.getByRole("heading", { level: 1 });
const line = async (words: string | RegExp) =>
  (await screen.findByText(words, { selector: ".sessline span" })).closest(".sessline") as HTMLElement;
const press = async (user: User, name: string, place = document.body) =>
  user.click(await within(place).findByRole("button", { name }));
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
  if (way !== "another page") expect(heading()).toHaveTextContent(TYPED); // at once, not after the time to undo
  const toast = way === "another page" ? `Сохранено: «${TYPED}»` : "Сохранено";
  expect(await screen.findByText(toast)).toBeInTheDocument();
  expect(seen.sent).toEqual([]);
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent).toEqual([expect.objectContaining({ base_revision: 1 })]);
  expect(seen.sent[0]?.payload.label).toEqual({ ru: TYPED });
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
  const left = await line("Не сохранилось");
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

test("a full browser: the open editor says so, and the button of the line saves the text", async () => {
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
  expect(loadDraft(KEY)?.label).toBe(`${OLD}!`); // in this window alone
  await press(user, "Сохранить", left);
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
  expect(await screen.findByText(`Не сохранилось: «${TYPED}». ${REASON}`)).toBeInTheDocument();
  await back();
  const why = await line("Не сохранилось");
  expect(why).toHaveTextContent("Не сохранилось: укажите единицу измерения");
  // the reason stands under the one mark of the line, after the words
  expect(why.querySelectorAll("svg")).toHaveLength(1);
  expect(within(why).getByRole("button", { name: "Подсказка" })).toHaveAccessibleDescription(REASON);
  expect(heading()).toHaveTextContent(TYPED);
  await press(user, "Исправить", why);
  expect(await title()).toHaveValue(TYPED);
  // left as it was: not sent once more, and not away
  await user.click(await title());
  await user.keyboard("{Escape}");
  await line(/^Не сохранилось/);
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

test("where others see the crystal Esc keeps the text here, and a press sends it", async () => {
  connectTeam();
  server.use(
    http.get("/api/v1/live/drafts/:ref", () => problem(404, "нет")),
    http.post("/api/v1/live", () => new HttpResponse(null, { status: 204 })),
  );
  const seen = typedService({ crystal: { id: TEAM, name: TEAM_NAME } });
  const { user } = await typing();
  await user.keyboard("{Escape}");
  noEditor();
  const held = await line("Видно только вам");
  expect(heading()).toHaveTextContent(TYPED);
  expect(landing(ID)).toBe(false);
  // one press, and no editor in between
  await press(user, "Отправить", held);
  noEditor();
  expect(await screen.findByText(`Сохранено, увидят в «${TEAM_NAME}»`)).toBeInTheDocument();
  expect(seen.sent).toEqual([]); // with the same time to undo
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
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
  expect(document.querySelector(".rec__text > .prose")).toHaveTextContent(text);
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
    fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });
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
async function inSource(user: User, was: string, now: string) {
  await title();
  await press(user, "Исходник", document.querySelector<HTMLElement>(".editor__kind") ?? undefined);
  await retype(was, now);
}

test("what is typed in «Исходник» is saved by the pencil too; one that cannot be read stays as typed", async () => {
  const seen = typedService();
  const { user } = await openPage();
  await user.click(await pencil());
  await inSource(user, `# ${OLD}`, `# ${TYPED}`);
  await user.click(await pencil());
  expect(heading()).toHaveTextContent(TYPED);
  await screen.findByText("Сохранено");
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent[0]?.payload.label).toEqual({ ru: TYPED });

  await user.click(await pencil());
  await inSource(user, "kind: note", "kind: [");
  await user.click(await pencil());
  const why = await line("Не сохранилось");
  expect(why).toHaveTextContent(": исходник не читается");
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
const takeOwn = async (user: User) => press(user, "Взять себе", await line("Здесь больше нельзя писать"));

test("where one may write no more, «Взять себе» makes an own record of the text", async () => {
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
  // nobody asks about such a record, and nothing is promised
  expect(await screen.findByText("Это отдельная запись. Другие её не увидят.")).toBeInTheDocument();
});

/** The window was closed over «Исходник», where one part was replaced; the fields are those of before. */
function leaveSource(was: string, now: string, more: Partial<Session> = {}) {
  const text = sourceOf(fromPayload(views[N1].payload, note, "atom"), "ru").replace(was, now);
  leave({ label: OLD, session: { ...HELD.session, state: "typing", source: text, ...more } });
}
const BROKEN = "kind: [";
const THEIRS = { ...views[N1].payload, label: { ru: "Мачта и растяжки" } };
/** The comparison, with the typed title in it. */
async function compared() {
  const region = await screen.findByRole("region", { name: "Сверьте черновик с записью" });
  expect(within(region).getAllByText(/Крепление/, { selector: "ins" }).length).toBeGreaterThan(0);
  return region;
}

test("«Взять себе» leaves an «Исходник» that cannot be read in «Черновики»", async () => {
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
  await line("Не сохранено");
  expect(heading()).toHaveTextContent(TYPED);
  await choose(user, "Убрать мой текст");
  expect(heading()).toHaveTextContent(OLD);
  expect(screen.getByText("Убрано")).toBeInTheDocument();
  await press(user, "Вернуть");
  const again = await line("Не сохранено");
  expect(heading()).toHaveTextContent(TYPED);
  // it goes out only with a press
  expect(landing(ID)).toBe(false);
  expect(seen.sent).toEqual([]);
  await press(user, "Сохранить", again);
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
  await line("Не сохранено");
  await waitFor(() =>
    expect(picturesMock.asked.at(-1)).toEqual({ ref: N1, urls: [was, now], typed: [now], load: false }),
  );
});

test("over a newer record such a draft hides nothing: its line opens the comparison", async () => {
  typedService({}, [views[N1].payload, { ...views[N1].payload, label: { ru: "Мачта и растяжки" } }]);
  leave();
  const { user } = await openPage();
  const left = await line("Есть набранный текст");
  expect(heading()).toHaveTextContent("Мачта и растяжки");
  await press(user, "Сверить", left);
  // the record stays as it is, and the text goes to «Черновики», not away
  await press(user, "Удалить черновик и оставить запись", await compared());
  expect(heading()).toHaveTextContent("Мачта и растяжки");
  expect(loadDraft(KEY)).toBeNull();
  expect(keysOf(ASIDE).map((key) => loadDraft(key))).toEqual([
    expect.objectContaining({ label: TYPED, kept: expect.objectContaining({ as: "removed" }) }),
  ]);
});

test("a text left in «Исходник» is compared with a newer record, and is there after it", async () => {
  typedService({}, [views[N1].payload, views[N1].payload]);
  leaveSource(`# ${OLD}`, `# ${TYPED}`);
  const { user } = await openPage();
  await press(user, "Сверить", await line("Запись изменилась"));
  await press(user, "Продолжить", await compared());
  expect(await title()).toHaveValue(TYPED);
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, revision: 2 });
});

test("an «Исходник» that cannot be read is mended, then compared with the newer record", async () => {
  const seen = typedService({}, [views[N1].payload, THEIRS]);
  leaveSource("kind: note", BROKEN, { state: "refused", why: "исходник не читается" });
  const { user } = await openPage();
  await press(user, "Исправить", await line("Не сохранилось"));
  expect(await source()).toHaveTextContent(BROKEN);
  await retype(BROKEN, "kind: note");
  await retype(`# ${OLD}`, `# ${TYPED}`);
  // the page is drawn anew meanwhile: the editor is not taken from under the hand
  await act(async () => say("atm:other", "Готово", "Вернуть", () => {}));
  expect(await source()).toBeInTheDocument();
  await user.click(await pencil());
  await compared();
  expect(seen.sent).toEqual([]);
});

test("«Объединить» over an open «Исходник» takes what is typed there, once it can be read", async () => {
  const seen = typedService();
  const { user, client } = await openPage();
  await user.click(await pencil());
  await inSource(user, "kind: note", BROKEN);
  seen.revisions.push(THEIRS);
  await act(() => client.invalidateQueries({ queryKey: ["record", N1] }));
  await press(user, "Объединить");
  expect(await screen.findByText(/^Шапка не читается/)).toBeInTheDocument();
  expect(await source()).toHaveTextContent(BROKEN);
  await retype(BROKEN, "kind: note");
  await retype(`# ${OLD}`, `# ${TYPED}`);
  await press(user, "Объединить");
  await compared();
});

test("a place in dispute does not close the form of a card opened meanwhile", async () => {
  const card = { kind: "document", label: { ru: "Отчёт" }, body: { ru: "Текст отчёта." } };
  const seen = typedService({ sources: [], about: [] }, [card]);
  let answer: () => void = () => {};
  const asked = new Promise<void>((done) => {
    answer = done;
  });
  server.use(
    http.post("/api/v1/records/:ref/versions/draft/preview", async () => {
      await asked;
      const place = { id: "label.ru", field: "label", slot: "ru", name: null, lang: "ru", part: null };
      const texts = { base: "Отчёт", mine: TYPED, other: "Отчёт об осмотре" };
      return HttpResponse.json({
        base: null,
        heads: { mine: revisionId(1), other: revisionId(2) },
        joined: 0,
        places: [{ ...place, ...texts, own_text: true, both_allowed: false }],
        result: { payload: card, changes: [], digest: "sha256:r", open: 1 },
        status: "draft",
        exposes: { chats: [], catalyst: false },
        digest: "sha256:mock",
      });
    }),
  );
  const { user } = await openPage();
  const form = () => screen.findByRole("region", { name: "Ссылка" });
  await form();
  await user.click(await pencil());
  await user.clear(await title());
  await user.type(await title(), TYPED);
  seen.revisions.push({ ...card, label: { ru: "Отчёт об осмотре" } });
  await user.click(await pencil());
  await press(user, "Править", await form());
  await user.clear(within(await form()).getByLabelText("Название"));
  await user.type(within(await form()).getByLabelText("Название"), "Осмотр");
  await act(async () => answer());
  await line("Запись изменилась");
  expect(within(await form()).getByLabelText("Название")).toHaveValue("Осмотр");
  await press(user, "Отмена", await form());
  await compared();
});

test("a copy and the talk take the typed text, as words that no revision holds yet", async () => {
  typedService({ crystal: { id: MAIN_CRYSTAL, name: "Основной" } });
  leave({ ...HELD, body: "Хомуты затянуты." });
  const { user } = await openPage();
  await line("Видно только вам");
  const offered = () => visible(ownerKey(session.base, session.agent));
  await waitFor(() => expect(offered()).toEqual([expect.objectContaining({ kind: "draft" })]));
  expect(offered()[0]).toMatchObject({ quote: "Хомуты затянуты." });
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
  await press(user, "Сохранить", await line("Видно только вам"));
  await screen.findByText("Сохранено");
  flushAll();
  await press(user, "Исправить", await line("Не сохранилось"));
  expect(await title()).toHaveValue(TYPED);
  expect(seen.sent).toHaveLength(1);
});

test("a card opens as a note while a text typed over it waits", async () => {
  const card = { kind: "document", label: { ru: "Отчёт" }, bib: { type: "report", title: "Отчёт" } };
  typedService({ sources: [], about: [] }, [card]);
  leave({ ...HELD, kind: "document", label: "Отчёт", body: "Текст отчёта.", values: {}, summary: "" });
  const { user } = await openPage();
  await line("Видно только вам");
  expect(await screen.findByText("Текст отчёта.")).toBeInTheDocument();
  await choose(user, "Убрать мой текст");
  // the card has a screen of its own
  await waitFor(() => expect(document.querySelector(".rec__meta")).toBeNull());
  expect(await screen.findByRole("heading", { level: 1, name: "Отчёт" })).toBeInTheDocument();
});
