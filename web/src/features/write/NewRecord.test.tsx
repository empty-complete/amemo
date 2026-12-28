// /new: a new record ends as a stored one. «Готово» or leaving makes it, its page takes the place of the form, and what
// was not taken stays with its reason.
import { EditorView } from "@codemirror/view";
import { useLocation, useSearch } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ComponentProps } from "react";
import { i18n } from "../../app/i18n";
import templates from "../../mocks/fixtures/templates.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { Route as newRoute } from "../../routes/new";
import { renderWithApp } from "../../test/render";
import { rememberTarget } from "../crystals/choice";
import { draftKey, draftsBeside, dropDraft, loadDraft, ownDraftKey } from "./drafts";
import { NewRecord } from "./NewRecord";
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

const title = () => screen.findByRole("textbox", { name: "Заголовок" });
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
  expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull();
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

test("a kind begins with its text: opened and left, it leaves nothing at all", async () => {
  kindTexts();
  const seen = service();
  const { router } = await renderWithApp(<Page />, "/new?kind=decision");
  expect(await body()).toBe(RU.decision);
  expect(screen.getByRole("textbox", { name: "Срочность" })).toHaveValue("");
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
  await userEvent.click(screen.getByRole("button", { name: "Исходник" }));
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
