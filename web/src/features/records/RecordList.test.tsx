import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { api, data } from "../../api/client";
import { q, type RecordFilter } from "../../api/queries";
import { db, newId } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, team } from "../../mocks/team";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { draftKey, dropDraft, saveDraft } from "../write/drafts";
import { emptyDraft } from "../write/proposal";
import { touch } from "../write/session";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { TagFilter } from "./RecordFilters";
import { RecordList } from "./RecordList";

afterEach(resetQueue);

const active = () => db.records.filter((r) => r.status !== "superseded");

test("active records alone, no status word on an ordinary row", async () => {
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  expect(await screen.findByText("Диапазон температуры Т-1: −40…+60 °C")).toBeInTheDocument();
  expect(screen.queryByText("Проверено")).toBeNull();
  expect(screen.queryByText(/по паспорту 2019/)).toBeNull();
  expect(screen.getByText("30 записей")).toBeInTheDocument();
  expect(await screen.findByText("Есть правка")).toBeVisible();
  expect(screen.queryByText("Цитата не совпадает")).toBeNull();
});

test("a person keeps the kind beside the first named subject, even with a blank value", async () => {
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  Object.assign(first, {
    label: "Лада",
    kind_or_class: "person",
    value: { value_text: "  " },
    about: [
      { ref: newId("atm"), label: " " },
      { ref: newId("atm"), label: "Экспедиция" },
    ],
  });
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  const link = await screen.findByRole("link", { name: /Лада/ });
  expect(await within(link).findByText("Человек")).toBeVisible();
  expect(within(link).getByText("Экспедиция")).toBeVisible();
});

test("a record name is not repeated as a subject or value beside it", async () => {
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  Object.assign(first, {
    label: "Лада",
    kind_or_class: "person",
    value: { value_text: "Лада" },
    about: [{ ref: newId("atm"), label: "Лада" }],
  });
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  const link = await screen.findByRole("link", { name: /Лада/ });
  expect(await within(link).findByText("Человек")).toBeVisible();
  expect(within(link).getAllByText("Лада")).toHaveLength(1);
});

test("a value replaces its kind and a quiet quote warning is found by reason", async () => {
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  Object.assign(first, { value: { value_text: "25", unit: "m" } });
  server.use(
    http.get("/api/v1/review/queue", ({ request }) => {
      const warning = {
        id: newId("obj"),
        ref: first.ref,
        state: "queued",
        created_at: first.recorded_at,
        reason: "warning",
        details: { issues: ["quote_not_found"] },
      };
      const items = new URL(request.url).searchParams.get("reason") === "warning" ? [warning] : [];
      return HttpResponse.json({
        items,
        next_cursor: null,
        counts: { total: items.length, person: items.length, model: 0 },
        facets: { docs: [], about: [] },
      });
    }),
  );
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  const label = await screen.findByText("Цитата не совпадает");
  expect(label.closest("li")).toHaveTextContent(first.label);
  expect(label.closest("li")).toHaveTextContent("25 м");
});

test("a record Catalyst asks about: one word in its row, an edit that waits comes first", async () => {
  const waits = db.records.find((r) => r.ref === db.reviewItems.find((x) => x.reason === "edit")?.ref);
  Object.assign(db.records[0] ?? {}, { asks: true });
  Object.assign(waits ?? {}, { asks: true });
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  expect(await screen.findByText("Есть правка")).toBeVisible();
  expect(screen.getAllByText("Есть вопрос")).toHaveLength(1);
});

test("a record the server refused says so in its row, before any other word", async () => {
  connectTeam();
  const [first] = db.records;
  if (!first) throw new Error("no sample record");
  Object.assign(first, { asks: true });
  db.placement[first.ref] = TEAM;
  const { ref, label } = first;
  team.records = [{ ref, label, state: "rejected", reason: "the kind is unknown", item: null }];
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  expect(await screen.findByText("Не принято")).toBeVisible();
  expect(screen.queryByText("Есть вопрос")).toBeNull();
});

test("a title typed over a record and not in it yet names its row; one of another person does not", async () => {
  const [mine, other] = active();
  if (!mine || !other) throw new Error("нет образцов");
  const lay = (ref: string, by: string) => {
    const session = touch(undefined, { by, crystal: null, base: null }, "refused");
    const key = draftKey("edit", ref);
    onTestFinished(() => dropDraft(key));
    saveDraft(key, { ...emptyDraft(), label: `Имя от «${by}»`, session });
  };
  lay(mine.ref, "");
  lay(other.ref, "Анна");
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  const named = { selector: ".rowgrid__title" };
  expect(await screen.findByText("Имя от «»", named)).toBeVisible();
  expect(screen.queryByText(mine.label, named)).toBeNull();
  expect(screen.getByText(other.label, named)).toBeVisible();
});

test("папка фильтрует список вместе с вложенными", async () => {
  await renderWithApp(<RecordList folder="Архив" title="Архив" />);
  expect(await screen.findByText("Корпус МС-1 из алюминия")).toBeInTheDocument();
  expect(screen.queryByText("Ставим мачту на 2 м")).not.toBeInTheDocument();
});

function ChangePlace({ crystal }: { crystal: boolean }) {
  const [next, setNext] = useState(false);
  const folder = !crystal && next ? "Архив" : null;
  const filter = crystal && next ? { crystal: TEAM } : {};
  return (
    <>
      <button type="button" onClick={() => setNext(true)}>
        Перейти
      </button>
      <RecordList folder={folder} filter={filter} title={next ? "Другие" : "Все записи"} />
    </>
  );
}

test.each([false, true])("a new place never shows the last rows or total (crystal %s)", async (crystal) => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = vi.fn();
  server.use(
    http.get("/api/v1/records", async ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (q.get("folder") !== "Архив" && q.get("crystal") !== TEAM) {
        return HttpResponse.json({ items: [a], total: 1 });
      }
      started();
      await gate;
      return HttpResponse.json({ items: [b], total: 1 });
    }),
  );
  await renderWithApp(<ChangePlace crystal={crystal} />);
  await screen.findByText("1 запись");
  try {
    await user.click(screen.getByRole("button", { name: "Перейти" }));
    await waitFor(() => expect(started).toHaveBeenCalled());
    expect(screen.getByRole("heading", { name: "Другие" })).toBeVisible();
    expect(screen.queryByText(a.label, { selector: ".rowgrid__title" })).toBeNull();
    expect(screen.queryByText("1 запись")).toBeNull();
  } finally {
    release();
  }
  expect(await screen.findByText(b.label, { selector: ".rowgrid__title" })).toBeVisible();
});

test("40 rows, then 50 per press, focus follows through the page boundary", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  for (let i = 0; i < 230; i++)
    db.records.push({
      ...first,
      ref: `atm:0193b7c2-5e1a-7d40-9f2e-${String(900000 + i).padStart(12, "0")}`,
      label: `Строка ${i}`,
    });
  const total = active().length;
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  expect(await screen.findByText("Строка 0")).toBeInTheDocument();
  expect(screen.queryByText("Строка 229")).not.toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(40);
  for (let n = 40; n < total; n += 50) {
    await user.click(await screen.findByRole("button", { name: `Ещё ${total - n}` }));
    await waitFor(() => expect(document.querySelectorAll(".rowgrid__open")[n]).toHaveFocus());
  }
  expect(await screen.findByText("Строка 229")).toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(total);
  expect(screen.queryByRole("button", { name: /^Ещё / })).not.toBeInTheDocument();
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
  await renderWithApp(<Tags />);
  await screen.findByText(new RegExp(`^${active().length} запис`));
  const field = await tagField();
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
  await renderWithApp(<Tags />);
  await screen.findByText(new RegExp(`^${active().length} запис`));
  await user.type(await tagField(), "wo");
  await user.click(await screen.findByRole("option", { name: /^#work/ }));
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(screen.getByText(c.label)).toBeInTheDocument();
  expect(screen.getByText("#work")).toBeVisible();
});

test("Tab in the empty tag field moves on instead of picking the newest tag", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  first.tags = ["зима"];
  await renderWithApp(<Tags />);
  const total = active().length;
  await screen.findByText(new RegExp(`^${total} запис`));
  await user.click(await tagField());
  await screen.findByRole("option", { name: /#зима/ });
  await user.tab();
  expect(screen.getByRole("button", { name: "Дальше" })).toHaveFocus();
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
  await renderWithApp(<Tags />);
  await screen.findByText(new RegExp(`^${active().length} запис`));
  await user.type(await tagField(), "work");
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
  await renderWithApp(<Tags />);
  await screen.findByText(new RegExp(`^${active().length} запис`));
  await user.type(await tagField(), "work");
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
  await renderWithApp(<Tags />);
  await screen.findByText(new RegExp(`^${active().length} запис`));
  await user.type(await tagField(), "Зима{Enter}");
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
  expect(screen.getByText(last.label)).toBeInTheDocument();
});

test("two tags added before the pool answers are both kept", async () => {
  const user = userEvent.setup();
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  await renderWithApp(<Tags />);
  await screen.findByText(new RegExp(`^${active().length} запис`));
  server.use(
    http.get("/api/v1/tags", async () => {
      await gate;
      return HttpResponse.json([]);
    }),
  );
  await user.type(await tagField(), "ветер{Enter}снег{Enter}");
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
    await renderWithApp(<Tags />);
    await screen.findByText(new RegExp(`^${active().length} запис`));
    await user.click(await tagField());
    const list = await screen.findByRole("listbox");
    await within(list).findByRole("option", { name: /#tag11/ });
    expect(within(list).getAllByRole("option")).toHaveLength(12);
    await user.keyboard("{ArrowUp}");
    expect(scrolled.at(-1)).toBe(within(list).getAllByRole("option").at(-1));
  } finally {
    spy.mockRestore();
  }
});

const tagField = () => screen.findByRole("combobox", { name: "Теги" });

function Tags() {
  const [tag, setTag] = useState<string[]>([]);
  return (
    <>
      <TagFilter value={tag} onChange={setTag} />
      <button type="button">Дальше</button>
      <RecordList folder={null} title="Все записи" filter={{ tag }} />
    </>
  );
}

function FilterHarness({ initial = {} }: { initial?: RecordFilter }) {
  const [f, setF] = useState<RecordFilter>(initial);
  return (
    <>
      <RecordList folder={null} title="Все записи" filter={f} onFilter={setF} />
      <UndoToasts />
    </>
  );
}

test("several author groups from search keep their names and matching records", async () => {
  const [a, b, c] = active();
  if (!a || !b || !c) throw new Error("нет образцов");
  a.agent = "model:codex.anna";
  b.agent = "person:boris";
  c.agent = "person:anna";
  await renderWithApp(<FilterHarness initial={{ writers: ["agents", "others"] }} />);
  expect(await screen.findByText(a.label, { selector: ".rowgrid__title" })).toBeVisible();
  expect(screen.getByText(b.label, { selector: ".rowgrid__title" })).toBeVisible();
  expect(screen.queryByText(c.label, { selector: ".rowgrid__title" })).toBeNull();
  expect(screen.getByRole("button", { name: "Автор: Агенты, Другие" })).toBeVisible();
});

test("filters count matches, stay open, keep only visible choices and undo a chip removal", async () => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  a.tags = ["шум", "эхо"];
  b.tags = ["шум"];
  await renderWithApp(<FilterHarness />);
  await screen.findByText("30 записей");
  await user.click(screen.getByRole("button", { name: "Выбрать записи" }));
  expect(screen.getByRole("button", { name: "В папку" })).toBeDisabled();
  await user.click(screen.getByText(a.label, { selector: ".rowgrid__title" }));
  await user.click(screen.getByText(b.label, { selector: ".rowgrid__title" }));
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  expect(screen.queryByText("Статус")).toBeNull();
  await user.click(await screen.findByRole("option", { name: "Тег" }));
  await waitFor(() => expect(screen.getByRole("option", { name: "шум" })).toHaveTextContent("2"));
  await user.click(screen.getByRole("option", { name: "шум" }));
  await user.click(await screen.findByRole("option", { name: "эхо" }));
  await user.keyboard("{Escape}");
  expect(await screen.findByText("Выбрано 1")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Убрать фильтр «#шум/ }));
  expect(await screen.findByText(b.label, { selector: ".rowgrid__title" })).toBeVisible();
  expect(screen.getByText("Выбрано 1")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByText("#шум, #эхо")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(await screen.findByText("1 запись")).toBeInTheDocument();
});

test.each([false, true])("a choice on a later page survives widening the filter (undo %s)", async (undo) => {
  const user = userEvent.setup();
  const [a, b, c] = db.records;
  if (!a || !b || !c) throw new Error("нет образцов");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const cursors: string[] = [];
  const cancelled = vi.fn();
  const first = [a, ...Array.from({ length: 199 }, () => ({ ...c, ref: newId("atm") }))];
  server.use(
    http.get("/api/v1/records", async ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.has("tag")) return HttpResponse.json({ items: [a, b], total: 2 });
      const cursor = params.get("cursor");
      if (!cursor) return HttpResponse.json({ items: first, total: 202, next_cursor: "second" });
      cursors.push(cursor);
      request.signal.addEventListener("abort", cancelled);
      await gate;
      const items = undo || cursor !== "second" ? [] : [b];
      return HttpResponse.json({ items, total: 202, next_cursor: items.length ? "last" : null });
    }),
  );
  await renderWithApp(<FilterHarness initial={{ tag: ["выбор"] }} />);
  await screen.findByText("2 записи");
  for (const tick of screen.getAllByRole("checkbox")) await user.click(tick);
  await user.click(screen.getByRole("button", { name: /Убрать фильтр «#выбор/ }));
  try {
    await waitFor(() => expect(cursors).toEqual(["second"]));
    expect(screen.getByText("Выбрано 2")).toBeVisible();
    expect(screen.getByRole("button", { name: "В папку" })).toBeDisabled();
    if (undo) {
      await user.click(screen.getByRole("button", { name: "Отменить" }));
      await waitFor(() => expect(cancelled).toHaveBeenCalled());
    }
  } finally {
    release();
  }
  await waitFor(() => expect(screen.getByRole("button", { name: "В папку" })).toBeEnabled());
  expect(screen.getByText("Выбрано 2")).toBeVisible();
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(undo ? 2 : 1);
  expect(cursors).toEqual(["second"]);
});

test("while the service applies a filter the previous list and menu stay in place", async () => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  server.use(
    http.get("/api/v1/records", async ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (!q.has("tag")) return HttpResponse.json({ items: [a, b], total: 2 });
      calls.push("list");
      await gate;
      return HttpResponse.json({ items: [a], total: 1 });
    }),
    http.get("/api/v1/records/counts", async ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (q.get("by") === "status") return HttpResponse.json({ status: { items: [], more: false } });
      if (q.has("tag")) {
        calls.push("counts");
        await gate;
      }
      return HttpResponse.json({ tag: { items: [{ id: "эхо", n: 1 }], more: false } });
    }),
  );
  await renderWithApp(<FilterHarness />);
  await screen.findByText("2 записи");
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  await user.click(await screen.findByRole("option", { name: "Тег" }));
  try {
    await user.click(await screen.findByRole("option", { name: "эхо" }));
    await waitFor(() => expect(calls).toEqual(expect.arrayContaining(["list", "counts"])));
    expect(screen.getByRole("option", { name: "эхо ✓" })).toHaveTextContent("1");
    expect(screen.getByText(b.label, { selector: ".rowgrid__title" })).toBeVisible();
  } finally {
    release();
  }
  await user.keyboard("{Escape}");
  await screen.findByText("1 запись");
  expect(screen.queryByText(b.label, { selector: ".rowgrid__title" })).toBeNull();
});

test("Find keeps the focused subject and its matches while the new counts load", async () => {
  const user = userEvent.setup();
  const id = newId("atm");
  const other = newId("atm");
  const started = vi.fn();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get("/api/v1/records/counts", async ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (q.get("by") === "status") return HttpResponse.json({ status: { items: [], more: false } });
      const chosen = q.get("subject") === id;
      if (chosen) {
        started();
        await gate;
      }
      if (!q.has("q")) {
        const items = [{ id: newId("atm"), name: "Река", n: 4 }];
        return HttpResponse.json({ subject: { items, more: true } });
      }
      const items = [
        { id, name: "Озеро", n: chosen ? 2 : 3 },
        { id: other, name: "Озеро в лесу", n: 1 },
      ];
      return HttpResponse.json({ subject: { items, more: false } });
    }),
    http.get("/api/v1/records/:ref", async () => {
      await gate;
      return HttpResponse.json({ ...Object.values(db.views)[0], payload: { label: { ru: "Озеро" } } });
    }),
  );
  await renderWithApp(<FilterHarness />);
  await screen.findByText("30 записей");
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  await user.click(await screen.findByRole("option", { name: "О чём" }));
  await user.type(await screen.findByRole("textbox", { name: "Найти" }), "озер");
  const pressed = await screen.findByRole("option", { name: "Озеро" });
  try {
    pressed.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(started).toHaveBeenCalled());
    expect(screen.getByRole("option", { name: "Озеро ✓" })).toHaveFocus();
    expect(pressed).toHaveTextContent("3");
    expect(screen.getByRole("option", { name: "Озеро в лесу" })).toBeVisible();
  } finally {
    release();
  }
  await waitFor(() => expect(pressed).toHaveTextContent("2"));
  expect(pressed).toHaveFocus();
});

test("a tick on the first page works while More is fetching the next page", async () => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  const items = Array.from({ length: 40 }, (_, i) => ({ ...a, ref: newId("atm"), label: `Строка ${i}` }));
  const started = vi.fn();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get("/api/v1/records", async ({ request }) => {
      if (!new URL(request.url).searchParams.has("cursor")) {
        return HttpResponse.json({ items, total: 41, next_cursor: "more" });
      }
      started();
      await gate;
      return HttpResponse.json({ items: [b], total: 41, next_cursor: null });
    }),
  );
  await renderWithApp(<FilterHarness />);
  const tick = () => screen.getByRole("checkbox", { name: "Выбрать «Строка 0»" });
  try {
    await user.click(await screen.findByRole("button", { name: "Ещё 1" }));
    await waitFor(() => expect(started).toHaveBeenCalled());
    await user.click(tick());
    expect(tick()).toBeChecked();
    expect(screen.getByText("Выбрано 1")).toBeVisible();
  } finally {
    release();
  }
  await screen.findByText(b.label, { selector: ".rowgrid__title" });
  expect(tick()).toBeChecked();
});

test("a click on a waiting row keeps the ticks and never opens a record while choosing", async () => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = vi.fn();
  server.use(
    http.get("/api/v1/records", async ({ request }) => {
      if (!new URL(request.url).searchParams.has("tag")) {
        started();
        await gate;
      }
      return HttpResponse.json({ items: [a, b], total: 2 });
    }),
  );
  const { router } = await renderWithApp(<FilterHarness initial={{ tag: ["выбор"] }} />, "/records");
  await user.click(await screen.findByRole("checkbox", { name: `Выбрать «${a.label}»` }));
  try {
    await user.click(screen.getByRole("button", { name: /Убрать фильтр «#выбор/ }));
    await waitFor(() => expect(started).toHaveBeenCalled());
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    await user.click(screen.getByText(b.label, { selector: ".rowgrid__title" }));
    expect(router.state.location.pathname).toBe("/records");
    expect(screen.getByRole("checkbox", { name: `Выбрать «${a.label}»` })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: `Выбрать «${b.label}»` })).not.toBeChecked();
  } finally {
    release();
  }
  await waitFor(() => expect(screen.getByRole("button", { name: "В папку" })).toBeEnabled());
});

test("one program choice finds the records of both members", async () => {
  const user = userEvent.setup();
  const [a, b, c] = active();
  if (!a || !b || !c) throw new Error("нет образцов");
  db.records = [
    { ...a, credit: { writer: "model:codex.anna" } },
    { ...b, credit: { writer: "model:codex.lev" } },
    { ...c, credit: { writer: "model:codex-2" } },
  ];
  await renderWithApp(<FilterHarness />);
  await screen.findByText("3 записи");
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  await user.click(await screen.findByRole("option", { name: "Автор" }));
  const program = await screen.findByRole("option", { name: "Codex" });
  expect(program).toHaveTextContent("2");
  await user.click(program);
  await user.keyboard("{Escape}");
  await screen.findByText("2 записи");
  expect(screen.getByText(a.label, { selector: ".rowgrid__title" })).toBeVisible();
  expect(screen.getByText(b.label, { selector: ".rowgrid__title" })).toBeVisible();
  expect(screen.queryByText(c.label, { selector: ".rowgrid__title" })).toBeNull();
});

test("an unknown writer and the person who imported the record are separate choices", async () => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  const imported = { ...a, agent: "person:vera", credit: { writer: null } };
  const signed = { ...b, agent: "person:vera", credit: { writer: "person:vera" } };
  db.records = [imported, signed];
  await renderWithApp(<FilterHarness />);
  await screen.findByText("2 записи");
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  await user.click(await screen.findByRole("option", { name: "Автор" }));
  const unknown = await screen.findByRole("option", { name: "Автор неизвестен" });
  expect(screen.getByRole("option", { name: "vera" })).toBeVisible();
  await user.click(unknown);
  await user.keyboard("{Escape}");
  await screen.findByText("1 запись");
  expect(screen.getByText(a.label, { selector: ".rowgrid__title" })).toBeVisible();
  expect(screen.queryByText(b.label, { selector: ".rowgrid__title" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Автор: Автор неизвестен" }));
  await user.click(await screen.findByRole("option", { name: "vera" }));
  await user.click(screen.getByRole("option", { name: "Автор неизвестен ✓" }));
  await user.keyboard("{Escape}");
  expect(await screen.findByText(b.label, { selector: ".rowgrid__title" })).toBeVisible();
  expect(screen.getByText("1 запись")).toBeVisible();
  expect(screen.queryByText(a.label, { selector: ".rowgrid__title" })).toBeNull();
});

test("a words chip searches titles and opens a long list of tags without focusing Find", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  first.tags = Array.from({ length: 21 }, (_, i) => `место-${i}`);
  await renderWithApp(<FilterHarness initial={{ words: "метеостанция" }} />);
  await screen.findByText("1 запись");
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  await user.click(await screen.findByRole("option", { name: "Тег" }));
  const find = await screen.findByRole("textbox", { name: "Найти" });
  expect(find).not.toHaveFocus();
  await user.type(find, "место-20");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Escape}");
  expect(find).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Назад" }));
  expect(await screen.findByRole("option", { name: "Дата" })).toBeVisible();
});

test("an empty folder offers writing, a filtered list offers clearing", async () => {
  const user = userEvent.setup();
  const empty = await renderWithApp(<RecordList folder="Новая" title="Новая" onFilter={() => {}} />);
  expect(await screen.findByRole("button", { name: "Новая запись" })).toBeVisible();
  expect(screen.queryByText("0 записей")).toBeNull();
  expect(screen.queryByText("Фильтры")).toBeNull();
  empty.unmount();
  await renderWithApp(<FilterHarness initial={{ tag: ["нет такого"] }} />);
  expect(await screen.findByText("Таких записей нет")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Убрать фильтры" }));
  expect(await screen.findByText("30 записей")).toBeInTheDocument();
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
  await renderWithApp(
    <>
      <Mine seen={(author) => seen.push(author)} />
      <UndoToasts />
    </>,
  );
  await user.click(await screen.findByRole("button", { name: /«Я»/ }));
  expect(screen.queryByRole("button", { name: /«Я»/ })).not.toBeInTheDocument();
  expect(seen).toEqual([undefined]);
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByRole("button", { name: /«Я»/ })).toBeVisible();
  expect(seen).toEqual([undefined, "mine"]);
});

test("выбор: флажок и Shift — диапазон; «Выбрать все N» и перенос списком одним запросом", async () => {
  const user = userEvent.setup();
  const total = active().length;
  await renderWithApp(<FilterHarness />);
  const rows = await screen.findAllByRole("checkbox", { name: /^Выбрать «/ });
  await user.click(rows[0] as HTMLElement);
  await user.keyboard("{Shift>}");
  await user.click(rows[3] as HTMLElement);
  await user.keyboard("{/Shift}");
  const bar = screen.getByRole("toolbar", { name: "Выбранные записи" });
  expect(within(bar).getByText("Выбрано 4")).toBeInTheDocument();
  await user.click(within(bar).getByRole("button", { name: `Выбрать все ${total}` }));
  expect(within(bar).getByText(`Выбрано ${total}`)).toBeInTheDocument();
  await user.click(await within(bar).findByRole("button", { name: "В папку" }));
  const dlg = await screen.findByRole("dialog", { name: new RegExp(`^Перенести ${total} `) });
  await user.click(await within(dlg).findByRole("row", { name: "Архив" }));
  await user.click(within(dlg).getByRole("button", { name: "Перенести" }));
  await waitFor(() => expect(active().every((r) => r.folder === "Архив")).toBe(true));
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
  expect(bar.getByRole("button", { name: "Скачать" })).toBeInTheDocument();
  expect(bar.queryByRole("button", { name: "Тег" })).toBeNull();
  expect(first?.closest("li")).not.toHaveAttribute("draggable", "true");
  await waitFor(() => expect(bar.queryByRole("button", { name: "В папку" })).toBeNull());
});

test.each(["Скачать", "В папку"])("«%s» returns focus to its button during exit", async (name) => {
  const user = userEvent.setup();
  await renderWithApp(<FilterHarness />);
  const [first] = await screen.findAllByRole("checkbox", { name: /^Выбрать «/ });
  await user.click(first as HTMLElement);
  const bar = within(screen.getByRole("toolbar", { name: "Выбранные записи" }));
  const opener = await bar.findByRole("button", { name });
  await user.click(opener);
  const dialog = await screen.findByRole("dialog");
  const leave = holdLeaving();
  await user.keyboard("{Escape}");
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  expect(opener).toHaveFocus();
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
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

function tagView(ref: string, payload: object, revision = 1) {
  const view = db.views[ref] ?? Object.values(db.views)[0];
  if (!view) throw new Error("нет образцов");
  return HttpResponse.json({ ...view, ref, revision, payload });
}

function submitted(id: string, refs: string[]) {
  const records = refs.map((ref) => ({ ref, record_id: ref.slice(4), target: "atom" }));
  return HttpResponse.json({ changeset_id: id, complete: true, records, queued: [], report: {} });
}

function reverted(id: string) {
  return HttpResponse.json({
    changeset_id: newId("obj"),
    reverted: id,
    retired: [],
    restored: [],
    declined: [],
    skipped: [],
    links: 0,
  });
}

test("Tag keeps the body, existing tags and base revision, then Undo restores the tick", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  const payload = { kind: "note", tags: ["лист"], body: { ru: "Текст" } };
  const batch = newId("obj");
  const submit = vi.fn();
  const undo = vi.fn();
  server.use(
    http.get("/api/v1/records/:ref", () => tagView(first.ref, payload, 3)),
    http.post("/api/v1/submit", async ({ request }) => {
      submit(await request.json());
      return submitted(batch, [first.ref]);
    }),
    http.post("/api/v1/changesets/:id/revert", ({ params }) => {
      undo(params.id);
      return reverted(String(params.id));
    }),
  );
  await renderWithApp(<FilterHarness />);
  await user.click(await screen.findByRole("checkbox", { name: `Выбрать «${first.label}»` }));
  await user.click(await screen.findByRole("button", { name: "Тег" }));
  await user.type(await tagField(), "папка{Enter}");
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByText("#папка");
  await user.click(within(dialog).getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Тег добавлен: 1")).toBeVisible();
  expect(submit).toHaveBeenCalledWith({
    proposals: [
      {
        target: "atom",
        record_id: first.ref.slice(4),
        base_revision: 3,
        payload: { ...payload, tags: ["лист", "папка"] },
      },
    ],
  });
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByText("Выбрано 1")).toBeInTheDocument();
  expect(undo).toHaveBeenCalledWith(batch);
});

test("Tag submits one packet per crystal, counts a refusal and undoes both successful packets", async () => {
  const user = userEvent.setup();
  connectTeam();
  const [a, b, c, d] = db.records;
  if (!a || !b || !c || !d) throw new Error("нет образцов");
  const other = "0193b7c2-0000-7000-8000-0000000000d2";
  db.crystals.push({ id: other, name: "Папирус", main: false, created_at: "2026-12-01T10:00:00Z" });
  db.placement[b.ref] = other;
  db.placement[c.ref] = TEAM;
  const own = newId("obj");
  const cloud = newId("obj");
  const packets: string[][] = [];
  const undone: string[] = [];
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) => tagView(String(params.ref), { kind: "note" })),
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: { record_id: string }[] };
      const refs = proposals.map((p) => `atm:${p.record_id}`);
      packets.push(refs);
      if (refs.includes(b.ref)) return problem(409, "version_conflict");
      return submitted(refs.includes(c.ref) ? cloud : own, refs);
    }),
    http.post("/api/v1/changesets/:id/revert", ({ params }) => {
      undone.push(String(params.id));
      return reverted(String(params.id));
    }),
  );
  await renderWithApp(<FilterHarness />);
  for (const r of [a, b, c, d])
    await user.click(await screen.findByRole("checkbox", { name: `Выбрать «${r.label}»` }));
  await user.click(screen.getByRole("button", { name: "Тег" }));
  await user.type(await tagField(), "папка{Enter}");
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByText("#папка");
  await user.click(within(dialog).getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Тег добавлен: 3 · Пропущено: 1")).toBeVisible();
  expect(packets).toEqual([[a.ref, d.ref], [b.ref], [c.ref]]);
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByText("Выбрано 4")).toBeVisible();
  expect(undone).toEqual([own, cloud]);
});

test("Tag limits each packet to 50 records and 900 kB including non-ASCII text", async () => {
  const user = userEvent.setup();
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  const rows = Array.from({ length: 53 }, (_, i) => ({ ...first, ref: newId("atm"), label: `Шаг ${i}` }));
  db.records.splice(0, db.records.length, ...rows);
  const sizes: number[] = [];
  const packets: string[][] = [];
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) => {
      const i = rows.findIndex((r) => r.ref === params.ref);
      const body = "я".repeat(i === 52 ? 450_000 : i >= 50 ? 230_000 : 1);
      return tagView(String(params.ref), { kind: "note", body });
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      const json = await request.text();
      sizes.push(new TextEncoder().encode(json).length);
      const { proposals } = JSON.parse(json) as { proposals: { record_id: string }[] };
      const refs = proposals.map((p) => `atm:${p.record_id}`);
      packets.push(refs);
      return submitted(newId("obj"), refs);
    }),
  );
  await renderWithApp(<FilterHarness />);
  await screen.findByText("53 записи");
  await user.click(screen.getByRole("button", { name: "Выбрать записи" }));
  await user.click(screen.getByRole("button", { name: "Выбрать все 53" }));
  await user.click(screen.getByRole("button", { name: "Тег" }));
  await user.type(await tagField(), "папка{Enter}");
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByText("#папка");
  await user.click(within(dialog).getByRole("button", { name: "Добавить" }));
  await screen.findByText("Тег добавлен: 52 · Пропущено: 1", {}, { timeout: 5000 });
  expect(packets.map((p) => p.length)).toEqual([50, 1, 1]);
  expect(packets.flat()).toEqual(rows.slice(0, 52).map((r) => r.ref));
  expect(Math.max(...sizes)).toBeLessThanOrEqual(900_000);
  expect(screen.getByRole("alert")).toHaveTextContent("Слишком большой файл или запрос.");
});

test("Tag shows a refusal once and retains the selection when no records were written", async () => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) =>
      params.ref === a.ref ? problem(409, "version_conflict") : tagView(b.ref, { kind: "note" }),
    ),
    http.post("/api/v1/submit", () => problem(409, "version_conflict")),
  );
  await renderWithApp(<FilterHarness />);
  for (const r of [a, b])
    await user.click(await screen.findByRole("checkbox", { name: `Выбрать «${r.label}»` }));
  await user.click(screen.getByRole("button", { name: "Тег" }));
  await user.type(await tagField(), "папка{Enter}");
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByText("#папка");
  await user.click(within(dialog).getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Пропущено: 2")).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent("Изменилось. Откройте снова.");
  expect(screen.getByText("Выбрано 2")).toBeVisible();
});

test("put away reports the skipped part, rolls back only done and restores the ticks", async () => {
  const user = userEvent.setup();
  const [a, b] = db.records;
  if (!a || !b) throw new Error("нет образцов");
  db.session.local = true;
  db.busy.push(b.ref);
  const was = a.status;
  await renderWithApp(<FilterHarness />);
  for (const r of [a, b])
    await user.click(await screen.findByRole("checkbox", { name: `Выбрать «${r.label}»` }));
  const bar = screen.getByRole("toolbar");
  await user.click(within(bar).getByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Убрать записи" }));
  expect(await screen.findByText("Убрано: 1 запись · Пропущено: 1")).toBeVisible();
  expect(await screen.findByText("29 записей")).toBeVisible();
  expect(a.status).toBe("deprecated");
  await user.tab();
  expect(screen.getByRole("button", { name: "Отменить" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByText("Выбрано 2")).toBeVisible();
  expect(a.status).toBe(was);
  expect(screen.queryByText("Пропущено: 1")).toBeNull();
});

test("a superseded record without a merge link is simply put away", async () => {
  await renderWithApp(<FilterHarness initial={{ away: true }} />);
  expect(await screen.findByText("Убрана")).toBeVisible();
  expect(screen.queryByText("Объединена")).toBeNull();
});

test("put-away rows include joined records, with only Bring back", async () => {
  const joined = db.records.find((r) => r.status === "superseded");
  if (!joined) throw new Error("нет образцов");
  joined.merged = true;
  db.session.local = true;
  const user = userEvent.setup();
  await renderWithApp(<FilterHarness />);
  await user.click(await screen.findByRole("button", { name: "Фильтры" }));
  await user.click(await screen.findByRole("option", { name: /Убранные/ }));
  expect(await screen.findByText("Объединена")).toBeVisible();
  await user.click(screen.getByRole("checkbox"));
  expect(screen.queryByRole("button", { name: "Тег" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByText("Запись вернулась")).toBeVisible();
  expect(await screen.findByText("Таких записей нет")).toBeVisible();
});

test("put away hides a record from kind choices and the view dates it until it returns", async () => {
  const first = db.records[0];
  if (!first) throw new Error("нет образцов");
  const body = { refs: [first.ref] };
  await expect(api.POST("/records/away", { body })).rejects.toMatchObject({ code: "person_required" });
  db.session.role = "member";
  await expect(api.POST("/records/back", { body })).rejects.toMatchObject({ code: "off_in_team" });
  delete db.session.role;
  db.session.local = true;
  const { client } = await renderWithApp(<UndoToasts />);
  const kind = q.ofKind(first.kind_or_class);
  const view = q.record(first.ref);
  expect(data(await api.POST("/records/away", { body })).done).toEqual(body.refs);
  expect((await client.fetchQuery(view)).away_at).toBeTruthy();
  expect((await client.fetchQuery(kind)).some((r) => r.ref === first.ref)).toBe(false);
  expect(data(await api.POST("/records/back", { body })).done).toEqual(body.refs);
  expect((await client.fetchQuery(view)).away_at).toBeUndefined();
  await client.invalidateQueries({ queryKey: kind.queryKey });
  expect((await client.fetchQuery(kind)).some((r) => r.ref === first.ref)).toBe(true);
});

test("the mock skips a cloud record and separates a joined one in the same request", async () => {
  connectTeam();
  db.session.local = true;
  const cloud = db.records[0];
  const joined = db.records.find((r) => r.status === "superseded");
  if (!cloud || !joined) throw new Error("нет образцов");
  db.placement[cloud.ref] = TEAM;
  joined.merged = true;
  const body = { refs: [cloud.ref, joined.ref] };
  expect(data(await api.POST("/records/back", { body }))).toEqual({
    done: [joined.ref],
    skipped: [{ ref: cloud.ref, why: "cloud" }],
  });
  expect(joined.status).toBe("verified");
  expect(joined.merged).toBeUndefined();
});
