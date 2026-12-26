import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { resetDerived } from "../../mocks/handlers-derived";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { RecordPage } from "./RecordPage";
import { parts, requestKey, segments } from "./segments";

vi.mock("../source/PdfPage", () => ({ default: () => <div>PDF</div> }));

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail: code },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

beforeEach(() => resetDerived());
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

async function openMenu(item: string) {
  await screen.findByRole("heading", { level: 1 });
  await userEvent.click(await screen.findByRole("button", { name: "Ещё" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
  return screen.findByRole("dialog");
}

test("fragments are code-point offsets and parts follow the cuts", () => {
  const text = "😀 Первое. Второе!\nТретье";
  const segs = segments(text);
  expect(segs.map((s) => s.quote)).toEqual(["😀 Первое.", "Второе!", "Третье"]);
  expect(Array.from(text).slice(segs[1]?.start, segs[1]?.end).join("")).toBe("Второе!");
  const p = parts(text, segs, new Set([1]));
  expect(p.map((x) => x.quote)).toEqual(["😀 Первое. Второе!", "Третье"]);
  expect(parts(text, segs, new Set([0, 1]), new Set([1])).map((x) => x.quote)).toEqual([
    "😀 Первое.",
    "Третье",
  ]);
  const k = requestKey("split", { a: 1 }, "1234abcd-xx");
  expect(k).toMatch(/^[A-Za-z0-9:_.-]{8,200}$/);
  expect(requestKey("split", { a: 1 }, "1234abcd-xx")).toBe(k);
  expect(requestKey("split", { a: 2 }, "1234abcd-xx")).not.toBe(k);
});

test("reading stays uncluttered: no section until something is split or grouped", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await screen.findByRole("region", { name: "Связи" });
  expect(screen.queryByRole("region", { name: "Части и группы" })).not.toBeInTheDocument();
});

test("split: exact fragments, qualifier in the part text, preview, apply, parent and child links, undo", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const dialog = await openMenu("Разделить на части…");
  const fragments = within(dialog).getByRole("list", { name: "Фрагменты исходного текста" });
  expect(within(fragments).getByText("Проверить крепление.")).toBeInTheDocument();
  const second = within(dialog).getByRole("textbox", { name: "Часть 2" });
  await userEvent.clear(second);
  await userEvent.type(second, "После испытания крепления сравнить два покрытия.");
  await userEvent.click(within(dialog).getByRole("button", { name: "Проверить" }));
  const preview = await within(dialog).findByRole("region", { name: "Проверка перед разделением" });
  expect(within(preview).getByText("После испытания сравнить два покрытия.")).toBeInTheDocument();
  expect(within(preview).getByText("После испытания крепления сравнить два покрытия.")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "Разделить" }));
  expect(await within(dialog).findByText("Готово: 2 новые части")).toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: "Проверить крепление." })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/atom\/atm/),
  );
  await userEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  const section = await screen.findByRole("region", { name: "Части и группы" });
  expect(section).toHaveTextContent(/Разделена на 2 части из версии 1/);
  await userEvent.click(within(section).getByRole("button", { name: "Отменить разделение" }));
  expect(await within(section).findByText(/Разделение отменено: 2 части/)).toBeInTheDocument();
  await waitFor(() => expect(section).toHaveTextContent(/Разделение версии 1 отменено/));
});

test("split refused: 403 for a non-owner and 409 for a stale revision are explained", async () => {
  server.use(http.post("/api/v1/records/:ref/split", () => problem(403, "forbidden")));
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const dialog = await openMenu("Разделить на части…");
  await userEvent.click(within(dialog).getByRole("button", { name: "Проверить" }));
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
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const dialog = await openMenu("Собрать группу…");
  await userEvent.type(within(dialog).getByRole("textbox", { name: "Название" }), "Обогрев");
  await userEvent.type(within(dialog).getByRole("textbox", { name: "Почему вместе" }), "Вопрос и ответ");
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "Нужен ли обогрев В-2 зимой?" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Создать группу" }));
  const group = await screen.findByRole("dialog", { name: "Обогрев" });
  expect(group).toHaveTextContent("Вопрос и ответ");
  expect(within(group).getByText(/см\. также/)).toBeInTheDocument();
  expect(within(group).getByRole("link", { name: "Показать на карте" })).toHaveAttribute(
    "href",
    expect.stringContaining("molecule=0193b7c2"),
  );
  server.use(http.post("/api/v1/molecules/:id/dissolve", () => problem(409, "version_conflict")));
  await userEvent.type(within(group).getByRole("textbox", { name: /Причина/ }), "не нужна");
  await userEvent.click(within(group).getByRole("button", { name: "Распустить группу" }));
  expect(await within(group).findByText(/Группа изменилась/)).toBeInTheDocument();
  server.resetHandlers();
  await userEvent.click(within(group).getByRole("button", { name: "Распустить группу" }));
  expect(await within(group).findByText(/Группа распущена/)).toBeInTheDocument();
  expect(within(group).getByRole("button", { name: "Восстановить группу" })).toBeInTheDocument();
});

test("English labels", async () => {
  await i18n.changeLanguage("en");
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await screen.findByRole("heading", { level: 1 });
  await userEvent.click(await screen.findByRole("button", { name: "More" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Split into parts…" }));
  const dialog = await screen.findByRole("dialog", { name: "Split into parts" });
  expect(within(dialog).getByText(/The original stays whole/)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Check" })).toBeInTheDocument();
});
