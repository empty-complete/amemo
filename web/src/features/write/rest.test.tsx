// The editor of a page behind another tab of amemo (rest.ts): a look elsewhere is not a version of the record.
import { EditorView } from "@codemirror/view";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { onTestFinished } from "vitest";
import { openHistory } from "../../app/tabs/history";
import { useShownTab, watchPages } from "../../app/tabs/memory";
import { tabs } from "../../app/tabs/store";
import views from "../../mocks/fixtures/records-b.json";
import templates from "../../mocks/fixtures/templates.json";
import { server } from "../../mocks/node";
import { ID, N1, typedService, watchWords } from "../../test/typedService";
import { arriveCorrection } from "../record/arrival";
import { RecordPage } from "../record/RecordPage";
import { landOwnSaves } from "./afterOwnSaves";
import { draftKey, draftMark, loadDraft, saveDraft } from "./drafts";
import { fromPayload, type Template } from "./proposal";
import Sessions from "./Sessions";
import { type Session, touch } from "./session";
import { flushAll, landing, resetQueue } from "./submitQueue";
import { UndoToasts } from "./UndoToast";

vi.mock("../../app/shell/WindowControls", async (original) => ({
  ...(await original<object>()),
  inApp: true,
}));

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const TYPED = "Крепление мачты";
const KEY = draftKey("edit", N1);

function Shell() {
  return (
    <>
      <Sessions />
      <UndoToasts />
      <Outlet key={useShownTab()} />
    </>
  );
}
function Atom() {
  const { ref } = useParams({ strict: false }) as { ref: string };
  return <RecordPage recordRef={ref} />;
}
const List = () => <h1>Все записи</h1>;

const title = () => screen.findByRole("textbox", { name: "Название" });
const noEditor = () => waitFor(() => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull());
const show = (id: string) => act(() => tabs.show(id));
const close = (id: string) => act(() => tabs.close(id));

/** The program on the page of N1, with its editor open. */
async function writing(arrived = false) {
  window.history.replaceState(null, "", `/ui/atom/${N1}`);
  const root = createRootRoute({ component: Shell });
  const pages = [
    { path: "/", component: List },
    { path: "/records", component: List },
    { path: "/atom/$ref", component: Atom },
  ];
  const router = createRouter({
    routeTree: root.addChildren(pages.map((page) => createRoute({ getParentRoute: () => root, ...page }))),
    basepath: "/ui",
    history: openHistory(),
  });
  watchPages(router);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  if (!arrived) await user.click(await screen.findByRole("button", { name: "Править" }));
  await title();
  return { user, mine: tabs.get().front };
}
/** The same, with a new title typed there. */
async function typing() {
  const at = await writing();
  await at.user.clear(await title());
  await at.user.type(await title(), TYPED);
  return at;
}

beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
});

test.each([
  ["the list", "/ui/records"],
  ["another record", `/ui/atom/${A3}`],
])("looks into another tab (%s) make no version; closing the tab makes one", async (_name, beside) => {
  const seen = typedService();
  const other = `/api/v1/records/${encodeURIComponent(A3)}`;
  server.use(http.get(other, () => HttpResponse.json(views[A3])));
  const { user, mine } = await typing();
  const lost = watchWords(seen, TYPED);
  const { id } = tabs.open(beside);
  for (let look = 0; look < 3; look += 1) {
    await show(id);
    await noEditor();
    await show(mine);
    expect(await title()).toHaveValue(TYPED); // the editor is open again, and nothing was pressed
  }
  flushAll();
  expect(landing(ID)).toBe(false);
  await user.type(await title(), " М-2");
  await show(id);
  await noEditor();
  expect(landing(ID)).toBe(false);
  await close(mine);
  expect(await screen.findByText(`Сохранено: «${TYPED} М-2»`)).toBeInTheDocument();
  expect(seen.sent).toEqual([]); // with the same time to undo
  flushAll();
  await waitFor(() => expect(loadDraft(KEY)).toBeNull());
  expect(seen.sent.map((x) => x.payload.label)).toEqual([{ ru: `${TYPED} М-2` }]);
  expect(lost()).toBe(0);
});

test("the editor comes back to the same letter and scroll after a look in another tab", async () => {
  // Both mounts need the desktop scroll box. The test runner leaves the page styles out.
  const style = document.createElement("style");
  style.textContent = ".rec__page { overflow-y: auto }";
  document.head.append(style);
  onTestFinished(() => style.remove());
  typedService();
  const { mine } = await typing();
  const body = async () =>
    EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  const view = await body();
  const page = view?.dom.closest<HTMLElement>(".rec__page");
  if (!view || !page) throw new Error("Missing editor");
  act(() => view.dispatch({ selection: { anchor: 7 } }));
  page.scrollTop = 123;
  await show(tabs.open("/ui/records").id);
  await noEditor();
  await show(mine);
  const back = await body();
  expect(back?.state.selection.main.head).toBe(7);
  expect(back?.dom.closest(".rec__page")).not.toBe(page);
  await waitFor(() => expect(back?.dom.closest(".rec__page")?.scrollTop).toBe(123));
});

test("a correction from Documents rests with its tab before the first keystroke", async () => {
  const view = views[A3];
  const seen = typedService({ sources: view.sources }, [view.payload]);
  const quote = "Погрешность ±3 % в диапазоне от 10 до 90 %";
  const sources = view.payload.sources.map((s) => ({ ...s, quote, object_version: 3 }));
  arriveCorrection({ ref: N1, revision: 1, sources });
  const { mine, user } = await writing(true);
  await show(tabs.open("/ui/records").id);
  await noEditor();
  expect(loadDraft(KEY)?.session?.state).toBe("typing");
  expect(seen.sent).toEqual([]);
  await show(mine);
  await title();
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await noEditor();
  act(flushAll);
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]?.payload.sources).toMatchObject([{ quote, object_version: 3 }]);
});

test("the tab in front is closed over its editor: the text is saved", async () => {
  const seen = typedService();
  const { mine } = await typing();
  tabs.open("/ui/records");
  await close(mine);
  await noEditor();
  expect(await screen.findByText(`Сохранено: «${TYPED}»`)).toBeInTheDocument();
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
});

const refused = { ...touch(undefined, { by: "", crystal: null, base: null }, "refused"), why: "нет текста" };
const another = () => act(() => landOwnSaves(N1));
test.each<[string, Session | undefined, (mine: string) => unknown]>([
  ["a draft of 0.1.0a19, its tab is closed", undefined, close],
  ["a refused text, its tab is closed", refused, close],
  ["a draft of 0.1.0a19, another deed writes its record", undefined, another],
])("a text only looked at in its editor waits for a press as before: %s", async (_name, session, ends) => {
  const seen = typedService();
  const note = (templates as Template[]).find((x) => x.code === "note");
  saveDraft(KEY, { ...fromPayload(views[N1].payload, note, "atom"), revision: 1, label: TYPED, session });
  const was = draftMark(KEY);
  const { mine } = await writing();
  expect(await title()).toHaveValue(TYPED);
  await show(tabs.open("/ui/records").id);
  await noEditor();
  await ends(mine);
  expect(landing(ID)).toBe(false);
  expect(draftMark(KEY)).toBe(was);
  expect(seen.sent).toEqual([]);
});
