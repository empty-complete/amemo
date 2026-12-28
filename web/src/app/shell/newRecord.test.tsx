// A new record begun at a folder of one crystal goes into that crystal; one begun where a crystal is only looked at
// goes where the capture field says; one begun at a record, where that record is. The editor names the crystal in its
// crumbs.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
  useSearch,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ComponentProps } from "react";
import { rememberCrystal, rememberTarget } from "../../features/crystals/choice";
import { NewRecord } from "../../features/write/NewRecord";
import { flushAll, resetQueue } from "../../features/write/submitQueue";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { Route as newRoute } from "../../routes/new";
import { collapseAll } from "./folderTree";
import { Library } from "./Library";
import { TopBar } from "./TopBar";

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const HOME = "0193b7c2-0000-7000-8000-00000000c002";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";
const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";

function Frame() {
  return (
    <>
      <TopBar />
      <Library />
      <Outlet />
    </>
  );
}

function Page() {
  const path = useLocation({ select: (location) => location.pathname });
  const search = useSearch({ strict: false });
  return path === "/new" ? <NewRecord {...(search as unknown as ComponentProps<typeof NewRecord>)} /> : null;
}

/** The window with the folder of «Работа» in its tree, while thoughts go into the other crystal. */
async function folderOfWork() {
  const root = createRootRoute({ component: Frame });
  const routes = ["/", "/records", "/atom/$ref", "/new"].map((path) =>
    createRoute({ getParentRoute: () => root, path, component: Page }),
  );
  // what the address of a new record takes along is the rule of the real route
  const { validateSearch, search } = newRoute.options;
  routes.at(-1)?.update({ validateSearch, search } as never);
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const tree = within(await screen.findByRole("region", { name: "Библиотека" }));
  await userEvent.click(await tree.findByRole("button", { name: "Раскрыть «Работа»" }));
  return { router, folder: await tree.findByRole("link", { name: /^Проекты 1$/ }) };
}

/** Writes on the open page of a new record; the crystal the record was sent to. */
async function written() {
  const sent: { crystal?: string }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.json()) as { crystal?: string });
      return HttpResponse.json({ changeset_id: "c", complete: true, records: [], queued: [], report: {} });
    }),
  );
  const note = within(await screen.findByRole("article", { name: "Новая запись" }));
  fireEvent.change(await note.findByRole("textbox", { name: "Заголовок" }), { target: { value: "Обход" } });
  await userEvent.click(note.getByRole("button", { name: "Готово" }));
  await waitFor(() => {
    act(flushAll);
    expect(sent).toHaveLength(1);
  });
  await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
  return sent[0]?.crystal;
}

const own = (id: string, name: string) => ({ id, name, main: false, created_at: "2026-12-01T10:00:00Z" });

beforeEach(() => {
  collapseAll();
  db.crystals.push(own(WORK, "Работа"), own(HOME, "Дом"));
  db.placement[STATION] = WORK;
  rememberTarget(HOME);
});
afterEach(() => {
  resetQueue();
  rememberCrystal(null);
  rememberTarget(null);
  localStorage.clear();
});

test("N in the list of a folder writes into its crystal, the place of thoughts stays", async () => {
  const { router, folder } = await folderOfWork();
  await userEvent.click(folder);
  await waitFor(() => expect(router.state.location.search).toMatchObject({ crystal: WORK }));
  await userEvent.keyboard("n");
  expect(await written()).toBe(WORK);
  expect(localStorage.getItem("amemo.crystal.target")).toBe(HOME);
});

test("N where a crystal is only looked at writes where the field says, and the editor names it", async () => {
  const { router } = await folderOfWork();
  await userEvent.click(await screen.findByRole("link", { name: /^Работа 1$/ }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ crystal: WORK }));
  await userEvent.keyboard("n");
  const crumbs = within(await screen.findByRole("navigation", { name: "Куда ляжет новая заметка" }));
  expect(crumbs.getByText("Дом")).toBeVisible();
  expect(await written()).toBe(HOME);
});

test("the menu of a folder writes into the crystal of its branch, the crumb leads there too", async () => {
  const { folder } = await folderOfWork();
  fireEvent.contextMenu(folder);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Новая запись" }));
  const note = within(await screen.findByRole("article", { name: "Новая запись" }));
  expect(note.getByRole("link", { name: "Проекты" })).toHaveAttribute(
    "href",
    expect.stringContaining(`crystal=${WORK}`),
  );
  expect(await written()).toBe(WORK);
});

/** N on the page of the sensor, a record of this crystal; the crumbs of the editor. */
async function besideSensor(home: string) {
  const { router } = await folderOfWork();
  db.placement[SENSOR] = home;
  await act(() => router.navigate({ to: "/atom/$ref", params: { ref: SENSOR } }));
  await userEvent.keyboard("n");
  const crumbs = await screen.findByRole("navigation", { name: "Куда ляжет новая заметка" });
  return { router, crumbs: within(crumbs) };
}

test.each([
  ["goes into the crystal of that record", WORK, "Работа", WORK],
  ["stays among the own ones when that crystal is only read", TEAM, "Дом", HOME],
])("a record begun at another one %s", async (_name, home, named, goes) => {
  connectTeam({ role: "reader" });
  const { crumbs } = await besideSensor(home);
  expect(await crumbs.findByText(named)).toBeVisible();
  expect(await written()).toBe(goes);
});

test("the form of a deviation opens for the crystal the editor names", async () => {
  const [form] = db.templates;
  if (!form) throw new Error("no sample forms");
  db.templates.push({ ...form, code: "deviation", label: { ru: "отклонение", en: "deviation" } });
  const { router, crumbs } = await besideSensor(WORK);
  expect(await crumbs.findByText("Работа")).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Вид: Заметка. Сменить" }));
  await userEvent.click(await screen.findByRole("button", { name: "Отклонение" }));
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ kind: "deviation", about: SENSOR, crystal: WORK }),
  );
});
