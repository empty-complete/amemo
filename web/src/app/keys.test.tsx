// The keys of the tabs, in the program alone: jsdom is no shell, so the mark of the program is given here.
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { onTestFinished } from "vitest";
import { placeStore } from "../features/write/place";
import { renderWithApp } from "../test/render";
import { bindVoice, useHotkeys } from "./keys";
import { findWindow, useFindWindow } from "./shell/find";
import { tabs } from "./tabs/store";

vi.mock("./shell/WindowControls", async (original) => ({ ...(await original<object>()), inApp: true }));

let redraw = () => {};
function Frame() {
  const [, again] = useState(0);
  redraw = () => again((n) => n + 1);
  useHotkeys({ focusSearch: findWindow.open });
  return null;
}

let app: Awaited<ReturnType<typeof renderWithApp>>;
/** true — the page has kept the key from the window. */
const press = (code: string, more: KeyboardEventInit = {}) =>
  !fireEvent.keyDown(window, { code, ctrlKey: true, ...more });
/** What lies over the page until the end of the test. */
const cover = (html: string) => {
  const over = document.body.appendChild(document.createElement("div"));
  over.innerHTML = html;
  onTestFinished(() => over.remove());
  return over;
};
const row = () => tabs.get().tabs.map((tab) => `${tab.name}${tab.id === tabs.get().front ? "*" : ""}`);

beforeEach(async () => {
  localStorage.clear();
  tabs.start("/ui/");
  tabs.tell(tabs.front().entries[0]?.state.__TSR_key, "Запись");
  tabs.open("/ui/news", { name: "Новое" });
  tabs.open("/ui/records", { name: "Все записи" });
  app = await renderWithApp(<Frame />);
});

test("Ctrl with Tab, Page Down and a number walk the tabs; a key held down walks once", () => {
  expect(press("Tab")).toBe(true);
  expect(row()).toEqual(["Запись", "Новое*", "Все записи"]);
  expect(press("Tab", { repeat: true })).toBe(true);
  expect(row()).toEqual(["Запись", "Новое*", "Все записи"]);
  press("Tab", { shiftKey: true });
  press("Tab", { shiftKey: true });
  expect(row()).toEqual(["Запись", "Новое", "Все записи*"]);
  press("PageDown");
  expect(row()).toEqual(["Запись*", "Новое", "Все записи"]);
  press("Digit2");
  expect(row()).toEqual(["Запись", "Новое*", "Все записи"]);
  expect(press("Digit7")).toBe(true);
  expect(row()).toEqual(["Запись", "Новое*", "Все записи"]);
  press("Digit9");
  expect(row()).toEqual(["Запись", "Новое", "Все записи*"]);
});

test("G and a letter open a page, also when the head is drawn anew between them", async () => {
  fireEvent.keyDown(window, { code: "KeyG" });
  act(() => redraw());
  fireEvent.keyDown(window, { code: "KeyC" });
  await waitFor(() => expect(app.router.state.location.pathname).toBe("/changes"));
});

test("Ctrl+W closes, Ctrl+Shift+T brings back, Ctrl+T asks what to open", () => {
  press("KeyW");
  expect(row()).toEqual(["Новое*", "Все записи"]);
  press("KeyT", { shiftKey: true });
  expect(row()).toEqual(["Запись*", "Новое", "Все записи"]);
  const asked = renderHook(useFindWindow);
  act(() => {
    press("KeyT");
  });
  expect(asked.result.current).toMatchObject({ tab: true });
  act(findWindow.close);
});

test("Ctrl+R belongs to a speaking record, including its editor, on either layout", () => {
  const start = vi.fn();
  expect(press("KeyR")).toBe(false);
  const leave = bindVoice({ start, press: () => undefined });
  onTestFinished(leave);
  const field = cover("<textarea></textarea>").querySelector("textarea") as HTMLElement;
  field.focus();
  expect(fireEvent.keyDown(field, { key: "к", code: "KeyR", ctrlKey: true })).toBe(false);
  expect(press("KeyR", { repeat: true })).toBe(true);
  expect(press("KeyR", { metaKey: true, ctrlKey: false })).toBe(true);
  expect(press("KeyR", { shiftKey: true })).toBe(false);
  expect(press("F5", { ctrlKey: false })).toBe(false);
  expect(start).toHaveBeenCalledTimes(2);
  leave();
  expect(press("KeyR")).toBe(false);
});

test("Ctrl+N closes the search first, then writes", async () => {
  const write = vi.fn();
  placeStore.bindEditors({ capture: write, full: () => {} });
  onTestFinished(() => placeStore.bindEditors(null));
  const asked = renderHook(useFindWindow);
  act(findWindow.open);
  // the window has come, and later it has gone (features/find/FindWindow.tsx tells both)
  const turn = asked.result.current?.turn ?? 0;
  findWindow.arrived(turn);
  act(() => {
    press("KeyN");
  });
  expect(asked.result.current).toBeNull();
  expect(write).not.toHaveBeenCalled();
  findWindow.left(turn);
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
});

test("under a window the keys of the tabs do nothing, and the window of the program does not get them", () => {
  cover('<div class="modal-overlay"></div>');
  for (const code of ["KeyW", "Tab", "KeyT", "Digit3"]) expect(press(code)).toBe(true);
  expect(row()).toEqual(["Запись*", "Новое", "Все записи"]);
});

test.each([
  ["a window", '<div class="modal-overlay"></div>'],
  ["the sign-in", '<div class="signin" aria-modal="true"></div>'],
])("over %s no key opens the search, and the window of the program does not get them", (_what, html) => {
  cover(html);
  const asked = renderHook(useFindWindow);
  act(() => {
    for (const code of ["KeyK", "KeyP"]) expect(press(code)).toBe(true);
    expect(press("Slash", { ctrlKey: false })).toBe(true);
  });
  expect(asked.result.current).toBeNull();
});

test("a window that keeps its keys to itself leaves no F10 and no Ctrl+P to the window of the program", () => {
  const over = cover('<div class="modal-overlay"><textarea></textarea></div>');
  over.addEventListener("keydown", (event) => event.stopPropagation());
  const text = over.querySelector("textarea") as HTMLElement;
  expect(fireEvent.keyDown(text, { code: "F10" })).toBe(false);
  expect(fireEvent.keyDown(text, { code: "KeyP", ctrlKey: true })).toBe(false);
  // the other keys are its own
  expect(fireEvent.keyDown(text, { code: "KeyB", ctrlKey: true })).toBe(true);
});

test("Ctrl+K opens the search and closes it; with the settings open it goes to their field", () => {
  const asked = renderHook(useFindWindow);
  const key = () =>
    act(() => {
      press("KeyK");
    });
  key();
  expect(asked.result.current).toMatchObject({ tab: false });
  key();
  expect(asked.result.current).toBeNull();
  const over = cover('<div class="modal-overlay"><nav class="setview__nav"><input></nav></div>');
  key();
  expect(over.querySelector("input")).toHaveFocus();
  expect(asked.result.current).toBeNull();
  over.remove();
  // the settings opened over the search: their field again, and the search stays under them
  key();
  document.body.append(over);
  over.querySelector("input")?.blur();
  key();
  expect(over.querySelector("input")).toHaveFocus();
  expect(asked.result.current).not.toBeNull();
  act(findWindow.close);
});
