// The menu «…» in the program itself: jsdom is no shell, so its bridge and the mark of the window are given here.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { enqueue, resetQueue } from "../../features/write/submitQueue";
import { writeLog } from "../../mocks/handlers-d";
import { resetUpdates } from "../../mocks/handlers-u";
import { renderWithApp } from "../../test/render";
import { zoom } from "../zoom";
import { TopBar } from "./TopBar";

vi.mock("./WindowControls", () => ({ inApp: true, dragRegion: {}, WindowControls: () => null }));

const setZoom = vi.fn(async (_scale: number) => {});
const invoke = vi.fn(async (_op: string, _args: object): Promise<unknown> => null);

beforeEach(() => {
  vi.stubGlobal("__TAURI__", { core: { invoke }, webview: { getCurrentWebview: () => ({ setZoom }) } });
});
afterEach(() => {
  act(zoom.reset);
  resetQueue();
  resetUpdates();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
});

/** F10 as WebView2 gives it; true — the page has kept it from the window. */
const f10 = () => !fireEvent.keyDown(document.activeElement ?? document.body, { key: "F10", code: "F10" });
const rows = () =>
  [...screen.getByRole("menu", { name: "Меню" }).querySelectorAll('[role^="menuitem"]')].map((row) =>
    row.textContent?.replace(/\s+/g, " ").trim(),
  );

test("F10 opens the whole menu of the program and closes it", async () => {
  resetUpdates({ current: "0.1.0a20", state: "idle", latest: null });
  await renderWithApp(<TopBar />);
  expect(f10()).toBe(true);
  expect(await screen.findByRole("menuitem", { name: /^Новая запись/ })).toHaveFocus();
  await screen.findByRole("menuitem", { name: /^Обновления/ });
  expect(rows()).toEqual([
    "Новая запись N",
    "Новая вкладка Ctrl T",
    "Крупнее Ctrl +",
    "Мельче Ctrl −",
    "Обычный размер Ctrl 0",
    "Тёмная тема",
    "Настройки Ctrl ,",
    "Сочетания клавиш",
    "Обновления 0.1.0a20",
    "Выйти из amemo",
  ]);
  expect(f10()).toBe(true);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("under a window F10 opens nothing, and the menu of Windows does not get it either", async () => {
  await renderWithApp(<TopBar />);
  const over = document.body.appendChild(document.createElement("div"));
  over.className = "modal-overlay";
  expect(f10()).toBe(true);
  over.remove();
  expect(screen.queryByRole("menu")).toBeNull();
});

test("the size goes by steps with the menu open, its keys do the same, and the choice stays on this computer", async () => {
  const user = userEvent.setup();
  await renderWithApp(<TopBar />);
  await user.click(screen.getByRole("button", { name: "Меню" }));
  const usual = await screen.findByRole("menuitem", { name: /^Обычный размер/ });
  expect(usual).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("menuitem", { name: /^Крупнее/ }));
  await user.click(screen.getByRole("menuitem", { name: /^Крупнее/ }));
  expect(setZoom.mock.calls).toEqual([[1.1], [1.25]]);
  expect(usual).toHaveTextContent("Обычный размер 125 % · Ctrl 0");
  expect(usual).not.toHaveAttribute("aria-disabled");
  expect(localStorage.getItem("amemo.zoom")).toBe("125");
  await user.keyboard("{Escape}");
  expect(fireEvent.keyDown(window, { code: "Minus", ctrlKey: true })).toBe(false);
  expect(setZoom).toHaveBeenLastCalledWith(1.1);
  // «+» stands on the key of «=» with Shift
  fireEvent.keyDown(window, { code: "Equal", ctrlKey: true, shiftKey: true });
  expect(setZoom).toHaveBeenLastCalledWith(1.25);
  fireEvent.keyDown(window, { code: "Digit0", ctrlKey: true });
  expect(setZoom).toHaveBeenLastCalledWith(1);
  expect(localStorage.getItem("amemo.zoom")).toBeNull();
});

test("«Выйти» sends what waits for its time to undo, and only then asks the shell to stop", async () => {
  const user = userEvent.setup();
  let sent: string[] = [];
  invoke.mockImplementation(async (op) => {
    if (op === "quit_app") sent = [...writeLog];
    return null;
  });
  await renderWithApp(<TopBar />);
  const payload = { kind: "note", label: { ru: "Мачта" }, basis: "author" };
  enqueue({
    label: "Мачта",
    what: "заметка",
    about: [],
    kind: "note",
    body: { proposals: [{ target: "atom", payload, record_id: null }], links: [] },
  });
  await user.click(screen.getByRole("button", { name: "Меню" }));
  await user.click(await screen.findByRole("menuitem", { name: "Выйти из amemo" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("quit_app", {}));
  expect(sent).toEqual(["submit"]);
});

test("a new version is named in the row of updates", async () => {
  resetUpdates({ current: "0.1.0a20", state: "available", latest: { version: "0.1.0a21", url: null } });
  const user = userEvent.setup();
  await renderWithApp(<TopBar />);
  await user.click(screen.getByRole("button", { name: "Меню" }));
  const menu = within(await screen.findByRole("menu", { name: "Меню" }));
  expect(await menu.findByRole("menuitem", { name: "Обновления есть 0.1.0a21" })).toBeVisible();
});
