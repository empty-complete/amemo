// The presses that mean «beside», on plain links of any page; jsdom is no shell, so the mark of the program is given.
import { createMemoryHistory } from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { watchLinks } from "./openBeside";
import { pageOf, tabs } from "./store";

vi.mock("../shell/WindowControls", async (original) => ({ ...(await original<object>()), inApp: true }));

const history = createMemoryHistory({ initialEntries: ["/ui/"] });
const link = (name: string) => screen.getByRole("link", { name });
/** false — the window does nothing of its own with this button. */
const middle = (el: Element) =>
  ["mousedown", "auxclick"].map((type) =>
    fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, button: 1 })),
  );
const row = () =>
  tabs.get().tabs.map((tab) => [pageOf(tab).href, tab.name, tab.mark, tab.id === tabs.get().front]);

let stop: (() => void) | undefined;
beforeEach(() => {
  localStorage.clear();
  tabs.start("/ui/");
  stop = watchLinks(history);
});
afterEach(() => stop?.());

test("Ctrl and the middle button open behind this page, Ctrl+Shift in front; nothing is opened twice", () => {
  render(
    <>
      <a href="/ui/atom/atm:1" data-mark="thing">
        <small>Проект</small> <span className="ttl">Мачта</span>
      </a>
      <a href="/ui/news">
        <span data-name>Новое</span> <small>3</small>
      </a>
      <a href="/ui/records?folder=north" data-title="Север">
        Ещё 12
      </a>
      <a href="/ui/records?tag=wind">#wind</a>
    </>,
  );
  const home = ["/ui/", undefined, undefined];
  const mast = ["/ui/atom/atm:1", "Мачта", "thing"];
  const news = ["/ui/news", "Новое", "bell"];
  const north = ["/ui/records?folder=north", "Север", "folder"];
  expect(fireEvent.click(link("Проект Мачта"), { ctrlKey: true })).toBe(false);
  expect(middle(link("Новое 3"))).toEqual([false, false]);
  expect(middle(link("Новое 3"))).toEqual([false, false]);
  middle(link("Ещё 12"));
  expect(row()).toEqual([
    [...home, true],
    [...mast, false],
    [...news, false],
    [...north, false],
  ]);
  fireEvent.click(link("#wind"), { ctrlKey: true, shiftKey: true });
  expect(row()).toEqual([
    [...home, false],
    ["/ui/records?tag=wind", "#wind", "tag", true],
    [...mast, false],
    [...news, false],
    [...north, false],
  ]);
});

test("Shift goes there in this tab; a file, the web and a press that a row took for itself are left alone", () => {
  render(
    <>
      <a href="/ui/news">Новое</a>
      <a href="https://example.org/">Сайт</a>
      <a href="/ui/report.pdf" download>
        Файл
      </a>
      <a href="/ui/drafts" onClick={(e) => e.preventDefault()}>
        Черновики
      </a>
    </>,
  );
  expect(fireEvent.click(link("Новое"), { shiftKey: true })).toBe(false);
  expect(history.location.pathname).toBe("/ui/news");
  expect(middle(link("Сайт"))).toEqual([true, true]);
  expect(middle(link("Файл"))).toEqual([true, true]);
  fireEvent.click(link("Черновики"), { ctrlKey: true });
  expect(row()).toHaveLength(1);
});
