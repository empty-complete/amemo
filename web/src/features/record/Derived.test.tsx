import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { i18n } from "../../app/i18n";
import { DERIVED_TEXT, resetDerived } from "../../mocks/handlers-derived";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { type DerivedDialog, DerivedWindows } from "./Derived";
import { RecordPage } from "./RecordPage";
import { requestKey, segments } from "./segments";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail: code },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

beforeEach(() => resetDerived());
afterEach(async () => {
  resetQueue();
  await i18n.changeLanguage("ru");
});

/** The page of a record, and a window of its parts as their line opens it: the line is there once it has parts. */
function Page({ first }: { first: DerivedDialog }) {
  const [dialog, setDialog] = useState(first);
  return (
    <>
      <RecordPage recordRef={A3} />
      <DerivedWindows recordRef={A3} dialog={dialog} onDialog={setDialog} />
      <UndoToasts />
    </>
  );
}

async function opened(first: DerivedDialog) {
  await renderWithApp(<Page first={first} />, `/atom/${A3}`);
  return screen.findByRole("dialog");
}

test("fragments are code-point offsets", () => {
  const text = "😀 Первое. Второе!\nТретье";
  const segs = segments(text);
  expect(segs.map((s) => s.quote)).toEqual(["😀 Первое.", "Второе!", "Третье"]);
  expect(Array.from(text).slice(segs[1]?.start, segs[1]?.end).join("")).toBe("Второе!");
  const k = requestKey("split", { a: 1 }, "1234abcd-xx");
  expect(k).toMatch(/^[A-Za-z0-9:_.-]{8,200}$/);
  expect(requestKey("split", { a: 1 }, "1234abcd-xx")).toBe(k);
  expect(requestKey("split", { a: 2 }, "1234abcd-xx")).not.toBe(k);
});

test("split in one press: exact fragments, a qualifier, links on the page and undo", async () => {
  server.use(http.get("/api/v1/records/:ref/links", () => HttpResponse.json([])));
  const dialog = await opened("split");
  // a record that is not cut says nothing about parts
  expect(screen.queryByText("Состоит из")).toBeNull();
  expect(within(dialog).getByRole("textbox", { name: "Часть 1" })).toHaveValue("Проверить крепление.");
  const second = within(dialog).getByRole("textbox", { name: "Часть 2" });
  await userEvent.clear(second);
  await userEvent.type(second, "После испытания крепления сравнить два покрытия.");
  // fewer than two parts are no split
  expect(within(dialog).queryByRole("button", { name: /^Убрать часть/ })).toBeNull();
  await userEvent.click(within(dialog).getByRole("button", { name: "Разделить" }));
  expect(await screen.findByText("Разделено на 2 записи")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const line = (await screen.findByText("Состоит из")).closest(".facts__row") as HTMLElement;
  expect(
    within(line)
      .getAllByRole("link")
      .map((a) => a.textContent),
  ).toEqual(["После испытания крепления сравнить два покрытия.", "Проверить крепление."]);
  await userEvent.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByText(/^Разделение отменено: 2 части/)).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Состоит из")).toBeNull());
});

test("× takes a part out, and a split that is begun asks before it closes", async () => {
  const text = `Крепление. ${DERIVED_TEXT}`;
  const parts = { as_parent: [], as_child: null, molecules: [], labels: {} };
  const view = { ref: A3, revision: 1, text, can_edit: true, ...parts };
  server.use(http.get("/api/v1/records/:ref/derived", () => HttpResponse.json(view)));
  const dialog = await opened("split");
  await userEvent.click(within(dialog).getByRole("button", { name: "Убрать часть 1" }));
  const texts = () =>
    within(dialog)
      .getAllByRole("textbox")
      .map((x) => (x as HTMLTextAreaElement).value);
  expect(texts()).toEqual(["Проверить крепление.", "После испытания сравнить два покрытия."]);
  await userEvent.type(within(dialog).getByRole("textbox", { name: "Часть 2" }), " Дважды.");
  await userEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Набранное пропадёт.");
  await userEvent.click(within(dialog).getByRole("button", { name: "Назад" }));
  expect(texts()[1]).toBe("После испытания сравнить два покрытия. Дважды.");
  await userEvent.click(within(dialog).getByRole("textbox", { name: "Часть 2" }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(within(dialog).getByText("Закрыть"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the window of the parts has time to leave", async () => {
  const dialog = await opened("split");
  const leave = holdLeaving();
  await userEvent.keyboard("{Escape}");
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
});

test("split refused: 403 for a non-owner and 409 for a stale revision are explained", async () => {
  server.use(http.post("/api/v1/records/:ref/split", () => problem(403, "forbidden")));
  const dialog = await opened("split");
  await userEvent.click(await within(dialog).findByRole("button", { name: "Разделить" }));
  expect(
    await within(dialog).findByText("Это может сделать только владелец кристалла, вошедший в него"),
  ).toBeInTheDocument();
  server.use(http.post("/api/v1/records/:ref/split", () => problem(409, "stale_revision")));
  await userEvent.click(within(dialog).getByRole("button", { name: "Разделить" }));
  expect(
    await within(dialog).findByText(/Запись изменилась. Откройте разделение заново/),
  ).toBeInTheDocument();
});

test("group: create from linked records, membership and reasoning, map link, stale version, dissolve", async () => {
  const dialog = await opened("group");
  await userEvent.type(within(dialog).getByRole("textbox", { name: "Название" }), "Обогрев");
  expect(dialog).toHaveAccessibleName("Новая группа");
  expect(within(dialog).getAllByRole("textbox")).toHaveLength(1);
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "Нужен ли обогрев В-2 зимой?" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Создать" }));
  const group = await screen.findByRole("dialog", { name: "Обогрев" });
  expect(within(group).queryByRole("textbox")).toBeNull();
  expect(within(group).getByRole("link", { name: "Показать на карте" })).toHaveAttribute(
    "href",
    expect.stringContaining("molecule=0193b7c2"),
  );
  server.use(http.post("/api/v1/molecules/:id/dissolve", () => problem(409, "version_conflict")));
  const pick = await within(group).findByRole("button", { name: /Добавить связанную запись/ });
  await userEvent.click(pick);
  const options = await screen.findAllByRole("option");
  await userEvent.click(options.at(-1) as HTMLElement);
  const members = await within(group).findByRole("list", { name: "Состав" });
  await waitFor(() => expect(within(members).getAllByRole("listitem")).toHaveLength(3));
  await userEvent.click(within(group).getByRole("button", { name: "Распустить группу" }));
  expect(await within(group).findByText(/Группа изменилась/)).toBeInTheDocument();
  server.resetHandlers();
  await userEvent.click(within(group).getByRole("button", { name: "Распустить группу" }));
  expect(await screen.findByText("Группа распущена")).toBeInTheDocument();
  const restored = vi.fn();
  server.use(
    http.post("/api/v1/molecules/:id/restore", async ({ request }) => {
      // The fixture reads the original request and restores the group at exactly this version.
      restored(await request.clone().json());
    }),
  );
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(restored).toHaveBeenCalledWith(expect.objectContaining({ version: 3 })));
});

test("English labels", async () => {
  await i18n.changeLanguage("en");
  await renderWithApp(<Page first="split" />, `/atom/${A3}`);
  const dialog = await screen.findByRole("dialog", { name: "Split into parts" });
  expect(within(dialog).getByRole("textbox", { name: "Part 1" })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Split" })).toBeInTheDocument();
});
