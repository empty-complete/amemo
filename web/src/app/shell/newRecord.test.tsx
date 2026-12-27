// A new record begun at a folder of one crystal goes into that crystal: the remembered one may be a cloud
// crystal, and the full editor does not name where it writes.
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
import { rememberCrystal } from "../../features/crystals/choice";
import { NewRecord } from "../../features/write/NewRecord";
import { flushAll, resetQueue } from "../../features/write/submitQueue";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { Route as newRoute } from "../../routes/new";
import { collapseAll } from "./folderTree";
import { Library } from "./Library";
import { TopBar } from "./TopBar";

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const REMEMBERED = "0193b7c2-0000-7000-8000-00000000c002";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";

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

/** The window with the folder of «Работа» in its tree, while the other crystal is the remembered one. */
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
  await userEvent.click(note.getByRole("button", { name: "Записать" }));
  await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
  act(flushAll);
  await waitFor(() => expect(sent).toHaveLength(1));
  return sent[0]?.crystal;
}

const own = (id: string, name: string) => ({ id, name, main: false, created_at: "2026-12-01T10:00:00Z" });

beforeEach(() => {
  collapseAll();
  db.crystals.push(own(WORK, "Работа"), own(REMEMBERED, "Дом"));
  db.placement[STATION] = WORK;
  rememberCrystal(REMEMBERED);
});
afterEach(() => {
  resetQueue();
  rememberCrystal(null);
  localStorage.clear();
});

test("N in the list of a folder writes into its crystal, the remembered one stays", async () => {
  const { router, folder } = await folderOfWork();
  await userEvent.click(folder);
  await waitFor(() => expect(router.state.location.search).toMatchObject({ crystal: WORK }));
  await userEvent.keyboard("n");
  expect(await written()).toBe(WORK);
  expect(localStorage.getItem("amemo.crystal")).toBe(REMEMBERED);
});

test("the menu of a folder writes into the crystal of its branch, the crumb leads there too", async () => {
  const { folder } = await folderOfWork();
  fireEvent.contextMenu(folder);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Новая заметка" }));
  const note = within(await screen.findByRole("article", { name: "Новая запись" }));
  expect(note.getByRole("link", { name: "Проекты" })).toHaveAttribute(
    "href",
    expect.stringContaining(`crystal=${WORK}`),
  );
  expect(await written()).toBe(WORK);
});
