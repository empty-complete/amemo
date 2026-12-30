import { fireEvent } from "@testing-library/react";
import { watchHolds } from "./hold";

const finger = { pointerType: "touch", isPrimary: true, clientX: 40, clientY: 60 };
let row: HTMLElement;
let asked: MouseEvent[];
let pressed: number;
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "<nav><button>Архив</button></nav>";
  const box = document.querySelector("nav") as HTMLElement;
  row = document.querySelector("button") as HTMLElement;
  asked = [];
  pressed = 0;
  box.addEventListener("contextmenu", (e) => asked.push(e));
  row.addEventListener("click", () => pressed++);
  stop = watchHolds(box);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

test("a finger held on a row asks for its menu, and lifted it presses nothing", () => {
  fireEvent.pointerDown(row, finger);
  vi.advanceTimersByTime(499);
  expect(asked).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(asked.map((e) => [e.clientX, e.clientY])).toEqual([[40, 60]]);
  fireEvent.pointerUp(row, finger);
  fireEvent.click(row);
  expect(pressed).toBe(0);
  // the next short press is a press again
  fireEvent.pointerDown(row, finger);
  fireEvent.pointerUp(row, finger);
  fireEvent.click(row);
  expect(pressed).toBe(1);
});

test("a row that opens its menu by a button of its own has that press, and none of the lifted finger", () => {
  const dots = row.parentElement?.appendChild(document.createElement("button")) as HTMLElement;
  let opened = 0;
  dots.addEventListener("click", () => opened++);
  row.parentElement?.addEventListener("contextmenu", () => dots.click());
  fireEvent.pointerDown(row, finger);
  vi.advanceTimersByTime(500);
  expect(opened).toBe(1);
  fireEvent.pointerUp(row, finger);
  fireEvent.click(row);
  expect(pressed).toBe(0);
});

test.each<[string, () => void]>([
  ["scrolls", () => fireEvent.pointerMove(row, { ...finger, clientY: 80 })],
  ["is lifted", () => fireEvent.pointerUp(row, finger)],
  ["has had the menu of the system", () => fireEvent.contextMenu(row)],
])("no second menu for a finger that %s", (_what, then) => {
  fireEvent.pointerDown(row, finger);
  then();
  const before = asked.length;
  vi.advanceTimersByTime(1000);
  expect(asked).toHaveLength(before);
});
