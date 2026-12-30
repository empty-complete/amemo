// /new: a new record ends as a stored one. «Готово» or leaving makes it, its page takes the place of the form, and what
// was not taken stays with its reason.
import { EditorView } from "@codemirror/view";
import type { QueryClient } from "@tanstack/react-query";
import { useLocation, useSearch } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ComponentProps } from "react";
import { i18n } from "../../app/i18n";
import { MAIN_CRYSTAL } from "../../mocks/db";
import who from "../../mocks/fixtures/session.json";
import templates from "../../mocks/fixtures/templates.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { Route as newRoute } from "../../routes/new";
import { renderWithApp } from "../../test/render";
import { rememberTarget } from "../crystals/choice";
import {
  ASIDE,
  draftKey,
  draftsBeside,
  dropDraft,
  keysOf,
  loadDraft,
  ownDraftKey,
  saveDraft,
} from "./drafts";
import { NewRecord } from "./NewRecord";
import { emptyDraft } from "./proposal";
import { touch } from "./session";
import { flushAll, resetQueue, wayOf } from "./submitQueue";
import { UndoToasts } from "./UndoToast";

const PLAIN = draftKey("new", null);
const REASON = "Укажите источник записи";
const MADE = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";

// the address goes through the check of the real route: an id it does not know would be dropped there in silence
const address = newRoute.options.validateSearch as unknown as {
  parse: (search: unknown) => ComponentProps<typeof NewRecord>;
};
function Page() {
  const path = useLocation({ select: (location) => location.pathname });
  const search = useSearch({ strict: false });
  return (
    <>
      {path === "/new" ? <NewRecord {...address.parse(search)} /> : <p>Не здесь</p>}
      <UndoToasts />
    </>
  );
}

const title = () => screen.findByRole("textbox", { name: "Название" });
const texts = () => Object.keys(window.localStorage).filter((key) => key.startsWith("amemo.draft:"));
const type = async (value: string) => fireEvent.change(await title(), { target: { value } });

type Packet = { crystal?: string; proposals: { payload: { label: { ru?: string } } }[] };
/** The service takes the record, or says what is wrong with it. */
function service(answer: "ok" | "refused" | "away" = "ok") {
  const seen = { sent: [] as Packet[], answer };
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      seen.sent.push((await request.json()) as Packet);
      if (seen.answer === "away") return problem(503, "away");
      const issue = { code: "template", severity: "violation", message: REASON, ref: "@x", path: "" };
      if (seen.answer === "refused")
        return HttpResponse.json(
          { type: "about:blank", title: "refused", status: 422, code: "check_rejected", issues: [issue] },
          { status: 422, headers: { "content-type": "application/problem+json" } },
        );
      const records = [{ ref: MADE, record_id: MADE.slice(4), created: true }];
      return HttpResponse.json({ changeset_id: "c", complete: true, records, queued: [], report: {} });
    }),
  );
  return seen;
}
/** The time to undo is over. */
const goes = async (key = PLAIN) => {
  await waitFor(() => expect(wayOf(key)).not.toBeNull());
  act(flushAll);
};
const done = () => userEvent.click(screen.getByRole("button", { name: "Готово" }));

beforeEach(() => {
  window.localStorage.clear();
  // drafts a browser did not take live in the window, past the end of a test
  for (const { id } of draftsBeside(PLAIN)) dropDraft(ownDraftKey(id));
  dropDraft(PLAIN);
});
afterEach(() => {
  resetQueue();
  rememberTarget(null);
});

test("«Готово»: the text is read in the same place, and the address becomes that of the record", async () => {
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new");
  await type("Обход мачты");
  await done();
  expect(await screen.findByRole("heading", { name: "Обход мачты" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull();
  await goes();
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${MADE}`));
  expect(seen.sent).toHaveLength(1);
  await waitFor(() => expect(texts()).toEqual([]));
});

test("«Отменить» gives the filled form back with its caret, and nothing is sent", async () => {
  const seen = service();
  await renderWithApp(<Page />, "/new");
  await type("Обход мачты");
  const body = async () =>
    EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  const view = await body();
  act(() => view?.dispatch({ changes: { from: 0, insert: "Растяжка ослабла." }, selection: { anchor: 3 } }));
  await done();
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  expect(await title()).toHaveValue("Обход мачты");
  expect((await body())?.state.selection.main.head).toBe(3);
  act(flushAll);
  expect(seen.sent).toHaveLength(0);
});

test("left without a press and without a title, it becomes a record of one's own", async () => {
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new");
  const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  if (!view) throw new Error("Missing CodeMirror editor");
  const insert = "Растяжка ослабла. Подтянуть до зимы.";
  act(() => view.dispatch({ changes: { from: 0, insert }, userEvent: "input.type" }));
  await act(() => router.navigate({ to: "/" }));
  await goes();
  await waitFor(() => expect(seen.sent[0]?.proposals[0]?.payload.label.ru).toBe("Растяжка ослабла"));
});

test("in a crystal others see, leaving sends nothing: the text waits for a press", async () => {
  connectTeam({ role: "member" });
  rememberTarget(TEAM);
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new");
  await type("Обход мачты");
  await act(() => router.navigate({ to: "/" }));
  await waitFor(() => expect(loadDraft(PLAIN)?.session?.state).toBe("held"));
  act(() => rememberTarget(null)); // new records go elsewhere by now
  await act(() => router.navigate({ to: "/new" }));
  // read in its place, with the one deed that sends it
  expect(await screen.findByRole("heading", { name: "Обход мачты" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await goes();
  await waitFor(() => expect(seen.sent[0]?.crystal).toBe(TEAM));
});

/** The crystal it is typed for takes nothing of this person any more. */
const shut = async (client: QueryClient) => {
  connectTeam({ role: "member", state: "revoked" });
  await act(() => client.invalidateQueries());
};
/** The line under the title. */
const line = async (words: string) =>
  (await screen.findByText(words, { selector: ".sessline span" })).closest(".sessline") as HTMLElement;
const LOST = `Доступ к «${TEAM_NAME}» закрыт. Ваш текст не пропал.`;

test("the access is over: «Сохранить у себя» takes every letter home, «Отменить» gives it back", async () => {
  connectTeam({ role: "member" });
  rememberTarget(TEAM);
  const seen = service();
  const { client, router } = await renderWithApp(<Page />, "/new");
  await type("Обход мачты");
  await shut(client);
  const now = await line("Здесь больше нельзя писать");
  expect(within(now).getByRole("button")).toHaveAccessibleName(LOST);
  expect(screen.queryByRole("button", { name: "Готово" })).toBeNull();
  await type("Обход мачты «ё»");
  await userEvent.click(screen.getByRole("button", { name: "Сохранить у себя" }));
  expect(await screen.findByText("Сохранено в «Основной»")).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  // the page, its state and the text are as they were
  await line("Ваш текст не записан");
  expect(screen.getByRole("heading", { name: "Обход мачты «ё»" })).toBeVisible();
  const session = { state: "held", crystal: TEAM };
  expect(loadDraft(PLAIN)).toMatchObject({ label: "Обход мачты «ё»", session });
  act(flushAll);
  expect(seen.sent).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Сохранить у себя" }));
  await goes();
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${MADE}`));
  expect(seen.sent.map((x) => x.crystal)).toEqual([MAIN_CRYSTAL]);
  expect(seen.sent[0]?.proposals[0]?.payload.label).toEqual({ ru: "Обход мачты «ё»" });
});

test("an «Исходник» that cannot be read is not lost by «Сохранить у себя»", async () => {
  connectTeam({ role: "member", state: "revoked" });
  const session = touch(undefined, { by: "", crystal: TEAM, base: null }, "held");
  const source = "---\nkind: [\n---\nРастяжка «ё»";
  saveDraft(PLAIN, { ...emptyDraft("note"), label: "Обход мачты", session: { ...session, source } });
  service();
  await renderWithApp(<Page />, "/new");
  await line("Ваш текст не записан");
  const left = () => keysOf(ASIDE).map((key) => loadDraft(key)?.session?.source);
  await userEvent.click(screen.getByRole("button", { name: "Сохранить у себя" }));
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  expect(loadDraft(PLAIN)?.session?.source).toBe(source);
  await waitFor(() => expect(left()).toEqual([]));
  await userEvent.click(screen.getByRole("button", { name: "Сохранить у себя" }));
  await goes();
  await waitFor(() => expect(texts()).toEqual([]));
  expect(left()).toEqual([source]);
});

test("left where the access is over, a new text is kept whole and nothing is sent", async () => {
  connectTeam({ role: "member" });
  rememberTarget(TEAM);
  const seen = service();
  const { client, router } = await renderWithApp(<Page />, "/new");
  await type("Обход мачты «ё»");
  await shut(client);
  await line("Здесь больше нельзя писать");
  await act(() => router.navigate({ to: "/" }));
  await waitFor(() => expect(loadDraft(PLAIN)?.session?.state).toBe("held"));
  await act(() => router.navigate({ to: "/new" }));
  await line("Ваш текст не записан");
  expect(screen.getByRole("heading", { name: "Обход мачты «ё»" })).toBeVisible();
  act(flushAll);
  expect(seen.sent).toEqual([]);
});

test("a page of a server without a network: a new text says so while it is typed", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...who, owner: false, role: "member" })));
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await renderWithApp(<Page />, "/new");
  await type("Обход мачты");
  const why = "Текст сохранён на этом устройстве. Когда появится сеть, он отправится сам.";
  expect(within(await line("Нет сети")).getByRole("button")).toHaveAccessibleName(why);
  network.mockRestore();
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(document.querySelector(".sessline")).toBeNull());
  expect(await title()).toHaveValue("Обход мачты");
});

test("nothing typed leaves nothing behind", async () => {
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new");
  await type("А");
  await type("");
  await act(() => router.navigate({ to: "/" }));
  await waitFor(() => expect(texts()).toEqual([]));
  act(flushAll);
  expect(seen.sent).toHaveLength(0);
});

test("a refused text stands in its form again, with the reason", async () => {
  service("refused");
  await renderWithApp(<Page />, "/new");
  await type("Обход мачты");
  await done();
  await goes();
  expect(await screen.findByText(REASON)).toBeVisible();
  expect(await title()).toHaveValue("Обход мачты");
});

test("the service was away: the text waits in its place and goes again", async () => {
  const seen = service("away");
  const { router } = await renderWithApp(<Page />, "/new");
  await type("Обход мачты");
  await done();
  await goes();
  const again = await screen.findByRole("button", { name: "Повторить" });
  expect(screen.getByRole("heading", { name: "Обход мачты" })).toBeVisible();
  seen.answer = "ok";
  await userEvent.click(again);
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${MADE}`));
  // the very same packet: a text is written once
  expect(new Set(seen.sent.map((x) => JSON.stringify(x))).size).toBe(1);
});

const RU = { decision: "## Решили\n\n## Отклонили\n", lesson: "## Чему научились\n" };
const EN = { decision: "## Decided\n\n## Refused\n", lesson: "## Learned\n" };
/** Two kinds with a text of their own; the team has its own text of a decision. */
const kindTexts = () =>
  server.use(
    http.get("/api/v1/templates", ({ request }) => {
      const team = new URL(request.url).searchParams.get("crystal") === TEAM;
      const start = { decision: { ru: team ? "## Вместе\n" : RU.decision, en: EN.decision } };
      const texts: Record<string, object> = { ...start, lesson: { ru: RU.lesson, en: EN.lesson } };
      const added = { added: [{ property: "srochnost", label: { ru: "Срочность" } }] };
      const kinds = templates.map((x) => ({
        ...x,
        ...(texts[x.code] && { start: texts[x.code] }),
        ...(x.code === "decision" && added),
      }));
      const deviation = { code: "deviation", label: { ru: "Отклонение", en: "Deviation" } };
      return HttpResponse.json([...kinds, { ...kinds[0], ...deviation }]);
    }),
  );
const editor = async () => {
  const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  if (!view) throw new Error("Missing CodeMirror editor");
  return view;
};
const body = async () => (await editor()).state.doc.toString();
const kind = async (from: string, to: string) => {
  await userEvent.click(await screen.findByRole("button", { name: `Вид: ${from}. Сменить` }));
  await userEvent.click(await screen.findByRole("button", { name: to }));
};
const leave = async (router: Awaited<ReturnType<typeof renderWithApp>>["router"]) => {
  await act(() => router.navigate({ to: "/" }));
  await screen.findByText("Не здесь");
  act(flushAll);
};

test("a new fact names the value in its row and on its input", async () => {
  await renderWithApp(<Page />, "/new?kind=fact");
  await userEvent.click(await screen.findByRole("button", { name: "Все поля" }));
  const value = await screen.findByRole("textbox", { name: "Значение" });
  expect(value.closest(".facts__row")?.querySelector("dt")).toHaveTextContent("Значение");
});

test("a day follows its path to a period and back, the end waits for the period", async () => {
  const user = userEvent.setup();
  const seen = service();
  await renderWithApp(<Page />, "/new");
  await type("Обход");
  await user.click(screen.getByRole("button", { name: "Все поля" }));
  const day = (name: string) => screen.findByRole("textbox", { name });
  await user.type(await day("Действует"), "05.11.2026");
  await kind("Заметка", "Параметр");
  expect(await day("С")).toHaveValue("05.11.2026");
  await user.type(await day("По"), "11.11.2026");
  await kind("Параметр", "Заметка");
  expect(await day("Действует")).toHaveValue("05.11.2026");
  expect(loadDraft(PLAIN)?.heldValues?.valid_to).toBe("2026-11-11");
  await kind("Заметка", "Параметр");
  expect(await day("По")).toHaveValue("11.11.2026");
  await kind("Параметр", "Заметка");
  await done();
  await goes();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]?.proposals[0]?.payload).toMatchObject({
    valid_from: "2026-11-05",
    valid_to: "2026-11-11",
  });
});

test("a kind begins with its text: opened and left, it leaves nothing at all", async () => {
  kindTexts();
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new?kind=decision");
  expect(await body()).toBe(RU.decision);
  const text = screen.getByRole("textbox", { name: "Текст записи" });
  const field = screen.getByRole("textbox", { name: "Срочность" });
  expect(field).toHaveValue("");
  expect(text.compareDocumentPosition(field)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(field.closest(".facts__row")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Суть" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Все поля" }));
  expect(screen.getByRole("textbox", { name: "Суть" })).toBeVisible();
  expect(texts()).toEqual([]);
  await leave(router);
  expect(texts()).toEqual([]);
  expect(seen.sent).toHaveLength(0);
});

test("the text of the last chosen kind stands there, and goes with the page too", async () => {
  kindTexts();
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new");
  expect(await body()).toBe("");
  await kind("Заметка", "Решение");
  await kind("Решение", "Урок");
  expect(await body()).toBe(RU.lesson);
  await kind("Урок", "Вопрос");
  expect(await body()).toBe("");
  await kind("Вопрос", "Решение");
  expect(await body()).toBe(RU.decision);
  // a text taken away by hand is not put back; the choice of a kind puts its own
  const view = await editor();
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length } }));
  await act(() => i18n.changeLanguage("en"));
  expect(view.state.doc.toString()).toBe("");
  await act(() => i18n.changeLanguage("ru"));
  await kind("Решение", "Урок");
  expect(await body()).toBe(RU.lesson);
  await leave(router);
  await waitFor(() => expect(texts()).toEqual([]));
  expect(seen.sent).toHaveLength(0);
});

test("an untouched text goes on with the language and the crystal, a typed letter keeps it", async () => {
  connectTeam({ role: "member" });
  kindTexts();
  await renderWithApp(<Page />, "/new?kind=decision");
  const view = await editor();
  const now = () => view.state.doc.toString();
  await act(() => i18n.changeLanguage("en"));
  expect(now()).toBe(EN.decision);
  await act(() => i18n.changeLanguage("ru"));
  act(() => rememberTarget(TEAM));
  await waitFor(() => expect(now()).toBe("## Вместе\n"));
  act(() => rememberTarget(null));
  await waitFor(() => expect(now()).toBe(RU.decision));
  expect(texts()).toEqual([]);
  act(() => view.dispatch({ changes: { from: 10, insert: "Трос М-2" }, userEvent: "input.type" }));
  const typed = now();
  await kind("Решение", "Урок");
  act(() => rememberTarget(TEAM));
  await act(() => i18n.changeLanguage("en"));
  await screen.findByRole("textbox", { name: "Title" });
  expect(now()).toBe(typed);
  await act(() => i18n.changeLanguage("ru"));
});

test("the record is called by the typed words; the headings of its kind go with it", async () => {
  kindTexts();
  const seen = service();
  await renderWithApp(<Page />, "/new?kind=decision");
  const view = await editor();
  act(() => view.dispatch({ changes: { from: 10, insert: "Сменить трос. До зимы.\n" } }));
  await userEvent.type(screen.getByRole("textbox", { name: "Срочность" }), "высокая");
  await userEvent.click(screen.getByRole("button", { name: "Все поля" }));
  await userEvent.click(screen.getByRole("button", { name: "Свойство" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Имя свойства" }), "Срочность{Enter}");
  await userEvent.type(screen.getAllByRole("textbox", { name: "Срочность" })[0] as HTMLElement, "ночью");
  await done();
  await goes();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]?.proposals[0]?.payload).toMatchObject({
    kind: "decision",
    label: { ru: "Сменить трос" },
    body: { ru: "## Решили\nСменить трос. До зимы.\n\n## Отклонили\n" },
    // the codes are in the letters the service takes, each its own
    qualifiers: [
      { property: "srochnost", label: { ru: "Срочность" }, value_text: "высокая" },
      { property: "srochnost_2", label: { ru: "Срочность" }, value_text: "ночью" },
    ],
  });
});

test("«Исходник» follows the kind until something is typed there", async () => {
  kindTexts();
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new");
  await editor();
  fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });
  const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Исходник записи" }));
  if (!view) throw new Error("Missing CodeMirror editor");
  const now = () => view.state.doc.toString();
  await kind("Заметка", "Решение");
  await waitFor(() => expect(now()).toContain("kind: decision"));
  expect(now()).toContain(RU.decision.trim());
  expect(loadDraft(PLAIN)?.session?.source).toBeUndefined();
  act(() => view.dispatch({ changes: { from: now().length, insert: "Трос М-2\n" } }));
  const typed = now();
  await kind("Решение", "Урок");
  expect(now()).toBe(typed);
  expect(loadDraft(PLAIN)?.session?.source).toBe(typed);
  await act(() => router.navigate({ to: "/" }));
  await goes();
  await waitFor(() => expect(seen.sent[0]?.proposals[0]?.payload).toMatchObject({ kind: "decision" }));
});

test.each(["", "&draft=a1"])("«Отклонение» takes no starting text for «Что не так»: %s", async (draft) => {
  kindTexts();
  await renderWithApp(<Page />, `/new?kind=decision${draft}`);
  await editor();
  // a letter typed and taken back leaves a draft with that text alone
  await type("А");
  await type("");
  await kind("Решение", "Отклонение");
  expect(await screen.findByLabelText("Что не так")).toHaveValue("");
});
