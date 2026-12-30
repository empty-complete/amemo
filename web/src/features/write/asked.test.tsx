// A record that is missing is begun from the field that needs it (asked.ts): typed in a tab of its own, and in the
// field once it is written. How a text that ends takes it with it is in land.test.ts.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ComponentProps } from "react";
import { parseSearch, stringifySearch } from "../../app/search-url";
import { openHistory } from "../../app/tabs/history";
import { useShownTab, watchPages } from "../../app/tabs/memory";
import { tabs } from "../../app/tabs/store";
import { MAIN_CRYSTAL } from "../../mocks/db";
import views from "../../mocks/fixtures/records-b.json";
import me from "../../mocks/fixtures/session.json";
import templates from "../../mocks/fixtures/templates.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { teamWorkMock } from "../../mocks/teamWork";
import { Route as newRoute } from "../../routes/new";
import { onPage } from "../../test/onPage";
import { renderWithApp } from "../../test/render";
import { N1, typedService, VALUE } from "../../test/typedService";
import { rememberTarget } from "../crystals/choice";
import { RecordPage } from "../record/RecordPage";
import {
  ASKED_MS,
  beginText,
  cameTo,
  laidDown,
  layDown,
  type Made,
  withAsked,
  withMade,
  withRef,
} from "./asked";
import {
  draftKey,
  draftMark,
  dropDraft,
  hasText,
  keysOf,
  loadDraft,
  MADE,
  NEW,
  ownDraftKey,
  saveDraft,
} from "./drafts";
import { NewRecord } from "./NewRecord";
import { type Draft, emptyDraft, fromPayload, type Template, toProposal } from "./proposal";
import { RecordEditor } from "./RecordEditor";
import Sessions from "./Sessions";
import { differs, type Session, setAside, touch } from "./session";
import { flushAll, resetQueue, wayOf } from "./submitQueue";
import { UndoToasts } from "./UndoToast";

vi.mock("../../app/shell/WindowControls", async (original) => ({
  ...(await original<object>()),
  inApp: true,
}));

const PLAIN = draftKey("new", null);
const KEY = draftKey("edit", N1);
const MAST = ownDraftKey("a1");
const NAME = "Мачта 2";
const WAITS = { name: `«${NAME}» ещё не записана` };
const DROP = { name: `Убрать ${NAME}` };
const put = { key: MAST, label: NAME, at: "values.about" };
const made: Omit<Made, "at"> = { ref: VALUE, label: NAME, by: "" };
const formOf = (kind: string) => (templates as Template[]).find((x) => x.code === kind);

beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  await act(async () => {});
  resetQueue();
  rememberTarget(null);
});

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
const Home = () => <h1>Запись</h1>;
const address = newRoute.options.validateSearch as unknown as {
  parse: (search: unknown) => ComponentProps<typeof NewRecord>;
};
function New() {
  return <NewRecord {...address.parse(useSearch({ strict: false }))} />;
}

/** The program, opened on this page. */
async function program(page: string) {
  window.history.replaceState(null, "", `/ui${page}`);
  const root = createRootRoute({ component: Shell });
  const pages = [
    { path: "/", component: Home },
    { path: "/atom/$ref", component: Atom },
    { path: "/new", component: New },
  ];
  const router = createRouter({
    routeTree: root.addChildren(pages.map((one) => createRoute({ getParentRoute: () => root, ...one }))),
    basepath: "/ui",
    history: openHistory(),
    parseSearch,
    stringifySearch,
  });
  watchPages(router);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), mine: tabs.get().front, row: () => tabs.get().tabs.length };
}
type User = ReturnType<typeof userEvent.setup>;

/** The page in front has this title in its form. */
const titled = (words: string) =>
  waitFor(() => expect(screen.getByRole("textbox", { name: "Название" })).toHaveValue(words));
const done = (user: User) => user.click(screen.getByRole("button", { name: "Готово" }));
/** The time to undo is over. */
const goes = async (key: string) => {
  await waitFor(() => expect(wayOf(key)).toBe("waits"));
  act(flushAll);
};
/** A name nobody has is typed in the field, and the last row pressed; the answer: the key of the new text. */
async function begin(user: User, field = "О чём") {
  await user.type(await screen.findByRole("combobox", { name: field }), NAME);
  await user.click(await screen.findByRole("option", { name: `Новая запись: «${NAME}»` }));
  return keysOf(NEW).find((key) => loadDraft(key)?.wanted) ?? "";
}

test("a missing record is typed in a tab in front; «Готово» leads back, and it is in the field", async () => {
  const seen = typedService();
  const { user, mine, row } = await program("/new");
  await titled("");
  await user.type(screen.getByRole("textbox", { name: "Название" }), "Обход");
  const key = await begin(user);
  await titled(NAME);
  expect(row()).toBe(2);
  expect(loadDraft(PLAIN)).toMatchObject({
    label: "Обход",
    asked: [{ key, label: NAME, at: "values.about" }],
  });
  await done(user);
  await titled("Обход");
  expect(tabs.get().front).toBe(mine);
  expect(row()).toBe(1);
  expect(await screen.findByRole("button", WAITS)).toBeVisible();
  expect(screen.getByRole("combobox", { name: "О чём" })).not.toHaveAttribute("placeholder");
  await goes(key);
  await waitFor(() => expect(screen.queryByRole("button", WAITS)).toBeNull());
  expect(screen.getByRole("button", DROP)).toBeVisible();
  expect(loadDraft(PLAIN)?.values.about).toEqual([VALUE]);
  expect(keysOf(MADE)).toEqual([]);
  await done(user);
  await goes(PLAIN);
  await waitFor(() => expect(seen.sent).toHaveLength(2));
  expect(seen.sent[0]?.payload).toMatchObject({ kind: "note", label: { ru: NAME } });
  expect(seen.sent[1]?.payload).toMatchObject({ label: { ru: "Обход" }, about: [VALUE] });
});

test("«Отменить» of the new record: its text is typed again beside, and the field waits on", async () => {
  const seen = typedService();
  const { user, mine, row } = await program("/new");
  const key = await begin(user);
  await titled(NAME);
  await done(user);
  await screen.findByRole("button", WAITS);
  await user.click(await screen.findByRole("button", { name: "Отменить" }));
  await titled(NAME);
  expect(row()).toBe(2);
  expect(loadDraft(key)?.session?.state).toBe("typing");
  act(() => tabs.show(mine));
  expect(await screen.findByRole("button", WAITS)).toBeVisible();
  act(flushAll);
  expect(seen.sent).toEqual([]);
  expect(keysOf(MADE)).toEqual([]);
});

test("«Готово» leads back to the text that asks, not to a page looked at meanwhile", async () => {
  typedService();
  const { user, mine, row } = await program("/new");
  await user.type(await screen.findByRole("textbox", { name: "Название" }), "Обход");
  await begin(user);
  await titled(NAME);
  const { front } = tabs.get();
  act(() => void tabs.open("/ui/", { go: true }));
  await screen.findByRole("heading", { name: "Запись" });
  act(() => tabs.show(front));
  await titled(NAME);
  await done(user);
  await titled("Обход");
  expect(tabs.get().front).toBe(mine);
  expect(row()).toBe(2);
});

test("over a stored record: the name opens its text again, «×» only lets go of it", async () => {
  typedService({ crystal: { id: MAIN_CRYSTAL, name: "Основной" } });
  const { user, mine, row } = await program(`/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await user.click(await screen.findByRole("button", { name: "Все поля" }));
  const key = await begin(user);
  await titled(NAME);
  act(() => tabs.show(mine));
  // the field stands under «Все поля», and is seen at once
  await user.click(await screen.findByRole("button", WAITS));
  await titled(NAME);
  expect(row()).toBe(2);
  act(() => tabs.show(mine));
  await user.click(await screen.findByRole("button", DROP));
  await waitFor(() => expect(screen.queryByRole("button", WAITS)).toBeNull());
  expect(loadDraft(KEY)?.asked).toBeUndefined();
  expect(loadDraft(key)?.label).toBe(NAME);
});

test("a new record put away in «Черновики»: the field waits on, its name brings the text back", async () => {
  typedService();
  const { user, mine, row } = await program("/new");
  const key = await begin(user);
  await titled(NAME);
  act(() => tabs.show(mine));
  await screen.findByRole("button", WAITS);
  act(() => void setAside(key, draftMark(key), "removed"));
  expect(loadDraft(key)).toBeNull();
  expect(await cameTo(key, "", async () => {})).toEqual({ is: "typed" });
  await user.click(screen.getByRole("button", WAITS));
  await titled(NAME);
  expect(row()).toBe(2);
  expect(loadDraft(key)?.label).toBe(NAME);
  expect(loadDraft(key)?.kept).toBeUndefined();
});

test("in a cloud crystal it is made in the crystal of the text that asks for it", async () => {
  connectTeam({ role: "member" });
  rememberTarget(TEAM);
  const seen = typedService();
  const { user } = await program("/new");
  const key = await begin(user);
  await titled(NAME);
  act(() => rememberTarget(null)); // new records go elsewhere by now
  await done(user);
  await goes(key);
  await waitFor(() => expect(seen.packets).toHaveLength(1));
  expect(seen.packets[0]).toMatchObject({ crystal: TEAM });
});

/** The editor of a new record alone, with this in its draft. */
async function editor(more: Partial<Draft> = {}, kind = "note", crystal?: string) {
  const user = userEvent.setup();
  const initial = { ...emptyDraft(kind), ...more };
  const { session } = onPage();
  const page = { crystal, initial, session, draftKey: PLAIN, onQueued: vi.fn(), onCancel: vi.fn() };
  await renderWithApp(<RecordEditor {...page} />);
  await screen.findByRole("combobox", { name: "О чём" });
  return user;
}

/** The page of the new record under this key offers it this kind alone. */
async function only(key: string, kind: RegExp) {
  const { user } = await program(`/new?draft=${key.slice(ownDraftKey("").length)}`);
  await user.click(await screen.findByRole("button", { name: /^Вид:/ }));
  const list = within(await screen.findByRole("dialog", { name: "Вид" }));
  const kinds = () => list.getAllByRole("button").filter((x) => x.hasAttribute("aria-pressed"));
  await waitFor(() => expect(kinds().map((x) => x.textContent)).toEqual([expect.stringMatching(kind)]));
}

test("a field that takes only some kinds: the new record is of the first, or of these alone", async () => {
  const key = await begin(await editor({}, "sensor_reading"));
  expect(loadDraft(key)).toMatchObject({ kind: "artifact", label: NAME, wanted: { kinds: ["artifact"] } });
  cleanup();
  await only(key, /изделие/i);
});

test("nothing is begun of a kind the cloud crystal does not take", async () => {
  connectTeam({ role: "member" });
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["note", "decision"], team: true });
  const links = [
    { rel: "see_also", label: { ru: "Смотри" }, to_kinds: ["lesson", "decision"], required: false },
    { rel: "tests", label: { ru: "Проверяет" }, to_kinds: ["lesson"], required: false },
  ];
  server.use(
    http.get("/api/v1/templates", () =>
      HttpResponse.json(templates.map((x) => (x.code === "note" ? { ...x, links } : x))),
    ),
  );
  const user = await editor({}, "note", TEAM);
  const field = screen.getByRole("combobox", { name: "Проверяет" });
  await user.type(field, NAME);
  await waitFor(() => {
    expect(field).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("option", { name: /^Новая запись/ })).toBeNull();
  });
  await user.keyboard("{Escape}");
  const key = await begin(user, "Смотри");
  const wanted = { kinds: ["decision"], crystal: TEAM };
  expect(loadDraft(key)).toMatchObject({ kind: "decision", wanted });
  cleanup();
  // begun before the kinds of the crystal were known
  const text = loadDraft(key) as Draft;
  saveDraft(key, { ...text, wanted: { ...wanted, kinds: ["lesson", "decision"] } });
  await only(key, /решение/i);
});

test.each([
  { agent: "model:fixture", can_write: true },
  { agent: "person:reader", can_write: false },
])("$agent begins no record: a name nobody has stays typed", async (person) => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...me, ...person })));
  const user = await editor();
  const field = screen.getByRole("combobox", { name: "О чём" });
  await user.type(field, "Мачта М");
  await screen.findByRole("option", { name: /^Мачта М-2/ });
  expect(screen.queryByRole("option", { name: /^Новая запись/ })).toBeNull();
});

const { of } = onPage().session;
const session = touch(undefined, of);
const sent = { key: "k", body: { proposals: [], links: [] } };
test.each<[string, string, Partial<Session>]>([
  ["one of another person", "boris", {}],
  ["into a text that went out", "", { sent }],
  ["into a shared text that is not on the screen", "", { state: "shared" }],
  ["into a text that is to be joined", "", { state: "apart" }],
])("an address is not taken: %s", async (_, by, more) => {
  saveDraft(MAST, { ...emptyDraft(), label: NAME });
  await editor({ asked: [put], session: { ...session, ...more } });
  act(() => layDown(MAST, { ...made, by }));
  expect(screen.getByRole("button", WAITS)).toBeVisible();
  expect(laidDown(MAST)).toMatchObject({ ref: VALUE });
  // its own person takes it, and the field has its name
  if (!by) return;
  act(() => layDown(MAST, made));
  expect(screen.queryByRole("button", WAITS)).toBeNull();
  expect(screen.getByRole("button", DROP)).toBeVisible();
  expect(laidDown(MAST)).toBeNull();
});

test("the text of the new record is thrown away: nothing waits for it", async () => {
  await editor({ asked: [put] });
  expect(screen.queryByRole("button", WAITS)).toBeNull();
});

test("the reference goes into its field once, whatever the field is", () => {
  const text = { ...emptyDraft(), values: { about: [N1] }, links: { answers: [N1] } };
  expect(withRef(text, "values.about", VALUE).values.about).toEqual([N1, VALUE]);
  expect(withRef(text, "links.answers", VALUE).links).toEqual({ answers: [N1, VALUE] });
  expect(withRef(text, "links.see_also", VALUE).links).toEqual({ answers: [N1], see_also: [VALUE] });
  expect(withRef(text, "values.about", N1)).toBe(text);
  layDown(MAST, made);
  const waits = withAsked(text, [put, { ...put, key: ownDraftKey("b2") }]);
  expect(withMade(waits, "", () => false)).toBeNull(); // another person is in the field
  expect(withMade(waits, "", () => true)).toMatchObject({
    draft: { values: { about: [N1, VALUE] }, asked: [{ key: ownDraftKey("b2") }] },
    labels: { [VALUE]: NAME },
    taken: [MAST],
  });
});

test("a field that waits makes no record, but changes a written one; nothing of it is sent", () => {
  const text: Draft = { ...withAsked(emptyDraft(), [put]), wanted: { kinds: [] } };
  expect(hasText(text)).toBe(false);
  expect(JSON.stringify(toProposal(text, formOf("note")))).not.toMatch(/asked|wanted/);
  const { payload } = views[N1];
  const same = { ...fromPayload(payload, formOf("note"), "atom"), revision: 1 };
  expect(differs(same, payload, formOf, () => true)).toBe(false);
  expect(differs(withAsked(same, [put]), payload, formOf, () => true)).toBe(true);
});

test("a record that ended in another window is waited for, but not for ever", async () => {
  const key = beginText(NAME, []);
  const text = loadDraft(key) as Draft;
  saveDraft(key, { ...text, session: { ...touch(undefined, of, "ended"), hand: "another" } });
  vi.useFakeTimers();
  const came = vi.fn();
  void cameTo(key, "", async () => {}).then(came);
  await vi.advanceTimersByTimeAsync(ASKED_MS - 1);
  expect(came).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(came).toHaveBeenCalledWith({ is: "typed" });
  layDown(key, made);
  dropDraft(key);
  expect(await cameTo(key, "", async () => {})).toEqual({ is: "made", ref: VALUE });
});
