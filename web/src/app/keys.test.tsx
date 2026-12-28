// The keys of the tabs, in the program alone: jsdom is no shell, so the mark of the program is given here.
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { placeStore } from "../features/write/place";
import { renderWithApp } from "../test/render";
import { useHotkeys } from "./keys";
import { findWindow, useFindWindow } from "./shell/find";
import { tabs } from "./tabs/store";

vi.mock("./shell/WindowControls", async (original) => ({ ...(await original<object>()), inApp: true }));

const field = { focusSearch: () => {} };
function Frame() {
  useHotkeys(field);
  return null;
}

/** true — the page has kept the key from the window. */
const press = (code: string, more: KeyboardEventInit = {}) =>
  !fireEvent.keyDown(window, { code, ctrlKey: true, ...more });
const row = () => tabs.get().tabs.map((tab) => `${tab.name}${tab.id === tabs.get().front ? "*" : ""}`);

beforeEach(async () => {
  localStorage.clear();
  tabs.start("/ui/");
  tabs.tell(tabs.front().entries[0]?.state.__TSR_key, "Запись");
  tabs.open("/ui/news", { name: "Новое" });
  tabs.open("/ui/records", { name: "Все записи" });
  await renderWithApp(<Frame />);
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

test("Ctrl+W closes, Ctrl+Shift+T brings back, Ctrl+T asks what to open", () => {
  press("KeyW");
  expect(row()).toEqual(["Новое*", "Все записи"]);
  press("KeyT", { shiftKey: true });
  expect(row()).toEqual(["Запись*", "Новое", "Все записи"]);
  const asked = renderHook(useFindWindow);
  act(() => {
    press("KeyT");
  });
  expect(asked.result.current).toEqual({ beside: true });
  act(findWindow.close);
});

test("Ctrl+N closes the search first, then writes", async () => {
  const write = vi.fn();
  placeStore.bindEditors({ capture: write, full: () => {} });
  onTestFinished(() => placeStore.bindEditors(null));
  const asked = renderHook(useFindWindow);
  act(findWindow.open);
  act(() => {
    press("KeyN");
  });
  expect(asked.result.current).toBeNull();
  expect(write).not.toHaveBeenCalled();
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
});

test("under a window the keys of the tabs do nothing, and the window of the program does not get them", () => {
  const over = document.body.appendChild(document.createElement("div"));
  over.className = "modal-overlay";
  onTestFinished(() => over.remove());
  for (const code of ["KeyW", "Tab", "KeyT", "Digit3"]) expect(press(code)).toBe(true);
  expect(row()).toEqual(["Запись*", "Новое", "Все записи"]);
});
