import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { settingsWindow } from "../../features/settings/store";
import { rightsMock } from "../../mocks/rights";
import { renderWithApp } from "../../test/render";
import { Sidebar } from "./Sidebar";
import { sidebarStore } from "./sidebarRail";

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
  ["/?view=map&f=work", "Карта памяти"],
  ["/records", "Все записи"],
])("на %s текущий пункт — «%s»", async (path, current) => {
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, path);
  const nav = column();
  expect(nav.getByRole("link", { name: current })).toHaveAttribute("aria-current", "page");
  for (const other of ["Запись", "Карта памяти", "Все записи"].filter((n) => n !== current))
    expect(nav.getByRole("link", { name: other })).not.toHaveAttribute("aria-current");
});

test("с карты «Запись» ведёт на главную одним переходом", async () => {
  const { router } = await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, "/?view=map&f=work");
  const capture = column().getByRole("link", { name: "Запись" });
  expect(capture).toHaveAttribute("href", "/");
  await userEvent.setup().click(capture);
  expect(router.state.location.pathname).toBe("/");
  expect(router.state.location.search).toEqual({});
});

test("the notice of the update counts as one unread piece of «Новое»", async () => {
  rightsMock.state.due = true;
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  expect(await column().findByRole("link", { name: "Новое, 1 непрочитанное" })).toBeInTheDocument();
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

test("в колонке нет пункта «Папки» и нет второй навигации", async () => {
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  expect(screen.getAllByRole("navigation")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Папки" })).toBeNull();
  expect(column().getByRole("region", { name: "Библиотека" })).toBeInTheDocument();
});

test("свёрнутая колонка сохраняет имена пунктов, подсказки и положение после новой отрисовки", async () => {
  const user = userEvent.setup();
  const first = await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  const nav = screen.getByRole("navigation", { name: "Разделы" });
  const collapse = column().getByRole("button", { name: "Свернуть колонку" });
  expect(collapse).toHaveAttribute("aria-expanded", "true");
  await user.click(collapse);
  expect(nav).toHaveAttribute("data-rail");
  expect(column().getByRole("button", { name: "Развернуть колонку" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  for (const name of ["Запись", "Карта памяти", "Библиотека"])
    expect(column().getByRole("link", { name })).toHaveAttribute("data-tip", name);
  expect(column().getByRole("button", { name: "Каталист" })).toHaveAttribute("data-tip", "Каталист");
  expect(localStorage.getItem("amemo.sidebar.rail")).toBe("1");
  first.unmount();
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />, "/records");
  expect(screen.getByRole("navigation", { name: "Разделы" })).toHaveAttribute("data-rail");
});

test("строка с именем открывает настройки", async () => {
  const open = vi.spyOn(settingsWindow, "open");
  await renderWithApp(<Sidebar chatOpen={false} onChat={noop} />);
  await userEvent.setup().click(column().getByRole("button", { name: /Профиль$/ }));
  // no place is named: «Профиль» beside the menu, on a phone the list of places
  expect(open).toHaveBeenCalledWith();
});
