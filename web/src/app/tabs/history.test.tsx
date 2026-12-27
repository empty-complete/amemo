// The router on the history of the tabs: what the design of the tabs stands on (a kept step is drawn again when
// another tab comes to the front), and the browser, which keeps its own.
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  RouterProvider,
  useCanGoBack,
  useLocation,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { browserHistory, tabHistory } from "./history";
import { createTabs, pageOf } from "./store";

function Page() {
  const { pathname, state } = useLocation();
  const canGoBack = useCanGoBack();
  return (
    <>
      <h1>{pathname}</h1>
      <p>{(state as { note?: string }).note ?? "no note"}</p>
      <p>{canGoBack ? "has a way back" : "the first page"}</p>
    </>
  );
}

async function start(history: RouterHistory) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const routes = ["/", "/news", "/drafts", "/changes"].map((path) =>
    createRoute({ getParentRoute: () => root, path, component: Page }),
  );
  const router = createRouter({ routeTree: root.addChildren(routes), basepath: "/ui", history });
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading");
  return router;
}

const heading = (name: string) => screen.findByRole("heading", { name });
/** The window was opened at this address. */
const opened = (address: string) => window.history.replaceState(null, "", address);

beforeEach(() => {
  localStorage.clear();
  opened("/ui/");
});

test("another tab in front draws its page with its state and way back, the window keeps one entry", async () => {
  const before = window.history.length;
  const tabs = createTabs({ many: true, store: null });
  const router = await start(tabHistory(tabs));
  await act(() => router.history.push("/ui/news", { note: "from the list" }));
  expect(await screen.findByText("from the list")).toBeVisible();
  const first = tabs.get().front;
  const { id } = tabs.open("/ui/drafts");
  expect(screen.getByRole("heading")).toHaveTextContent("/news");

  await act(() => tabs.show(id));
  expect(await heading("/drafts")).toBeVisible();
  expect(screen.getByText("no note")).toBeVisible();
  expect(screen.getByText("the first page")).toBeVisible();
  expect(window.location.pathname).toBe("/ui/drafts");

  await act(() => tabs.show(first));
  expect(await heading("/news")).toBeVisible();
  expect(screen.getByText("from the list")).toBeVisible();
  expect(screen.getByText("has a way back")).toBeVisible();
  expect(window.history.state.__TSR_key).toBe(router.state.location.state.__TSR_key);

  await act(() => router.history.back());
  expect(await heading("/")).toBeVisible();
  expect(screen.getByText("the first page")).toBeVisible();
  await act(() => router.history.forward());
  expect(await heading("/news")).toBeVisible();
  expect(window.history.length).toBe(before);
});

test("a reload finds its page and the way back, a new start opens the last page", async () => {
  const tabs = createTabs({ many: true, store: localStorage });
  const router = await start(tabHistory(tabs));
  await act(() => router.history.push("/ui/news"));
  await act(() => router.history.push("/ui/drafts"));
  await heading("/drafts");
  tabs.flush();
  cleanup();

  const reloaded = createTabs({ many: true, store: localStorage });
  const again = await start(tabHistory(reloaded));
  expect(await heading("/drafts")).toBeVisible();
  expect(reloaded.get().tabs).toHaveLength(1);
  await act(() => again.history.back());
  expect(await heading("/news")).toBeVisible();
  reloaded.flush();
  cleanup();

  opened("/ui/#setup-lang=ru");
  const later = createTabs({ many: true, store: localStorage });
  await start(tabHistory(later));
  expect(await heading("/news")).toBeVisible();
  // the language of the setup is read after this (i18n.ts)
  expect(window.location.hash).toBe("#setup-lang=ru");
  expect(pageOf(later.front()).href).toBe("/ui/news");
});

test("an address from outside opens in front of the saved tabs", async () => {
  const tabs = createTabs({ many: true, store: localStorage });
  tabs.start("/ui/news");
  tabs.push("/ui/drafts");
  tabs.flush();
  opened("/ui/changes?from=mail");
  const later = createTabs({ many: true, store: localStorage });
  await start(tabHistory(later));
  expect(await heading("/changes")).toBeVisible();
  expect(later.get().tabs.map((tab) => pageOf(tab).href)).toEqual(["/ui/drafts", "/ui/changes?from=mail"]);
});

test("preloading a page makes no step", async () => {
  const tabs = createTabs({ many: true, store: null });
  const router = await start(tabHistory(tabs));
  const before = tabs.get();
  await act(() => router.preloadRoute({ to: "/news" } as never));
  expect(tabs.get()).toBe(before);
  expect(window.location.pathname).toBe("/ui/");
});

test("a browser keeps its own back button, the store follows it, also after a reload", async () => {
  const before = window.history.length;
  const tabs = createTabs({ many: false, store: sessionStorage });
  const history = browserHistory(tabs);
  const router = await start(history);
  await act(() => router.history.push("/ui/news"));
  await heading("/news");
  expect(window.history.length).toBe(before + 1);
  expect(tabs.open("/ui/drafts").made).toBe(false);
  tabs.keep(router.state.location.state.__TSR_key, { top: 120 });
  tabs.flush();
  cleanup();
  history.destroy();

  const reloaded = createTabs({ many: false, store: sessionStorage });
  const after = browserHistory(reloaded);
  await start(after);
  expect(pageOf(reloaded.front())).toMatchObject({ href: "/ui/news", top: 120 });
  window.history.back();
  expect(await heading("/")).toBeVisible();
  expect(reloaded.front().index).toBe(0);
  expect(reloaded.front().entries).toHaveLength(2);
  after.destroy();
  sessionStorage.clear();
});
