import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { onTestFinished } from "vitest";
import { auth } from "../../api/auth";
import { folderApi } from "../../api/folders";
import { savedScope, saveScope } from "../../features/map/prefs";
import { resetQueue } from "../../features/write/submitQueue";
import { UndoToasts } from "../../features/write/UndoToast";
import { db, newId } from "../../mocks/db";
import { writeLog } from "../../mocks/handlers-d";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { collapseAll, newNoteFolder, setNewNoteFolder } from "./folderTree";
import { Library } from "./Library";
import { AuthorFilter } from "./Sidebar";

beforeEach(collapseAll);

afterEach(() => {
  resetQueue();
  vi.useRealTimers();
});

const nav = () => screen.getByRole("region", { name: "Библиотека" });

/** The library with the messages that tell what became of a deed. */
const renderLibrary = () =>
  renderWithApp(
    <>
      <Library />
      <UndoToasts />
    </>,
  );

/** Правая кнопка по пустому месту панели — меню корня. */
const rootMenu = () => {
  const area = nav().querySelector(".ftree");
  if (!area) throw new Error("нет дерева");
  fireEvent.contextMenu(area);
};

test("меню правой кнопки уходит со своими пунктами", async () => {
  const leave = holdLeaving();
  await renderWithApp(<Library />);
  rootMenu();
  const menu = await screen.findByRole("menu");
  const names = () =>
    within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
  const items = names();
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(names()).toEqual(items);
  await leave.done();
  expect(screen.queryByRole("menu")).toBeNull();
});

test("signed out, the tree is grey: no names behind the window of the sign-in", async () => {
  await renderWithApp(<Library />);
  const folder = { name: "Раскрыть «Архив»" };
  await within(nav()).findByRole("button", folder);
  onTestFinished(() => act(auth.clear));
  act(auth.require);
  expect(within(nav()).queryByRole("button", folder)).toBeNull();
  expect(within(nav()).getByRole("status", { name: "Загрузка" })).toBeInTheDocument();
});

test("a folder moves by its menu alone, from the keyboard: a taken name stays, the branch stays open", async () => {
  const user = userEvent.setup();
  const source = "Ресурсы/Астралит";
  db.folders.push(source, `${source}/Листы`, "Астралит");
  const record = db.records.find((r) => !r.folder);
  if (!record) throw new Error("нет образца");
  record.folder = `${source}/Листы`;
  const rename = vi.spyOn(folderApi, "rename");
  try {
    await renderLibrary();
    const tree = within(nav());
    await user.click(await tree.findByRole("button", { name: "Раскрыть «Ресурсы»" }));
    await user.click(tree.getByRole("button", { name: "Раскрыть «Астралит»" }));
    await user.click(tree.getByRole("button", { name: "Раскрыть «Листы»" }));
    tree.getByRole("link", { name: "Астралит 1" }).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    // opened by a key, the menu has its first row lit; a letter goes to the next row that begins with it
    expect(await screen.findByRole("menuitem", { name: "Открыть в новой вкладке" })).toHaveFocus();
    await user.keyboard("пп");
    expect(screen.getByRole("menuitem", { name: "Перенести" })).toHaveFocus();
    await user.keyboard("{Enter}");
    const dialog = within(await screen.findByRole("dialog", { name: "Перенести папку «Астралит»" }));
    expect(await dialog.findByRole("row", { name: "Ресурсы, здесь" })).toHaveFocus();
    expect(dialog.queryByRole("row", { name: "Листы" })).toBeNull();
    await user.keyboard("{Home}{Enter}");
    const top = dialog.getByRole("row", { name: "Основной, «Астралит» уже есть" });
    expect(top).toHaveFocus();
    expect(top).toHaveAttribute("aria-disabled", "true");
    expect(dialog.getByRole("button", { name: "Перенести" })).toBeDisabled();
    expect(rename).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(tree.getByRole("link", { name: "Астралит 1" })).toHaveFocus());
    await user.keyboard("{Shift>}{F10}{/Shift}пп{Enter}");
    await screen.findByRole("row", { name: "Ресурсы, здесь" });
    await user.keyboard("про{Enter}");
    // the tree goes to the folder in its new place
    const moved = await waitFor(() => {
      const link = tree.getByRole("link", { name: "Астралит 1" });
      expect(link).toHaveAttribute("data-folder-path", "Проекты/Астралит");
      expect(link).toHaveFocus();
      return link;
    });
    expect(moved).toHaveAttribute("data-lit");
    expect(tree.getByRole("button", { name: "Свернуть «Листы»" })).toHaveAttribute("aria-expanded", "true");
    expect(await tree.findByRole("link", { name: record.label })).toBeInTheDocument();
    expect(record.folder).toBe("Проекты/Астралит/Листы");
    expect(rename.mock.calls).toEqual([[source, "Проекты/Астралит"]]);
    await user.click(screen.getByRole("button", { name: "Отменить" }));
    await waitFor(() => expect(record.folder).toBe(`${source}/Листы`));
  } finally {
    rename.mockRestore();
  }
});

test("the move command stays grey when only the current place is left", async () => {
  db.folders = ["Архив"];
  await renderLibrary();
  fireEvent.contextMenu(await within(nav()).findByRole("link", { name: /^Архив/ }));
  const move = await screen.findByRole("menuitem", { name: "Перенести" });
  await waitFor(() => expect(move).toHaveAttribute("aria-disabled", "true"));
});

test("свёрнутые Ресурсы скрывают Астралит, её потомков и записи", async () => {
  const user = userEvent.setup();
  db.folders.push("Ресурсы/Астралит", "Ресурсы/Астралит/Черновики");
  const record = db.records.find((r) => !r.folder);
  if (!record) throw new Error("нет образца");
  record.folder = "Ресурсы/Астралит";
  await renderWithApp(<Library />);
  const tree = within(nav());
  const resources = await tree.findByRole("button", { name: "Раскрыть «Ресурсы»" });
  const child = { name: "Астралит 1" };
  expect(resources).toHaveAttribute("aria-expanded", "false");
  expect(tree.queryByRole("link", child)).not.toBeInTheDocument();
  resources.focus();
  await user.keyboard("{Enter}");
  await user.click(tree.getByRole("button", { name: "Раскрыть «Астралит»" }));
  expect(await tree.findByRole("link", { name: record.label })).toBeVisible();
  expect(tree.getByRole("link", { name: "Черновики" })).toBeVisible();
  await user.click(resources);
  expect(tree.queryByRole("link", child)).not.toBeInTheDocument();
  expect(tree.queryByRole("link", { name: "Черновики" })).not.toBeInTheDocument();
  expect(tree.queryByRole("link", { name: record.label })).not.toBeInTheDocument();
});

test("новая вложенная папка раскрывает родителя и сохраняет контекстное меню поля имени", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  const resources = await within(nav()).findByRole("button", { name: "Раскрыть «Ресурсы»" });
  await user.pointer({ keys: "[MouseRight]", target: resources });
  await user.click(await screen.findByRole("menuitem", { name: "Новая папка" }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Имя новой папки" });
  expect(resources).toHaveAttribute("aria-expanded", "true");
  await user.type(input, "Astrolite");
  input.select();
  expect(fireEvent.contextMenu(input)).toBe(true);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  await user.keyboard("{Enter}");
  expect(await within(nav()).findByRole("link", { name: "Astrolite" })).toBeVisible();
});

test("новая папка — правой кнопкой по пустому месту; занятое имя оставляет поле, щелчок мимо его убирает", async () => {
  const user = userEvent.setup();
  await renderLibrary();
  await within(nav()).findByRole("link", { name: "Архив 1" });
  rootMenu();
  await user.click(await screen.findByRole("menuitem", { name: "Новая папка" }));
  await user.type(screen.getByRole("textbox", { name: "Имя новой папки" }), "Обходы{Enter}");
  expect(await within(nav()).findByRole("link", { name: "Обходы" })).toHaveFocus();
  rootMenu();
  await user.click(await screen.findByRole("menuitem", { name: "Новая папка" }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Имя новой папки" });
  await user.type(input, "Архив{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("Такая папка уже есть");
  expect(input).toHaveFocus();
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, "Архив".length]);
  await user.click(document.body);
  await waitFor(() => expect(input).not.toBeInTheDocument());
  expect(db.folders.filter((path) => path === "Архив")).toHaveLength(1);
});

test("переименование переносит записи; удалить можно только пустую — правой кнопкой по папке", async () => {
  const user = userEvent.setup();
  db.folders.push("Пустая");
  await renderLibrary();
  const archive = await within(nav()).findByRole("link", { name: "Архив 1" });
  await user.pointer({ keys: "[MouseRight]", target: archive });
  await user.click(await screen.findByRole("menuitem", { name: "Переименовать" }));
  const input = screen.getByRole("textbox", { name: "Переименовать" });
  await user.clear(input);
  await user.type(input, "Старое{Enter}");
  await within(nav()).findByRole("link", { name: "Старое 1" });
  expect(db.records.filter((r) => r.folder?.startsWith("Старое")).length).toBe(2);
  // the row is drawn once more when the folders are read again
  const full = await waitFor(() => {
    fireEvent.contextMenu(within(nav()).getByRole("link", { name: "Старое 1" }));
    return screen.getByRole("menuitem", { name: "Удалить не пуста" });
  });
  expect(full).toHaveAttribute("aria-disabled", "true");
  await user.click(full);
  expect(full).toBeInTheDocument();
  await user.keyboard("{Escape}");
  fireEvent.contextMenu(within(nav()).getByRole("link", { name: "Пустая" }));
  const remove = await screen.findByRole("menuitem", { name: "Удалить" });
  expect(remove.nextElementSibling).toBeNull();
  expect(remove.previousElementSibling).toHaveClass("fmenu__line");
  await user.click(remove);
  const question = await screen.findByRole("alertdialog", { name: "Удалить папку?" });
  expect(question).toHaveTextContent("Пустая");
  expect(db.folders).toContain("Пустая");
  await user.click(within(question).getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(within(nav()).queryByRole("link", { name: "Пустая" })).toBeNull());
  expect(db.folders).toContain("Старое");
});

test("a menu opened while the tree is on its way stays when the renamed folder arrives", async () => {
  const user = userEvent.setup();
  db.folders.push("Пустая");
  await renderLibrary();
  fireEvent.contextMenu(await within(nav()).findByRole("link", { name: "Архив 1" }));
  await user.click(await screen.findByRole("menuitem", { name: "Переименовать" }));
  const input = screen.getByRole("textbox", { name: "Переименовать" });
  let answer = () => {};
  const held = new Promise<void>((done) => {
    answer = done;
  });
  // the answer waits, then the ordinary handler gives it
  server.use(
    http.get("*/api/v1/folders", async () => {
      await held;
    }),
  );
  await user.clear(input);
  await user.type(input, "Старое{Enter}");
  fireEvent.contextMenu(within(nav()).getByRole("link", { name: "Пустая" }));
  const row = await screen.findByRole("menuitem", { name: "Удалить" });
  answer();
  await waitFor(() =>
    expect(document.querySelector('[data-folder-path="Старое"]')).toHaveAttribute("data-lit"),
  );
  expect(row).toBeInTheDocument();
  expect(screen.getByRole("menu")).toContainElement(document.activeElement as HTMLElement);
});

test.each([
  ["Архив", "Архивы/Зима", "Старое", "Архивы/Зима"],
  ["Архивы/Зима", "Архив", "Архивы/Зима", "Старое"],
  ["Архив/Станция 2024", "Архив/Станция 2024", "Старое/Станция 2024", "Старое/Станция 2024"],
])(
  "inline rename keeps the saved scope %s and note destination %s in sync",
  async (folder, dest, nextFolder, nextDest) => {
    const user = userEvent.setup();
    const scope = { tag: ["snow", "wind"], kind: "note", folder };
    const oldScope = savedScope();
    const oldDest = newNoteFolder();
    saveScope(scope);
    setNewNoteFolder(dest);
    try {
      await renderLibrary();
      const archive = await within(nav()).findByRole("link", { name: "Архив 1" });
      await user.pointer({ keys: "[MouseRight]", target: archive });
      await user.click(await screen.findByRole("menuitem", { name: "Переименовать" }));
      const input = screen.getByRole("textbox", { name: "Переименовать" });
      await user.clear(input);
      await user.type(input, "Ресурсы{Enter}");
      await screen.findByRole("alert");
      expect(savedScope()).toEqual(scope);
      expect(newNoteFolder()).toBe(dest);
      await user.clear(input);
      await user.type(input, "Старое{Enter}");
      await within(nav()).findByRole("link", { name: "Старое 1" });
      expect(savedScope()).toEqual({ ...scope, folder: nextFolder });
      expect(newNoteFolder()).toBe(nextDest);
      expect(JSON.parse(localStorage.getItem("amemo.folders.new") ?? "null")).toBe(nextDest);
    } finally {
      saveScope(oldScope);
      setNewNoteFolder(oldDest);
    }
  },
);

test.each(["Основной", "Входящие"])("перенос из «%s» и отмена меняют только папку", async (name) => {
  const user = userEvent.setup();
  const record = db.records.find((r) => !r.folder);
  if (!record) throw new Error("нет образца");
  const inbox = name === "Входящие" ? newId("obj") : undefined;
  if (inbox) {
    db.crystals.push({ id: inbox, name, main: false, purpose: "inbox", created_at: "2026-01-10T09:00:00Z" });
    db.placement[record.ref] = inbox;
  }
  await renderLibrary();
  if (inbox) await user.click(await within(nav()).findByRole("button", { name: "Раскрыть «Входящие»" }));
  fireEvent.contextMenu(await within(nav()).findByRole("link", { name: record.label }));
  await user.click(await screen.findByRole("menuitem", { name: "Перенести в папку" }));
  const dialog = within(await screen.findByRole("dialog", { name: `Перенести «${record.label}»` }));
  const here = await dialog.findByRole("row", { name: `${name}, здесь` });
  expect(here).toHaveAttribute("aria-disabled", "true");
  await user.click(dialog.getByRole("row", { name: "Архив" }));
  await user.click(dialog.getByRole("button", { name: "Перенести" }));
  await waitFor(() => expect(record.folder).toBe("Архив"));
  expect(writeLog).toEqual(["move"]);
  expect(db.placement[record.ref]).toBe(inbox);
  expect(await screen.findByText("Перенесено в «Архив»")).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(record.folder).toBeNull());
  expect(writeLog).toEqual(["move", "move"]);
  expect(db.placement[record.ref]).toBe(inbox);
});

test("папка раскрывается в панели: внутри её записи и вложенные; записи без папки — в корне под папками", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  const inside = db.records.filter((r) => r.folder === "Архив/Станция 2024" && r.status !== "superseded");
  expect(inside.length).toBeGreaterThan(0);
  // без папки — сразу в корне, без раздела «Без папки» и без «Показать ещё»
  const loose = db.records.filter((r) => !r.folder);
  expect(loose.length).toBeGreaterThan(0);
  for (const r of loose.slice(0, 3))
    expect(await within(nav()).findByRole("link", { name: r.label })).toBeInTheDocument();
  expect(within(nav()).queryByRole("button", { name: /^Без папки/ })).not.toBeInTheDocument();
  expect(within(nav()).queryByRole("button", { name: "Показать ещё" })).not.toBeInTheDocument();
  // в самой «Архив» записей нет — они во вложенной папке: видна папка, без слова «Пусто»
  await user.click(await within(nav()).findByRole("button", { name: "Раскрыть «Архив»" }));
  const station = await within(nav()).findByRole("button", { name: "Раскрыть «Станция 2024»" });
  expect(within(nav()).queryByText("Пусто")).not.toBeInTheDocument();
  expect(station).toHaveAttribute("aria-expanded", "false");
  await user.click(station);
  expect(station).toHaveAttribute("aria-expanded", "true");
  for (const r of inside)
    expect(await within(nav()).findByRole("link", { name: r.label })).toBeInTheDocument();
  // the rows close with the folder and take no press on their way
  const folded = holdLeaving();
  await user.click(station);
  expect(nav().querySelector(`[data-ref="${inside[0]?.ref}"]`)?.closest(".unfold")).toHaveAttribute("inert");
  await folded.done();
  for (const r of inside)
    expect(within(nav()).queryByRole("link", { name: r.label })).not.toBeInTheDocument();
});

function secondLiveRow() {
  const other = db.records.find((r) => r.status === "superseded");
  if (other) other.status = "verified";
}

test("заметки в дереве выбирают отметкой и пробелом; правая кнопка — «Поделиться» с исходными файлами", async () => {
  secondLiveRow();
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  await user.click(await within(nav()).findByRole("button", { name: "Раскрыть «Архив»" }));
  const station = await within(nav()).findByRole("button", { name: "Раскрыть «Станция 2024»" });
  await user.click(station);
  const inside = db.records.filter((r) => r.folder === "Архив/Станция 2024");
  const [a, b] = inside;
  if (!a || !b) throw new Error("нет образцов");
  const la = await within(nav()).findByRole("link", { name: a.label });
  const lb = within(nav()).getByRole("link", { name: b.label });
  await user.click(within(nav()).getByRole("button", { name: `Выбрать «${a.label}»` }));
  lb.focus();
  await user.keyboard(" ");
  expect(la.closest("li")).toHaveAttribute("data-picked", "true");
  expect(lb.closest("li")).toHaveAttribute("data-picked", "true");
  await user.pointer({ keys: "[MouseRight]", target: lb });
  await user.click(await screen.findByRole("menuitem", { name: /^Поделиться/ }));
  const dlg = await screen.findByRole("dialog", { name: "Выгрузить в файл" });
  expect(within(dlg).getByText("Выбрано: 2")).toBeInTheDocument();
  expect(within(dlg).getByRole("switch", { name: "Вместе с документами" })).not.toBeChecked();
  expect(within(dlg).getByRole("button", { name: "Выгрузить 2" })).toBeVisible();
  const leave = holdLeaving();
  await user.keyboard("{Escape}");
  expect(dlg.closest(".modal-overlay")).toHaveAttribute("inert");
  expect(lb).toHaveFocus();
  await leave.done();
  expect(dlg).not.toBeInTheDocument();
});

test("Shift выбирает диапазон от прошлой выбранной, без Ctrl — заменяет выбор", async () => {
  secondLiveRow();
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  await user.click(await within(nav()).findByRole("button", { name: "Раскрыть «Архив»" }));
  const station = await within(nav()).findByRole("button", { name: "Раскрыть «Станция 2024»" });
  await user.click(station);
  // заметки, которые дерево показывает в папке (заменённые версии в нём не стоят)
  const box = station.closest("li") as HTMLElement;
  await waitFor(() => expect(box.querySelectorAll("li[data-ref]").length).toBeGreaterThan(1));
  const labels = [...box.querySelectorAll<HTMLElement>("li[data-ref] a")].map((a) => a.textContent ?? "");
  const first = labels[0];
  const last = labels[labels.length - 1];
  if (!first || !last || first === last) throw new Error("нет образцов");
  // после щелчка роутер перерисовывает дерево — ссылку ищем заново по имени
  const link = (name: string) => within(nav()).getByRole("link", { name });
  await user.click(link(first));
  await user.keyboard("{Shift>}");
  await user.click(link(last));
  await user.keyboard("{/Shift}");
  expect(nav().querySelectorAll("li[data-picked]")).toHaveLength(labels.length);
  // новый Shift-щелчок без Ctrl — новый диапазон вместо прежнего
  await user.keyboard("{Shift>}");
  await user.click(link(first));
  await user.keyboard("{/Shift}");
  expect(nav().querySelectorAll("li[data-picked]")).toHaveLength(1);
});

test("«Все записи» и папка ведут в список; папка раскрывается на месте, без отдельной панели", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Library />);
  const lib = within(nav());
  expect(lib.getByRole("heading", { level: 2, name: "Библиотека" })).toBeInTheDocument();
  expect(lib.getByRole("link", { name: /^Все записи/ })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/records$/),
  );
  const archive = await lib.findByRole("link", { name: "Архив 1" });
  expect(decodeURIComponent(archive.getAttribute("href") ?? "")).toContain("/records?folder=Архив");
  await user.click(lib.getByRole("button", { name: "Раскрыть «Архив»" }));
  expect(await lib.findByRole("link", { name: "Станция 2024 1" })).toBeVisible();
  expect(document.getElementById("folders")).toBeNull();
  expect(screen.queryByRole("navigation", { name: "Папки" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Папки" })).toBeNull();
});

test("a folder with nothing inside cannot be expanded; its name still opens its list", async () => {
  db.folders.push("Пустая");
  await renderWithApp(<Library />);
  const link = await within(nav()).findByRole("link", { name: "Пустая" });
  expect(link).toHaveAttribute("href", expect.stringContaining("/records?folder="));
  expect(within(nav()).queryByRole("button", { name: "Раскрыть «Пустая»" })).not.toBeInTheDocument();
  // no arrow that does nothing; the names keep one edge by the style of the row
  expect(link.parentElement?.querySelector(".ftoggle")).toBeNull();
  expect(within(nav()).queryByText("Пусто")).not.toBeInTheDocument();
});

test("a new folder is empty: «Новая папка» takes the choice of authors off, or it would not be seen", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <Library />
      <AuthorFilter />
    </>,
  );
  await user.click(screen.getByRole("button", { name: "Чьи записи: Все" }));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Я" }));
  await user.click(screen.getByRole("menuitemcheckbox", { name: "Агенты" }));
  await user.keyboard("{Escape}");
  expect(await within(nav()).findByRole("button", { name: "Убрать фильтр «2 автора»" })).toBeInTheDocument();
  rootMenu();
  await user.click(await screen.findByRole("menuitem", { name: "Новая папка" }));
  await user.type(screen.getByRole("textbox", { name: "Имя новой папки" }), "Обходы{Enter}");
  expect(await within(nav()).findByRole("link", { name: "Обходы" })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Чьи записи: Все" })).toBeInTheDocument();
});
