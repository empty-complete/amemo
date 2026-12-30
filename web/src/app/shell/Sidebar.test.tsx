import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { onTestFinished } from "vitest";
import { openedJob, ownerKey, readyAnswer } from "../../features/chat/results";
import { settingsWindow } from "../../features/settings/store";
import session from "../../mocks/fixtures/session.json";
import { needsMock } from "../../mocks/needs";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { Sidebar } from "./Sidebar";
import { sidebarStore } from "./sidebarRail";
import { TopBar } from "./TopBar";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sidebarStore.reload();
});

const column = () => within(screen.getByRole("navigation", { name: "Разделы" }));
const noop = () => {};

test.each([
  ["/", "Запись"],
  ["/?view=map", "Карта памяти"],
  ["/?f=object", "Карта памяти"],
  ["/?view=map&tag=метео", "Карта памяти"],
  ["/records", "Все записи"],
])("на %s текущий пункт — «%s»", async (path, current) => {
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, path);
  const nav = column();
  // a number may stand after the name
  const item = (name: string) => nav.getByRole("link", { name: new RegExp(`^${name}( \\d+)?$`) });
  expect(item(current)).toHaveAttribute("aria-current", "page");
  for (const other of ["Запись", "Карта памяти", "Все записи"].filter((n) => n !== current))
    expect(item(other)).not.toHaveAttribute("aria-current");
});

test("с карты «Запись» ведёт на главную одним переходом", async () => {
  const { router } = await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, "/?view=map&tag=метео");
  const capture = column().getByRole("link", { name: "Запись" });
  expect(capture).toHaveAttribute("href", "/");
  await userEvent.setup().click(capture);
  expect(router.state.location.pathname).toBe("/");
  expect(router.state.location.search).toEqual({});
});

test("one group counts as a single unanswered question", async () => {
  needsMock.show("import");
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  expect(await column().findByRole("link", { name: "Новое, Ждут ответа: 1" })).toBeInTheDocument();
});

test("the questions are asked for after the service knows whose window this is", async () => {
  const asked: string[] = [];
  let known = () => {};
  const wait = new Promise<void>((resolve) => {
    known = resolve;
  });
  needsMock.show("import");
  server.use(
    http.get("/api/v1/session", async () => {
      await wait;
      asked.push("session");
      return HttpResponse.json(session);
    }),
    http.get("*/api/v1/needs", () => {
      asked.push("needs");
    }),
  );
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  expect(asked).toEqual([]);
  known();
  expect(await column().findByRole("link", { name: "Новое, Ждут ответа: 1" })).toBeInTheDocument();
  expect(asked.slice(0, 2)).toEqual(["session", "needs"]);
});

/** Как оболочка: кнопка колонки открывает и закрывает панель хранителя. */
function KeeperHarness({ onChat }: { onChat: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Sidebar
      chatOpen={open}
      onChat={() => {
        onChat();
        setOpen((v) => !v);
      }}
    />
  );
}

test("«Каталист» — кнопка колонки с состоянием панели", async () => {
  const user = userEvent.setup();
  const onChat = vi.fn();
  await renderWithApp(<KeeperHarness onChat={onChat} />);
  const keeper = column().getByRole("button", { name: "Каталист" });
  expect(keeper).toHaveAttribute("aria-expanded", "false");
  expect(keeper).not.toHaveAttribute("aria-controls");
  await user.click(keeper);
  expect(onChat).toHaveBeenCalledTimes(1);
  expect(keeper).toHaveAttribute("aria-expanded", "true");
  expect(keeper).toHaveAttribute("aria-controls", "agent-chat-panel");
  await user.click(keeper);
  expect(keeper).toHaveAttribute("aria-expanded", "false");
});

test("an answer that came while nobody looked is a circle at his name until it is seen", async () => {
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  const nav = column();
  const owner = ownerKey(session.base, session.agent);
  act(() => readyAnswer(owner, { id: "q", thread: "t", title: "Сколько датчиков?" }));
  expect(await nav.findByRole("status", { name: "Новые итоги и решения: 1" })).toBeInTheDocument();
  const keeper = nav.getByRole("button", { name: "Каталист" });
  expect(keeper.querySelector(".cr")).toHaveAttribute("data-dot", "new");
  act(() => openedJob("q"));
  expect(nav.queryByRole("status", { name: /Новые итоги/ })).toBeNull();
  expect(keeper.querySelector(".cr")).not.toHaveAttribute("data-dot");
});

test("в колонке нет пункта «Папки» и нет второй навигации", async () => {
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  expect(screen.getAllByRole("navigation")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Папки" })).toBeNull();
  expect(column().getByRole("region", { name: "Библиотека" })).toBeInTheDocument();
});

/** The frame: the button that folds the column stands in the head. */
const frame = (
  <>
    <TopBar />
    <Sidebar chatOpen={false} onChat={noop} />
  </>
);

test("свёрнутая колонка сохраняет имена пунктов, подсказки и положение после новой отрисовки", async () => {
  const user = userEvent.setup();
  const first = await renderWithApp(frame);
  const nav = screen.getByRole("navigation", { name: "Разделы" });
  // the names stand there: a hint would only repeat them
  expect(column().getByRole("link", { name: "Запись" })).toHaveAttribute("data-tip", "");
  const collapse = screen.getByRole("button", { name: "Свернуть панель" });
  expect(collapse).toHaveAttribute("aria-expanded", "true");
  await user.click(collapse);
  expect(nav).toHaveAttribute("data-rail");
  expect(screen.getByRole("button", { name: "Развернуть панель" })).toHaveAttribute("aria-expanded", "false");
  for (const name of ["Запись", "Карта памяти", "Библиотека"])
    expect(column().getByRole("link", { name })).toHaveAttribute("data-tip", name);
  expect(column().getByRole("button", { name: "Каталист" })).toHaveAttribute("data-tip", "Каталист");
  expect(localStorage.getItem("amemo.sidebar.rail")).toBe("1");
  first.unmount();
  await renderWithApp(frame, "/records");
  expect(screen.getByRole("navigation", { name: "Разделы" })).toHaveAttribute("data-rail");
});

/** A window of so many px, with the letters of the system as they are. */
function resize(width: number, height = 768) {
  act(() => {
    window.innerWidth = width;
    window.innerHeight = height;
    window.dispatchEvent(new Event("resize"));
  });
}

test("in a narrower window the same button lays the column over the page; Esc and a page put it away", async () => {
  onTestFinished(() => resize(1024));
  const user = userEvent.setup();
  await renderWithApp(frame);
  resize(900);
  const nav = screen.getByRole("navigation", { name: "Разделы" });
  expect(document.documentElement).toHaveAttribute("data-w", "mid");
  expect(nav).not.toHaveAttribute("data-open");
  const head = within(screen.getByRole("banner"));
  expect(head.getByRole("button", { name: "Найти" })).toBeInTheDocument();
  await user.click(head.getByRole("button", { name: "Развернуть панель" }));
  expect(nav).toHaveAttribute("data-open");
  expect(nav).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(nav).not.toHaveAttribute("data-open");
  expect(head.getByRole("button", { name: "Развернуть панель" })).toHaveFocus();
  await user.click(head.getByRole("button", { name: "Развернуть панель" }));
  // whose records are shown is no page: the column stays
  await user.click(column().getByRole("button", { name: "Чьи записи: Все" }));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Я" }));
  await user.click(screen.getByRole("menuitemcheckbox", { name: "Все" }));
  await user.keyboard("{Escape}");
  expect(nav).toHaveAttribute("data-open");
  await user.click(await column().findByRole("link", { name: /^Все записи/ }));
  expect(nav).not.toHaveAttribute("data-open");
  // a phone: the tone of the pages stands at the end of the column
  resize(400);
  expect(document.documentElement).toHaveAttribute("data-w", "slim");
  await user.click(head.getByRole("button", { name: "Развернуть панель" }));
  fireEvent.contextMenu(await column().findByRole("link", { name: "Архив 1" }));
  expect(await screen.findByRole("menuitem", { name: "Список литературы" })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Открыть в новой вкладке" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("switch", { name: "Тёмная тема" })).toBeInTheDocument();
});

test("the width is counted in letters: larger ones make the same window narrower and lower", () => {
  const root = document.documentElement;
  onTestFinished(() => {
    root.style.fontSize = "";
    resize(1024);
  });
  resize(1024);
  expect(root).toHaveAttribute("data-w", "wide");
  expect(root).not.toHaveAttribute("data-low");
  root.style.fontSize = "20px";
  resize(1024);
  expect(root).toHaveAttribute("data-w", "mid");
  expect(root).toHaveAttribute("data-low");
});

test("строка с именем открывает настройки", async () => {
  const open = vi.spyOn(settingsWindow, "open");
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  await userEvent.setup().click(column().getByRole("button", { name: /Профиль$/ }));
  // no place is named: «Профиль» beside the menu, on a phone the list of places
  expect(open).toHaveBeenCalledWith();
});

test("the menu «…» of a browser: no zoom, no tabs and no way out; a reader of a team server gets less", async () => {
  const user = userEvent.setup();
  const names = async () => {
    await user.click(screen.getByRole("button", { name: "Меню" }));
    const items = (await screen.findByRole("menu", { name: "Меню" })).querySelectorAll(".fmenu__name");
    return [...items].map((item) => item.textContent);
  };
  const own = await renderWithApp(<TopBar />);
  await waitFor(() => expect(own.client.getQueryData(["updates"])).toBeDefined());
  expect(await names()).toEqual([
    "Новая запись",
    "Тёмная тема",
    "Настройки",
    "Сочетания клавиш",
    "Обновления",
  ]);
  own.unmount();
  const none = { type: "about:blank", title: "Not found", status: 404 };
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, role: "reader", off: ["write"] })),
    http.get("/api/v1/updates", () =>
      HttpResponse.json(none, { status: 404, headers: { "content-type": "application/problem+json" } }),
    ),
  );
  const theirs = await renderWithApp(<TopBar />);
  await waitFor(() => expect(theirs.client.getQueryData(["session"])).toBeDefined());
  expect(await names()).toEqual(["Тёмная тема", "Настройки", "Сочетания клавиш"]);
});

test("Ctrl+B folds the column, but not under the hand that writes; G and N lead to «Новое»", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(
    <>
      {frame}
      <textarea aria-label="Текст" />
    </>,
  );
  const nav = screen.getByRole("navigation", { name: "Разделы" });
  const text = screen.getByRole("textbox", { name: "Текст" });
  await user.click(text);
  expect(fireEvent.keyDown(text, { code: "KeyB", ctrlKey: true })).toBe(true);
  expect(nav).not.toHaveAttribute("data-rail");
  act(() => text.blur());
  expect(fireEvent.keyDown(document.body, { code: "KeyB", ctrlKey: true })).toBe(false);
  expect(nav).toHaveAttribute("data-rail");
  fireEvent.keyDown(document.body, { code: "KeyG" });
  fireEvent.keyDown(document.body, { code: "KeyN" });
  await waitFor(() => expect(router.state.location.pathname).toBe("/news"));
});
