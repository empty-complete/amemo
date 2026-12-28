// The one panel at the right of a record (FINAL 5): it offers the names that have something to show, and how it was left
// goes along to the next record. A narrow window and a phone keep nothing.
import { useRouterState } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { corner, rewritten } from "../../app/shell/corner";
import mainRu from "../../i18n/ru.json";
import views from "../../mocks/fixtures/records-b.json";
import { server } from "../../mocks/node";
import { R, VERSIONED, versionsMock } from "../../mocks/versions";
import { watchPlays } from "../../test/played";
import { renderWithApp } from "../../test/render";
import ui from "../../ui/i18n/ru.json";
import { setCorePlugin } from "../settings/store";
import versionsRu from "../versions/i18n/ru.json";
import { resetQueue } from "../write/submitQueue";
import ru from "./i18n/ru.json";
import { RecordPage } from "./RecordPage";

vi.mock("../source/PdfPage", () => ({ default: () => <div>PDF</div> }));

const P = ru.page;
const V = versionsRu.versions;
const { versions: HISTORY, source: SOURCE, around: AROUND } = P.panel;
const KEY = "amemo.record.panel";
/** A note with two versions and no source. */
const PLAIN = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const FILE = "Руководство_МС-1.pdf";

function Page() {
  const { pathname, search } = useRouterState({ select: (s) => s.location });
  const asked = search as { view?: "versions"; at?: string };
  return <RecordPage recordRef={decodeURIComponent(pathname.split("/").pop() ?? "")} {...asked} />;
}
async function open() {
  versionsMock.state = "newer";
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) =>
      params.ref === PLAIN ? HttpResponse.json({ ...views[PLAIN], version_count: 2 }) : undefined,
    ),
  );
  const { router } = await renderWithApp(<Page />, `/atom/${VERSIONED}`);
  await screen.findByRole("heading", { level: 1 });
  const go = async (ref: string) => {
    const was = document.querySelector(".rec__title")?.textContent;
    await act(() => router.navigate({ to: "/atom/$ref", params: { ref } }));
    await waitFor(() => expect(document.querySelector(".rec__title")?.textContent ?? was).not.toBe(was));
  };
  return { router, go };
}
/** The main area is so wide. */
function room(width: number) {
  const main = document.createElement("main");
  main.id = "main";
  Object.defineProperty(main, "clientWidth", { value: width });
  document.body.append(main);
}
const kept = () => JSON.parse(localStorage.getItem(KEY) ?? "null");
const keep = (name: string) => localStorage.setItem(KEY, JSON.stringify({ name, open: true }));
const panel = (name: string) => screen.findByRole("complementary", { name });
const folded = () => waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
const chosen = () => document.querySelector('.vs [aria-current="true"]')?.getAttribute("data-version");
const marks = () => document.querySelectorAll(".rec__col :is(ins, del)").length;
const press = async (name: string | RegExp, place = document.body) =>
  await userEvent.click(await within(place).findByRole("button", { name }));
const part = (css: string) => document.querySelector(css) as HTMLElement;
/** The line of the source under the text. */
const toSource = () => press(/^Руководство_МС-1/, part(".rec__sources"));

afterEach(() => {
  resetQueue();
  act(() => corner.leave("talk"));
  localStorage.clear();
  document.getElementById("main")?.remove();
});

test("Links beside a record hides only the neighbourhood in the panel", async () => {
  await open();
  await toSource();
  const beside = within(await panel(SOURCE));
  await beside.findByRole("tab", { name: AROUND });
  try {
    act(() => setCorePlugin("map.record", false));
    expect(beside.queryByRole("tab", { name: AROUND })).toBeNull();
    expect(beside.getByRole("link", { name: FILE })).toBeInTheDocument();
  } finally {
    act(() => setCorePlugin("map.record", true));
  }
  expect(beside.getByRole("tab", { name: AROUND })).toBeInTheDocument();
});

test("the names go with ← →, the same press on the page folds it, and the button of the panel does", async () => {
  await open();
  await toSource();
  const beside = within(await panel(SOURCE));
  await beside.findByRole("tab", { name: AROUND });
  expect(beside.getAllByRole("tab").map((x) => x.textContent)).toEqual([HISTORY, SOURCE, AROUND]);
  expect(beside.getByRole("link", { name: FILE })).toBeInTheDocument();
  expect(beside.getByRole("tab", { name: SOURCE })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  expect(beside.getByRole("tab", { name: AROUND })).toHaveFocus();
  const near = within(await beside.findByRole("list", { name: AROUND })).getAllByRole("link");
  expect(near.length).toBeGreaterThan(0);
  expect(near.length).toBeLessThanOrEqual(8);
  await userEvent.keyboard("{Home}");
  expect(beside.getByRole("tab", { name: HISTORY })).toHaveFocus();
  await waitFor(() => expect(chosen()).toBe(R.mine3));
  // the choice goes on with the arrows of the rows: the name keeps the focus until then
  expect(beside.getByRole("tab", { name: HISTORY })).toHaveFocus();
  await toSource();
  await toSource();
  await folded();
  expect(kept()).toEqual({ name: "source", open: false });
  // the button in the corner brings back the one that stood there
  expect(corner.get().offer?.name).toBe(SOURCE);
  act(() => corner.get().offer?.open());
  await press(ui.panel.fold_named.replace("{{name}}", SOURCE), await panel(SOURCE));
  await folded();
  expect(corner.get()).toMatchObject({ stands: null, last: "page" });
});

test("under another name the content shows anew, and the panel stands", async () => {
  await open();
  await toSource();
  const beside = await panel(SOURCE);
  await within(beside).findByRole("tab", { name: AROUND });
  const played = watchPlays();
  await userEvent.keyboard("{ArrowRight}");
  expect(played.map(({ el, from }) => [el.className, from])).toContainEqual(["beside__in", { opacity: 0 }]);
  expect(played.map(({ el }) => el)).not.toContain(beside);
});

test("it goes along: a record without a source opens the first name, and the next one «Источник» again", async () => {
  const { go } = await open();
  await toSource();
  await panel(SOURCE);
  await go(PLAIN);
  await panel(HISTORY);
  // by memory: the rows stand, and the text has no mark until a version is chosen
  expect(await screen.findByRole("button", { name: /^Вы.*Нынешняя/ })).toBeInTheDocument();
  expect(chosen()).toBeUndefined();
  await go(VERSIONED);
  await panel(SOURCE);
  await toSource();
  await folded();
  await go(PLAIN);
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("one version, no source and no link: no panel, no button in the corner, and V does nothing", async () => {
  keep("around");
  await renderWithApp(<Page />, `/atom/${PLAIN}`);
  await screen.findByRole("heading", { level: 1 });
  await folded();
  await userEvent.keyboard("v");
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(corner.get().offer).toBeNull();
  expect(kept()).toEqual({ name: "around", open: true });
});

test("by memory the text stands clean until the first step, and writing takes the choice away", async () => {
  keep("versions");
  const { router } = await open();
  await panel(HISTORY);
  const mine = await screen.findByRole("button", { name: /^Вы.*Нынешняя/ });
  expect(chosen()).toBeUndefined();
  expect(marks()).toBe(0);
  expect(screen.queryByRole("button", { name: "Что изменилось" })).toBeNull();
  await userEvent.click(mine);
  await waitFor(() => expect(marks()).toBeGreaterThan(0));
  expect(chosen()).toBe(R.mine3);
  await userEvent.keyboard("{ArrowDown}");
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "versions", at: R.lab3 }));
  await userEvent.keyboard("{Home}");
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  await press(P.edit, part(".rec__tools"));
  await screen.findByRole("textbox", { name: "Заголовок" });
  expect(chosen()).toBeUndefined();
  expect(mine).toBeInTheDocument();
});

test("Ctrl+\\ over an old version shows the plain text of that version", async () => {
  await open();
  await press(/^5 версий/);
  await waitFor(() => expect(chosen()).toBe(R.mine3));
  await userEvent.click(part(`.vs [data-version="${R.lab3}"]`));
  await waitFor(() => expect(part(".rec__col > .vline")).toBeInTheDocument());
  fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });
  const text = await panel(P.source_text);
  await waitFor(() => expect(text).toHaveTextContent("почти всегда выше 90"));
});

test("by memory too a deed from a row chooses the version it was done with", async () => {
  keep("versions");
  const { router } = await open();
  await panel(HISTORY);
  await press(V.menu_of.replace("{{code}}", R.lab3.slice(-7)));
  await userEvent.click(await screen.findByRole("menuitem", { name: V.act.keep }));
  await waitFor(() => expect(chosen()).toBe(R.lab3));
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "versions", at: R.lab3 }));
});

test("a window that is not wide opens it folded, takes it along and keeps nothing", async () => {
  keep("versions");
  room(800);
  const { go } = await open();
  expect(screen.queryByRole("complementary")).toBeNull();
  await toSource();
  await panel(SOURCE);
  await go(PLAIN);
  await panel(HISTORY);
  await go(VERSIONED);
  await toSource();
  await folded();
  expect(kept()).toEqual({ name: "versions", open: true });
});

test("a phone: the source is a page of its own over the record, and ‹ leads back to its line", async () => {
  room(390);
  await open();
  await toSource();
  const page = await panel(FILE);
  expect(within(page).queryByRole("tab")).toBeNull();
  await press(mainRu.nav.back, page);
  await folded();
  await waitFor(() => expect(screen.getByRole("button", { name: /^Руководство_МС-1/ })).toHaveFocus());
  expect(kept()).toBeNull();
});

test("one place for two: the talk comes and the panel folds; it is not forgotten", async () => {
  await open();
  await toSource();
  await panel(SOURCE);
  expect(corner.get().stands).toBe("page");
  act(() => corner.stand("talk"));
  await folded();
  expect(kept()).toEqual({ name: "source", open: true });
  await toSource();
  await panel(SOURCE);
  expect(corner.get()).toMatchObject({ stands: "page", last: "page" });
});

test("Catalyst comes over an old version: only the address is rewritten, the page is the same", async () => {
  const { router } = await open();
  await press(/^5 версий/);
  await waitFor(() => expect(chosen()).toBe(R.mine3));
  await userEvent.click(part(`.vs [data-version="${R.lab3}"]`));
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "versions", at: R.lab3 }));
  const steps: boolean[] = [];
  router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
    steps.push(!rewritten(fromLocation, toLocation));
  });
  act(() => corner.stand("talk"));
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  expect(steps).toEqual([false]);
  // a link of the talk to a version of this very record is one
  const search = { view: "versions", at: R.lab3 } as never;
  await act(() => router.navigate({ to: "/atom/$ref", params: { ref: VERSIONED }, search }));
  expect(steps).toEqual([false, true]);
});

test("«Сведения» and «Исходник» lie over the panel: ‹ and Ctrl+\\ lead back to its name", async () => {
  await open();
  await toSource();
  await press(P.more);
  await userEvent.click(await screen.findByRole("menuitem", { name: P.details }));
  await press(mainRu.nav.back, await panel(P.details));
  await panel(SOURCE);
  const chord = () => fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });
  chord();
  await panel(P.source_text);
  chord();
  await panel(SOURCE);
  expect(kept()).toEqual({ name: "source", open: true });
});
