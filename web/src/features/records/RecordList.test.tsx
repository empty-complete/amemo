import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import type { RecordFilter } from "../../api/queries";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { RecordList } from "./RecordList";

test("список записей: сначала скелет, потом строки со статусом словом", async () => {
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  expect(await screen.findByText("Диапазон температуры Т-1: −40…+60 °C")).toBeInTheDocument();
  expect(screen.getAllByText("Проверено").length).toBeGreaterThan(0);
  expect(screen.getByText("31 запись")).toBeInTheDocument();
});

test("папка фильтрует список вместе с вложенными", async () => {
  await renderWithApp(<RecordList folder="Архив" title="Архив" />);
  expect(await screen.findByText("Корпус МС-1 из алюминия")).toBeInTheDocument();
  expect(screen.queryByText("Ставим мачту на 2 м")).not.toBeInTheDocument();
});

test("длинный список догружается до конца: строк столько же, сколько в счётчике", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  for (let i = 0; i < 230; i++)
    db.records.push({
      ...first,
      ref: `atm:0193b7c2-5e1a-7d40-9f2e-${String(900000 + i).padStart(12, "0")}`,
      label: `Строка ${i}`,
    });
  const total = db.records.length;
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  expect(await screen.findByText("Строка 0")).toBeInTheDocument();
  expect(screen.queryByText("Строка 229")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Показать ещё" }));
  expect(await screen.findByText("Строка 229")).toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(total);
  expect(screen.queryByRole("button", { name: "Показать ещё" })).not.toBeInTheDocument();
});

test("фильтры складываются: два тега сразу и вид; счётчик — число отобранных", async () => {
  const [a, b, c] = db.records;
  if (!a || !b || !c) throw new Error("нет образцов");
  a.tags = ["метео", "зима"];
  b.tags = ["метео", "зима"];
  b.kind_or_class = a.kind_or_class === "note" ? "fact" : "note";
  c.tags = ["метео"];
  await renderWithApp(
    <RecordList
      folder={null}
      title="Все записи"
      filter={{ tag: ["метео", "зима"], kind: [a.kind_or_class] }}
    />,
  );
  expect(await screen.findByText(a.label)).toBeInTheDocument();
  expect(screen.queryByText(b.label)).not.toBeInTheDocument();
  expect(screen.queryByText(c.label)).not.toBeInTheDocument();
  expect(screen.getByText("1 запись")).toBeInTheDocument();
});

test("a tag keeps its spelling in the filter: typed in lower case, #Зима still finds its records", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  first.tags = ["Зима"];
  await renderWithApp(<FilterHarness />);
  await screen.findByText(new RegExp(`^${db.records.length} запис`));
  const field = await tagField(user);
  await user.type(field, "зима");
  await screen.findByRole("option", { name: /#Зима/ });
  await user.keyboard("{Enter}");
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(screen.getByText("#Зима")).toBeVisible();
});

test("case twins: picking #work from the list filters by #work, not by the more frequent #Work", async () => {
  const user = userEvent.setup();
  const [a, b, c] = db.records;
  if (!a || !b || !c) throw new Error("нет образцов");
  a.tags = ["Work"];
  b.tags = ["Work"];
  c.tags = ["work"];
  await renderWithApp(<FilterHarness />);
  await screen.findByText(new RegExp(`^${db.records.length} запис`));
  await user.type(await tagField(user), "wo");
  await user.click(await screen.findByRole("option", { name: /^#work/ }));
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(screen.getByText(c.label)).toBeInTheDocument();
  expect(screen.getByText("#work")).toBeVisible();
});

test("Tab in the empty tag field moves on to the kind instead of picking the newest tag", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  first.tags = ["зима"];
  await renderWithApp(<FilterHarness />);
  const total = db.records.length;
  await screen.findByText(new RegExp(`^${total} запис`));
  await user.click(await tagField(user));
  await screen.findByRole("option", { name: /#зима/ });
  await user.tab();
  expect(selectTrigger("Вид")).toHaveFocus();
  expect(screen.queryByText("#зима")).toBeNull();
  expect(screen.getByText(new RegExp(`^${total} запис`))).toBeInTheDocument();
});

test("Enter on a tag typed in full adds it, not a longer and more frequent one", async () => {
  const user = userEvent.setup();
  const [a, b, c] = db.records;
  if (!a || !b || !c) throw new Error("нет образцов");
  a.tags = ["workshop"];
  b.tags = ["workshop"];
  c.tags = ["work"];
  await renderWithApp(<FilterHarness />);
  await screen.findByText(new RegExp(`^${db.records.length} запис`));
  await user.type(await tagField(user), "work");
  await screen.findByRole("option", { name: /^#workshop/ });
  await user.keyboard("{Enter}");
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(screen.getByText(c.label)).toBeInTheDocument();
});

test("Enter after the arrows adds the highlighted tag, not the one typed in full", async () => {
  const user = userEvent.setup();
  const [a, b, c] = db.records;
  if (!a || !b || !c) throw new Error("нет образцов");
  a.tags = ["workshop"];
  b.tags = ["workshop"];
  c.tags = ["work"];
  await renderWithApp(<FilterHarness />);
  await screen.findByText(new RegExp(`^${db.records.length} запис`));
  await user.type(await tagField(user), "work");
  await screen.findByRole("option", { name: /^#workshop/ });
  await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");
  expect(await screen.findByText("2 записи")).toBeInTheDocument();
  expect(screen.getByText("#workshop")).toBeInTheDocument();
});

test("Enter before the list answers still finds the stored spelling: «Зима» typed fast filters by #зима", async () => {
  const user = userEvent.setup();
  // twenty newer and more frequent tags keep «зима» out of the list shown for an empty field
  db.records.forEach((r, i) => {
    r.tags = i < 20 ? [`tag${String(i).padStart(2, "0")}`] : [];
  });
  const last = db.records.at(-1);
  if (!last) throw new Error("нет образцов");
  last.tags = ["зима"];
  await renderWithApp(<FilterHarness />);
  await screen.findByText(new RegExp(`^${db.records.length} запис`));
  await user.type(await tagField(user), "Зима{Enter}");
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(screen.getByText(last.label)).toBeInTheDocument();
});

test("two tags added before the pool answers are both kept", async () => {
  const user = userEvent.setup();
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  await renderWithApp(<FilterHarness />);
  await screen.findByText(new RegExp(`^${db.records.length} запис`));
  server.use(
    http.get("/api/v1/tags", async () => {
      await gate;
      return HttpResponse.json([]);
    }),
  );
  await user.type(await tagField(user), "ветер{Enter}снег{Enter}");
  open();
  expect(await screen.findByText("#снег")).toBeInTheDocument();
  expect(await screen.findByText("#ветер")).toBeInTheDocument();
});

test("the arrows keep the highlighted tag in view: ArrowUp wraps to the last one and scrolls to it", async () => {
  const user = userEvent.setup();
  const scrolled: Element[] = [];
  // jsdom has no scrollIntoView
  Element.prototype.scrollIntoView ??= () => {};
  const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    scrolled.push(this);
  });
  try {
    // eight newest tags and four more frequent ones: twelve in the list for an empty field
    db.records.forEach((r, i) => {
      r.tags =
        i < 12 ? [`tag${String(i).padStart(2, "0")}`] : i < 20 ? ["tag08", "tag09", "tag10", "tag11"] : [];
    });
    await renderWithApp(<FilterHarness />);
    await screen.findByText(new RegExp(`^${db.records.length} запис`));
    await user.click(await tagField(user));
    const list = await screen.findByRole("listbox");
    await within(list).findByRole("option", { name: /#tag11/ });
    expect(within(list).getAllByRole("option")).toHaveLength(12);
    await user.keyboard("{ArrowUp}");
    expect(scrolled.at(-1)).toBe(within(list).getAllByRole("option").at(-1));
  } finally {
    spy.mockRestore();
  }
});

/** The tag field lives in the panel of the «Фильтры» pill. */
async function tagField(user: ReturnType<typeof userEvent.setup>) {
  if (!screen.queryByRole("dialog", { name: "Фильтры" }))
    await user.click(screen.getByRole("button", { name: /^Фильтры/ }));
  return screen.findByRole("combobox", { name: "Теги" });
}

function FilterHarness() {
  const [f, setF] = useState<RecordFilter>({});
  return <RecordList folder={null} title="Все записи" filter={f} onFilter={setF} />;
}

test("строка фильтров: тег Enter-ом, статус из списка, «Сбросить» возвращает всё", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  first.tags = ["зима"];
  const total = db.records.length;
  await renderWithApp(<FilterHarness />);
  await screen.findByText(new RegExp(`^${total} запис`));
  await user.type(await tagField(user), "зима{Enter}");
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(screen.getByText(first.label)).toBeInTheDocument();
  await choose(user, "Статус", "Отклонено");
  expect(await screen.findByText("Под эти фильтры ничего не подходит.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Сбросить фильтры" }));
  expect(await screen.findByText(new RegExp(`^${total} запис`))).toBeInTheDocument();
});

/** The list of the person's own records; every filter it is given back is told outside. */
function Mine({ seen }: { seen: (author: string | undefined) => void }) {
  const [f, setF] = useState<RecordFilter>({ author: "mine" });
  return (
    <RecordList
      folder={null}
      title="Все записи"
      filter={f}
      onFilter={(next) => {
        seen(next.author);
        setF(next);
      }}
    />
  );
}

test("a list of one author says whose records it holds; the chip's cross brings every author back", async () => {
  const user = userEvent.setup();
  const seen: (string | undefined)[] = [];
  await renderWithApp(<Mine seen={(author) => seen.push(author)} />);
  await user.click(await screen.findByRole("button", { name: /«Я»/ }));
  expect(screen.queryByRole("button", { name: /«Я»/ })).not.toBeInTheDocument();
  expect(seen).toEqual([undefined]);
});

test("выбор: флажок и Shift — диапазон; «Все N» и перенос списком одним запросом", async () => {
  const user = userEvent.setup();
  const total = db.records.length;
  await renderWithApp(<FilterHarness />);
  const rows = await screen.findAllByRole("checkbox", { name: /^Выбрать «/ });
  await user.click(rows[0] as HTMLElement);
  await user.keyboard("{Shift>}");
  await user.click(rows[3] as HTMLElement);
  await user.keyboard("{/Shift}");
  const bar = screen.getByRole("toolbar", { name: "Выбранные записи" });
  expect(within(bar).getByText("Выбрано 4")).toBeInTheDocument();
  await user.click(within(bar).getByRole("button", { name: `Все ${total}` }));
  expect(within(bar).getByText(`Выбрано ${total}`)).toBeInTheDocument();
  await user.click(await within(bar).findByRole("button", { name: "В папку" }));
  const dlg = await screen.findByRole("dialog");
  await user.click(within(dlg).getByRole("radio", { name: "Архив" }));
  await user.click(within(dlg).getByRole("button", { name: /^Перенести/ }));
  await waitFor(() => expect(db.records.every((r) => r.folder === "Архив")).toBe(true));
  expect(screen.queryByRole("toolbar", { name: "Выбранные записи" })).not.toBeInTheDocument();
});

test.each<[string, () => void]>([
  [
    "a login that only reads",
    () => server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, can_write: false }))),
  ],
  [
    "records of a crystal that is only read",
    () => {
      connectTeam({ role: "reader" });
      for (const r of db.records) db.placement[r.ref] = TEAM;
    },
  ],
])("«В папку» is not offered to %s", async (_name, given) => {
  given();
  const user = userEvent.setup();
  await renderWithApp(<FilterHarness />);
  const [first] = await screen.findAllByRole("checkbox", { name: /^Выбрать «/ });
  await user.click(first as HTMLElement);
  const bar = within(screen.getByRole("toolbar", { name: "Выбранные записи" }));
  expect(bar.getByRole("button", { name: "Экспорт" })).toBeInTheDocument();
  await waitFor(() => expect(bar.queryByRole("button", { name: "В папку" })).toBeNull());
});

test("clearing the selection also clears the starting row for Shift-click", async () => {
  const user = userEvent.setup();
  await renderWithApp(<FilterHarness />);
  const rows = await screen.findAllByRole("checkbox", { name: /^Выбрать «/ });
  await user.click(rows[0] as HTMLElement);
  await user.click(screen.getByRole("button", { name: "Снять выбор" }));
  await user.keyboard("{Shift>}");
  await user.click(rows[3] as HTMLElement);
  await user.keyboard("{/Shift}");
  expect(rows.filter((row) => (row as HTMLInputElement).checked)).toEqual([rows[3]]);
});

test("Shift-щелчок по строке выбирает её, а Ctrl-щелчок остаётся вкладкам", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  await renderWithApp(<FilterHarness />);
  const box = await screen.findByRole("checkbox", { name: `Выбрать «${first.label}»` });
  const link = box.parentElement?.querySelector("a.row") as HTMLElement;
  // страницу рядом открывает программа или браузер
  const beside = vi.fn((e: Event) => e.preventDefault());
  document.addEventListener("click", beside, { once: true });
  await user.keyboard("{Control>}");
  await user.click(link);
  await user.keyboard("{/Control}");
  expect(beside).toHaveBeenCalled();
  expect(box).not.toBeChecked();
  await user.keyboard("{Shift>}");
  await user.click(link);
  await user.keyboard("{/Shift}");
  expect(box).toBeChecked();
  expect(screen.getByText("Выбрано 1")).toBeInTheDocument();
});
