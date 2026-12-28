// What a page finds again in the program: its words, its scroll, its own tab; and the gestures of going back.
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useMatch,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { watchPlays } from "../../test/played";
import { openHistory, watchBack } from "./history";
import { usePageMemory, useShownTab, watchPages } from "./memory";
import { usePageName } from "./names";
import { pageOf, tabs } from "./store";

vi.mock("../shell/WindowControls", async (original) => ({ ...(await original<object>()), inApp: true }));

function Page() {
  const [words, setWords] = usePageMemory("test.words", "");
  const pathname = useMatch({ strict: false, select: (match) => match.pathname });
  usePageName(pathname === "/news" ? "Новое" : undefined, "bell");
  return (
    <>
      <h1>{pathname}</h1>
      <input aria-label="Слова" value={words} onChange={(e) => setWords(e.target.value)} />
    </>
  );
}

/** A page whose text scrolls by itself, like that of a record. */
function Long() {
  return (
    <div className="rec__page" style={{ overflowY: "auto" }}>
      <h1>/long</h1>
    </div>
  );
}

function Shell() {
  return (
    <main id="main" style={{ overflowY: "auto" }}>
      <Outlet key={useShownTab()} />
    </main>
  );
}

/** The program with a pane that scrolls no further than its page is high; high sets that. */
async function start() {
  const root = createRootRoute({ component: Shell });
  const routes = ["/", "/news", "/drafts", "/atom/1"].map((path) =>
    createRoute({ getParentRoute: () => root, path, component: Page }),
  );
  const long = createRoute({ getParentRoute: () => root, path: "/long", component: Long });
  const router = createRouter({
    routeTree: root.addChildren([...routes, long]),
    basepath: "/ui",
    history: openHistory(),
  });
  watchPages(router);
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading");
  const main = screen.getByRole("main");
  let room = 1000;
  let top = 0;
  Object.defineProperties(main, {
    clientHeight: { get: () => 0 },
    scrollHeight: { get: () => room },
    scrollTop: {
      get: () => Math.min(top, room),
      set: (to: number) => {
        top = Math.min(to, room);
      },
    },
  });
  const high = (to: number) => {
    room = to;
    top = Math.min(top, room);
  };
  const arrived = async (name: string) => {
    await screen.findByRole("heading", { name });
    await waitFor(() => expect(router.state.status).toBe("idle"));
  };
  const go = async (href: string) => {
    await act(() => router.history.push(href));
    await arrived(href.slice(3));
  };
  const back = async (name: string) => {
    await act(() => router.history.back());
    await arrived(name);
  };
  return { router, main, high, go, back };
}

const words = () => screen.getByRole("textbox", { name: "Слова" });
const type = (value: string) => fireEvent.change(words(), { target: { value } });
const shown = (value: string) => waitFor(() => expect(words()).toHaveValue(value));

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/ui/");
});

test("the words of a page come back with it, a new visit begins without them", async () => {
  const { router, go, back } = await start();
  await go("/ui/news");
  type("ветер");
  // the page rewrites its own address: the same visit
  await act(() => router.history.replace("/ui/news?sort=name"));
  await waitFor(() => expect(router.state.location.search).toEqual({ sort: "name" }));
  await shown("ветер");
  await go("/ui/drafts");
  await shown("");
  await back("/news");
  await shown("ветер");
  await go("/ui/drafts");
  await go("/ui/news");
  await shown("");
});

test("two tabs with the same page do not share it", async () => {
  const { go } = await start();
  await go("/ui/news");
  type("ветер");
  const field = words();
  const first = tabs.get().front;
  await act(() => tabs.show(tabs.open("/ui/news?tab=2").id));
  await waitFor(() => expect(words()).not.toBe(field));
  await shown("");
  await act(() => tabs.show(first));
  await shown("ветер");
});

test("a new page begins at the top; ← finds its place as soon as the page is high enough", async () => {
  const { main, high, go, back } = await start();
  main.scrollTop = 300;
  await go("/ui/news");
  await waitFor(() => expect(main.scrollTop).toBe(0));
  high(0); // the page is still loading
  await back("/");
  expect(main.scrollTop).toBe(0);
  high(1000);
  await waitFor(() => expect(main.scrollTop).toBe(300));
});

test("a place that is still looked for gives way to the hand", async () => {
  const { main, high, go, back } = await start();
  main.scrollTop = 300;
  await go("/ui/news");
  high(0);
  await back("/");
  fireEvent.wheel(main);
  high(1000);
  main.scrollTop = 40;
  await go("/ui/drafts");
  await back("/");
  await waitFor(() => expect(main.scrollTop).toBe(40));
});

test("a record comes from the side it lies on, any other page rises; the first one just stands", async () => {
  const played = watchPlays();
  const { router, go, back } = await start();
  expect(played).toEqual([]);
  await go("/ui/news");
  await go("/ui/atom/1");
  await back("/news");
  const ways = ["0 8px", "14px 0", "-14px 0"];
  await waitFor(() => expect(played.map((p) => p.from.translate)).toEqual(ways));
  // the page rewrites its own address
  await act(() => router.history.replace("/ui/news?sort=name"));
  await waitFor(() => expect(router.state.location.search).toEqual({ sort: "name" }));
  expect(played).toHaveLength(3);
});

test("the map comes by its opacity alone, also at the address of the field before it", async () => {
  const played = watchPlays();
  const { router, main } = await start();
  // the page of the map in place of the one with the field
  const map = document.createElement("div");
  map.innerHTML = '<div class="home"></div>';
  main.prepend(map);
  await act(() => router.history.push("/ui/?view=map"));
  await waitFor(() => expect(played.map((p) => [p.el, p.from])).toEqual([[map, { opacity: 0 }]]));
});

test("closing the window keeps the scroll of the open page", async () => {
  const { main, go } = await start();
  await go("/ui/news");
  await waitFor(() => expect(main.scrollTop).toBe(0));
  main.scrollTop = 120;
  fireEvent(window, new Event("pagehide"));
  expect(JSON.parse(localStorage.getItem("amemo.tabs") ?? "").people[0].tabs[0].entries[1].top).toBe(120);
});

test("the keys go on from the page that came: from its heading, or from where they stood in it", async () => {
  const { go } = await start();
  await go("/ui/news");
  words().focus();
  const first = tabs.get().front;
  await act(() => tabs.show(tabs.open("/ui/drafts").id));
  await waitFor(() => expect(screen.getByRole("heading", { name: "/drafts" })).toHaveFocus());
  await act(() => tabs.show(first));
  await waitFor(() => expect(words()).toHaveFocus());
  expect(screen.getByRole("heading")).toHaveTextContent("/news");
  // what lies over the page keeps the focus
  const over = document.body.appendChild(document.createElement("div"));
  over.className = "modal-overlay";
  onTestFinished(() => over.remove());
  await act(() => tabs.show(tabs.open("/ui/drafts").id));
  await screen.findByRole("heading", { name: "/drafts" });
  expect(document.body).toHaveFocus();
});

test("a page names its tab and the window", async () => {
  const { go } = await start();
  await go("/ui/news");
  await waitFor(() => expect(tabs.front()).toMatchObject({ name: "Новое", mark: "bell" }));
  expect(document.title).toBe("Новое · amemo");
  await go("/ui/drafts");
  await waitFor(() => expect(document.title).toBe("amemo"));
});

test("Alt+← and the side buttons of the mouse walk the tab, not the window", async () => {
  const { router, go } = await start();
  const stop = watchBack(router.history);
  await go("/ui/news");
  // false: the window does nothing of its own
  expect(fireEvent.keyDown(document.body, { key: "ArrowLeft", altKey: true })).toBe(false);
  await screen.findByRole("heading", { name: "/" });
  fireEvent.mouseUp(document.body, { button: 4 });
  await screen.findByRole("heading", { name: "/news" });
  // the page under a window stays where it is
  const over = document.body.appendChild(document.createElement("div"));
  over.className = "modal-overlay";
  expect(fireEvent.mouseUp(document.body, { button: 3 })).toBe(false);
  // also when that window keeps its keys to itself, as the quick note does
  over.addEventListener("keydown", (event) => event.stopPropagation());
  expect(fireEvent.keyDown(over, { key: "ArrowLeft", altKey: true })).toBe(false);
  over.remove();
  expect(pageOf(tabs.front()).href).toBe("/ui/news");
  fireEvent.mouseUp(document.body, { button: 3 });
  await screen.findByRole("heading", { name: "/" });
  expect(pageOf(tabs.front()).href).toBe("/ui/");
  stop?.();
});

test("a page whose text scrolls by itself gets its place back too", async () => {
  const { go, back } = await start();
  const text = () => document.querySelector(".rec__page") as HTMLElement;
  await go("/ui/long");
  text().scrollTop = 420;
  await go("/ui/news");
  await back("/long");
  await waitFor(() => expect(text().scrollTop).toBe(420));
});
