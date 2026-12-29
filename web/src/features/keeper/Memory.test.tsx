// «Память» of Catalyst: what he may keep, what he has kept, the rules of the person and what was agreed on.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { api } from "../../api/client";
import { sampleNotice } from "../../mocks/catalystNotices";
import { db } from "../../mocks/db";
import { rightsMock } from "../../mocks/rights";
import { catalyst, catalystPage, rowOf } from "../../test/catalyst";
import { holdLeaving } from "../../test/leaving";

const press = (name: string | RegExp) => screen.findByRole("button", { name });
/** «…» in the row of a sentence, and the deed in its menu. */
async function deed(user: UserEvent, text: string, name: string) {
  await user.click(await press(`Ещё: ${text}`));
  await user.click(await screen.findByRole("menuitem", { name }));
}

test("two switches and the counts of what is kept; «Договорились» only when there is something", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ remembers: { notes: ["Любит краткость"], lessons: ["Не искать в архиве"] } });
  const { go } = await catalystPage("memory");
  await press(/^Что запомнил\s*2$/);
  await press(/^Ваши правила\s*Пока пусто$/);
  expect(screen.queryByText("Договорились")).toBeNull();
  await user.click(await screen.findByRole("switch", { name: "Запоминать по ходу работы" }));
  await user.click(await screen.findByRole("switch", { name: "Помнить обо мне" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent).toEqual([
    ["PUT /maintenance", { keeper_writes: false }],
    ["PUT /catalyst/memory", { profile: true, epoch: 1 }],
  ]);
  await user.click(await press(/^Что запомнил/));
  expect(go).toHaveBeenCalledWith("memory/notes");
});

test("when his memory crystal is closed the warning opens his crystals", async () => {
  catalyst();
  const id = "0193b7c2-0000-7000-8000-00000000c003";
  db.crystals.push({
    id,
    name: "Память",
    main: false,
    purpose: "catalyst",
    created_at: "2026-01-10T09:00:00Z",
  });
  rightsMock.state.chosen.set(`catalyst ${id}`, "read");
  const { go } = await catalystPage("memory");
  const row = rowOf(await screen.findByText("Некуда записывать"));
  await userEvent.click(within(row).getByRole("button", { name: "Открыть" }));
  expect(go).toHaveBeenCalledWith("crystals");
});

test("what he remembers can be corrected and forgotten, a lesson of his only forgotten", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ remembers: { notes: ["Любит краткость"], lessons: ["Не искать в архиве"] } });
  await catalystPage("memory/notes");
  expect(rowOf(await screen.findByText("Любит краткость"))).toHaveClass("setitem");
  await deed(user, "Любит краткость", "Исправить");
  const dialog = within(await screen.findByRole("dialog", { name: "Исправить память" }));
  await user.type(dialog.getByLabelText("Текст"), " и числа");
  await user.click(dialog.getByRole("button", { name: "Отмена" }));
  expect(dialog.getByText("Правка пропадёт.")).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Назад" }));
  await user.click(dialog.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("Любит краткость и числа");

  await deed(user, "Любит краткость и числа", "Забыть");
  const ask = within(await screen.findByRole("alertdialog", { name: "Забыть это?" }));
  expect(ask.queryByRole("paragraph")).toBeNull();
  await user.click(ask.getByRole("button", { name: "Забыть" }));
  await waitFor(() => expect(screen.queryByText("Любит краткость и числа")).toBeNull());
  expect(await screen.findByText("Забыто")).toBeInTheDocument();
  expect(sent.map(([, body]) => body)).toEqual([
    { action: "correct", revision: 1, text: "Любит краткость и числа" },
    { action: "forget", revision: 2 },
  ]);

  await user.click(await press("Ещё: Не искать в архиве"));
  expect(await screen.findAllByRole("menuitem")).toHaveLength(1);
  await user.click(screen.getByRole("menuitem", { name: "Забыть" }));
  // a lesson is gone for good and may be learnt again: nothing else is promised
  const lesson = within(await screen.findByRole("alertdialog", { name: "Забыть это?" }));
  expect(lesson.queryByRole("paragraph")).toBeNull();
  await user.click(lesson.getByRole("button", { name: "Забыть" }));
  expect(await screen.findByText("Каталист ещё ничего не запомнил")).toBeInTheDocument();
});

test("the rule window leaves on Escape and gives the focus back to Add", async () => {
  const user = userEvent.setup();
  catalyst();
  await catalystPage("memory/rules");
  await screen.findByText("Правил пока нет");
  const opener = await press("Добавить");
  await user.click(opener);
  const dialog = await screen.findByRole("dialog", { name: "Новое правило" });
  const leave = holdLeaving();
  await user.keyboard("{Escape}");
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  expect(opener).toHaveFocus();
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
});

test("a rule is written by the person and taken away again", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage("memory/rules");
  expect(await screen.findByText("Правил пока нет")).toBeInTheDocument();
  await user.click(await press("Добавить"));
  const dialog = within(await screen.findByRole("dialog", { name: "Новое правило" }));
  await user.type(dialog.getByLabelText("Текст"), "Отвечать без вступлений");
  await user.click(dialog.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("Отвечать без вступлений");
  await deed(user, "Отвечать без вступлений", "Убрать");
  const ask = within(await screen.findByRole("alertdialog", { name: "Убрать правило?" }));
  await user.click(ask.getByRole("button", { name: "Убрать" }));
  expect(await screen.findByText("Правил пока нет")).toBeInTheDocument();
  expect(sent.map(([, body]) => body)).toEqual([
    { text: "Отвечать без вступлений" },
    { action: "delete", revision: 1 },
  ]);
});

test("more than eight sentences are searched", async () => {
  const user = userEvent.setup();
  const notes = Array.from({ length: 9 }, (_, i) => `Вывод ${i + 1}`);
  catalyst({ remembers: { notes } });
  await catalystPage("memory/notes");
  const find = await screen.findByRole("searchbox", { name: "Найти в памяти" });
  await user.type(find, "вывод 7");
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  await user.type(find, "0");
  expect(screen.getByText("Ничего не нашлось")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Очистить" }));
  expect(find).toHaveFocus();
  expect(screen.getAllByRole("listitem")).toHaveLength(9);
});

test("«Договорились» keeps a «Да», and [Как раньше] can be taken back", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ says: ["links"] });
  const { id } = sampleNotice("links");
  await api.POST("/catalyst/notices/{id}", { params: { path: { id } }, body: { answer: "yes" } });
  sent.length = 0;
  const first = await catalystPage("memory");
  await press(/^Договорились\s*1$/);
  first.unmount();
  await catalystPage("memory/agreed");
  const row = rowOf(await screen.findByText("Связи ищу раз в неделю"));
  await user.click(within(row).getByRole("button", { name: "Как раньше" }));
  expect(await screen.findByText("Договорённостей пока нет")).toBeInTheDocument();
  expect(screen.getByText("Снова как раньше")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  await screen.findByText("Связи ищу раз в неделю");
  expect(sent.map(([, body]) => body)).toEqual([{ answer: "undo" }, { answer: "yes" }]);
});
