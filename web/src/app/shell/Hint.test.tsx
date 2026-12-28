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
