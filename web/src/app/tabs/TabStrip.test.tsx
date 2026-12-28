// The strip of tabs and the button that stands for it in a narrower window; jsdom is no shell, so the mark of the
// program is given here.
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ownDraftKey } from "../../features/write/drafts";
import { findWindow, useFindWindow } from "../shell/find";
import { tabs } from "./store";
import { TabStrip } from "./TabStrip";
import { tellTroubled } from "./troubled";

vi.mock("../shell/WindowControls", async (original) => ({ ...(await original<object>()), inApp: true }));

/** Names of the tabs in their order; the one in front is marked. */
const row = () =>
  screen
    .getAllByRole("tab")
    .map((el) => `${el.getAttribute("aria-label")}${el.getAttribute("aria-selected") === "true" ? "*" : ""}`);
const tab = (name: string) => screen.getByRole("tab", { name });
const middle = (el: Element) => fireEvent(el, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
/** A window of so many px, with the letters of the system as they are. */
const resize = (width: number) =>
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });

beforeEach(() => {
  localStorage.clear();
  tabs.start("/ui/");
  tabs.tell(tabs.front().entries[0]?.state.__TSR_key, "Запись", "note");
});
afterEach(() => act(findWindow.close));

/** «Запись» in front, two more behind it. */
function three() {
  tabs.open("/ui/news", { name: "Новое", mark: "bell" });
  tabs.open("/ui/records", { name: "Все записи", mark: "stack" });
  return render(<TabStrip />);
}

test("the strip is one stop of Tab: arrows walk it, Enter opens", async () => {
  const user = userEvent.setup();
  three();
  expect(screen.getByRole("tablist", { name: "Вкладки" })).toBeVisible();
  expect(row()).toEqual(["Запись*", "Новое", "Все записи"]);
  await user.tab();
  expect(tab("Запись")).toHaveFocus();
  expect(tab("Запись")).toHaveAccessibleDescription("Delete закрывает");
  await user.keyboard("{ArrowRight}");
  expect(tab("Новое")).toHaveFocus();
  expect(row()).toEqual(["Запись*", "Новое", "Все записи"]);
  await user.keyboard("{End}{ArrowRight}{ArrowLeft}{Enter}");
  expect(row()).toEqual(["Запись", "Новое", "Все записи*"]);
  await user.tab();
  expect(screen.getByRole("button", { name: "Новая вкладка" })).toHaveFocus();
});

test("×, the middle button and Delete close without a question; «Запись» alone has nothing to close", async () => {
  const user = userEvent.setup();
  three();
  tab("Новое").focus();
  await user.keyboard("{Delete}");
  expect(row()).toEqual(["Запись*", "Все записи"]);
  expect(tab("Все записи")).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("Закрыто: Новое");
  middle(tab("Все записи"));
  expect(row()).toEqual(["Запись*"]);
  const cross = () => tab("Запись").querySelector(".ftab__x");
  expect(cross()).toBeNull();
  await user.keyboard("{Delete}");
  middle(tab("Запись"));
  expect(row()).toEqual(["Запись*"]);

  act(() => {
    tabs.reopen();
  });
  expect(row()).toEqual(["Запись", "Все записи*"]);
  await user.click(cross() as Element);
  expect(row()).toEqual(["Все записи*"]);
});

test("the tab of a page whose text waits for the person has the round «!», and says it to a reader", () => {
  onTestFinished(() => tellTroubled([]));
  tabs.open("/ui/atom/atm%3A7", { name: "Мачта", mark: "text" });
  tabs.open("/ui/new?draft=1a2b", { name: "Обход", mark: "note" });
  render(<TabStrip />);
  const marked = () => row().filter((name) => tab(name.replace("*", "")).querySelector(".ftab__bad"));
  expect(marked()).toEqual([]);
  act(() => tellTroubled(["atm:7", ownDraftKey("1a2b")]));
  expect(marked()).toEqual(["Мачта", "Обход"]);
  expect(tab("Мачта")).toHaveAccessibleDescription("Ваш текст не сохранён. Delete закрывает");
});

test("the next tab comes under the pointer after ×, until it leaves the strip", async () => {
  const user = userEvent.setup();
  three();
  const place = (name: string) => tab(name).style.translate;
  const at = place("Новое");
  await user.click(tab("Новое").querySelector(".ftab__x") as Element);
  expect(place("Все записи")).toBe(at);
});

test("«+» asks what to open: an empty tab never exists", async () => {
  const user = userEvent.setup();
  render(<TabStrip />);
  const asked = renderHook(useFindWindow);
  await user.click(screen.getByRole("button", { name: "Новая вкладка" }));
  expect(asked.result.current).toMatchObject({ tab: true });
  expect(row()).toEqual(["Запись*"]);
});

test("in a narrower window one button names the page and holds the list of all tabs", async () => {
  onTestFinished(() => resize(1024));
  const user = userEvent.setup();
  three();
  resize(800);
  expect(screen.queryByRole("tablist")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Запись, вкладок: 3" }));
  const list = within(await screen.findByRole("menu", { name: "Вкладки" }));
  expect(list.getByRole("menuitemradio", { name: "Запись", checked: true })).toBeVisible();
  // a row closes and the list stays, also with the front tab
  await user.keyboard("{ArrowDown}{Delete}");
  expect(list.getAllByRole("menuitemradio").map((item) => item.textContent?.trim())).toEqual([
    "Новое",
    "Все записи",
  ]);
  expect(list.getByRole("menuitem", { name: "Вернуть вкладку" })).toBeVisible();
  await user.click(list.getByRole("menuitemradio", { name: "Все записи" }));
  expect(screen.getByRole("button", { name: "Все записи, вкладок: 2" })).toBeVisible();
  // a phone with one page has nothing to choose from
  resize(400);
  expect(screen.getByRole("button", { name: "Все записи, вкладок: 2" })).toHaveTextContent("2");
  act(() => tabs.close(tabs.get().front));
  expect(screen.queryByRole("button")).toBeNull();
});
