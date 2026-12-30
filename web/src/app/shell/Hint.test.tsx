import { act, fireEvent, render, screen } from "@testing-library/react";
import { Hints } from "./Hint";

const plate = () => document.querySelector(".frametip");
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("a hint comes after a moment of rest, goes with a press and never comes for a finger", () => {
  render(
    <>
      <button type="button" data-tip="Свернуть панель">
        a
      </button>
      <Hints />
    </>,
  );
  const button = screen.getByRole("button");
  fireEvent.pointerOver(button, { pointerType: "touch" });
  wait(1000);
  expect(plate()).toBeNull();
  fireEvent.pointerOver(button, { pointerType: "mouse" });
  wait(399);
  expect(plate()).toBeNull();
  wait(1);
  expect(plate()).toHaveTextContent("Свернуть панель");
  fireEvent.pointerDown(button);
  expect(plate()).toBeNull();
});

test("after a press the hint waits for the pointer to leave the button and come back", () => {
  render(
    <>
      <button type="button" data-tip="Меню">
        <span>⋯</span>
      </button>
      <Hints />
    </>,
  );
  const button = screen.getByRole("button");
  const icon = screen.getByText("⋯");
  fireEvent.pointerOver(button, { pointerType: "mouse" });
  wait(400);
  expect(plate()).toHaveTextContent("Меню");
  fireEvent.pointerDown(button);
  fireEvent.focusOut(button);
  fireEvent.pointerOver(icon, { pointerType: "mouse" });
  wait(400);
  expect(plate()).toBeNull();
  fireEvent.pointerOver(document.body, { pointerType: "mouse" });
  fireEvent.pointerOver(icon, { pointerType: "mouse" });
  wait(400);
  expect(plate()).toHaveTextContent("Меню");
});

test("one plate follows keyboard focus to a clipped name in a list and leaves with focus", () => {
  render(
    <>
      {Array.from({ length: 200 }, (_, id) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed sample rows
        <button key={id} type="button">
          <span data-tip="">Short</span>
          <span data-tip="">Name {id}</span>
        </button>
      ))}
      <Hints />
    </>,
  );
  const name = screen.getByText("Name 75");
  Object.defineProperty(name, "scrollHeight", { value: 80 });
  const button = name.closest("button") as HTMLElement;
  fireEvent.focusIn(button);
  wait(400);
  expect(document.querySelectorAll(".frametip")).toHaveLength(1);
  expect(plate()).toHaveTextContent("Name 75");
  fireEvent.focusOut(button);
  expect(plate()).toBeNull();
  fireEvent.pointerDown(button, { pointerType: "touch" });
  fireEvent.focusIn(button);
  fireEvent.pointerOver(screen.getByText("Name 75"), { pointerType: "mouse" });
  wait(400);
  expect(plate()).toBeNull();
  fireEvent.pointerMove(name, { pointerType: "mouse" });
  wait(400);
  expect(plate()).toHaveTextContent("Name 75");
});

test("a stationary mouse keeps the citation hint until a move chooses another target", () => {
  render(
    <div className="news-page">
      <div className="need" data-cited="">
        <button type="button" className="news-cite" data-tip="Source">
          Cite
        </button>
        <button type="button" data-tip="Another hint">
          Other
        </button>
      </div>
      <Hints />
    </div>,
  );
  const cite = screen.getByText("Cite");
  const other = screen.getByText("Other");
  const mouse = { pointerType: "mouse", clientX: 10, clientY: 20 };
  fireEvent.pointerMove(document.body, mouse);
  act(() => cite.focus());
  wait(0);
  expect(plate()).toHaveTextContent("Source");
  fireEvent.scroll(document);
  fireEvent.pointerOver(other, mouse);
  fireEvent.pointerMove(other, mouse);
  wait(500);
  expect(plate()).toHaveTextContent("Source");
  fireEvent.pointerMove(other, { ...mouse, clientX: 11 });
  wait(300);
  fireEvent.pointerMove(other, { ...mouse, clientX: 12 });
  wait(199);
  expect(plate()).toBeNull();
  wait(1);
  expect(plate()).toHaveTextContent("Another hint");
  expect(cite).toHaveFocus();
  expect(plate()).toHaveAttribute("aria-hidden", "true");
});

test("the full date stands above the version row for a pointer and a keyboard", () => {
  render(
    <div className="vs">
      <button type="button" className="vs__row">
        <time data-tip="December 26, 14:05">Dec 26</time>
        <span>34acdef</span>
      </button>
      <Hints />
    </div>,
  );
  const row = screen.getByRole("button");
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 100, 320, 56));
  fireEvent.pointerOver(screen.getByText("Dec 26"), { pointerType: "mouse" });
  wait(400);
  expect(plate()).toHaveStyle({ top: "92px" });
  fireEvent.pointerOver(document.body, { pointerType: "mouse" });
  fireEvent.focusIn(row);
  wait(400);
  expect(plate()).toHaveTextContent("December 26, 14:05");
  expect(plate()).toHaveStyle({ top: "92px" });
});

test("a name that stands there already is told only when it is cut", () => {
  render(
    <>
      <span data-tip="">Короткое</span>
      <span data-tip="">Длинное название папки</span>
      <Hints />
    </>,
  );
  const long = screen.getByText("Длинное название папки");
  Object.defineProperty(long, "scrollWidth", { value: 300 });
  fireEvent.pointerOver(screen.getByText("Короткое"), { pointerType: "mouse" });
  wait(1000);
  expect(plate()).toBeNull();
  fireEvent.pointerOver(long, { pointerType: "mouse" });
  wait(1000);
  expect(plate()).toHaveTextContent("Длинное название папки");
});
