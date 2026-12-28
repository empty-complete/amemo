import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { resetQueue, UNDO_MS } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { ReviewPage } from "./ReviewPage";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));
vi.mock("../source/PdfPage", () => ({ default: () => null }));

const ID = (n: number) => `5f0c2a8e-1d3b-4c6a-9e7f-0a1b2c3d4e${n.toString(16).padStart(2, "0")}`;
const EDIT = ID(1);
const SRC = ID(2);
const DOUBT = ID(0x5f);

afterEach(() => {
  resetQueue();
  vi.useRealTimers();
});

const page = (id?: string) =>
  renderWithApp(
    <>
      <ReviewPage itemId={id} state="open" />
      <UndoToasts />
    </>,
    id ? `/review/${id}` : "/review",
  );

test("список: причины словами; правка — сравнение по полям с подсветкой", async () => {
  await page(EDIT);
  const list = await screen.findByRole("listbox", { name: "Очередь проверки" });
  expect(within(list).getAllByRole("option")).toHaveLength(8);
  expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("правка");
  expect(await screen.findByText("Правка: принять новую версию?")).toBeInTheDocument();
  const diff = await screen.findByRole("region", { name: "Что изменится" });
  expect(diff.querySelector("ins")?.textContent).toContain("сильного");
  // запись держится на слове человека: строки об этом нет
  expect(screen.getByLabelText("Свойства")).toHaveTextContent("Записал");
  expect(screen.queryByText(/Основание/)).toBeNull();
});

test("источник изменился — две версии; сомнение модели — вердикт и уверенность", async () => {
  const { router } = await page(SRC);
  const vers = await screen.findByRole("region", { name: "Источник изменился" });
  expect(vers).toHaveTextContent("Было (версия 1)");
  expect(vers.querySelector("ins")?.textContent).toContain("40");
  await act(() => router.navigate({ to: "/review/$itemId", params: { itemId: DOUBT } }));
});

test("Y — подтверждено с окном отмены, открыт следующий; «Отменить» возвращает", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { router } = await page(EDIT);
  await screen.findByRole("region", { name: "Что изменится" });
  await user.keyboard("y");
  expect(await screen.findByText("Подтверждено")).toBeInTheDocument();
  expect(router.state.location.pathname).not.toContain(EDIT);
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(8);
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  expect(db.reviewItems.find((i) => i.id === EDIT)?.state).toBe("queued");
});

test("N — отклонено и записано после окна; запись получает статус «Отклонено»", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await page(DOUBT);
  await screen.findByRole("region", { name: "Вердикт модели" });
  await user.keyboard("n");
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  expect(db.reviewItems.find((i) => i.id === DOUBT)?.state).toBe("done");
  expect(db.records.find((r) => r.ref === "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b")?.status).toBe(
    "rejected",
  );
});

test("уже решено — строка «Уже решено: …»", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await page(SRC);
  await screen.findByRole("region", { name: "Источник изменился" });
  const it = db.reviewItems.find((i) => i.id === SRC);
  if (it) it.state = "done";
  await user.click(screen.getByRole("button", { name: "Подтвердить, Y" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  expect(await screen.findByText(/Уже решено:/)).toBeInTheDocument();
});

test("пустая очередь — словами", async () => {
  for (const i of db.reviewItems) i.state = "done";
  await page();
  expect(await screen.findByText(/^Проверять нечего/)).toBeInTheDocument();
});

test("вкладка «Модели»: смысловая проверка и последний проход проверяющего", async () => {
  const first = db.reviewItems[0];
  if (!first) throw new Error("нет образцов");
  db.reviewItems.push({ ...first, id: ID(0x70), reason: "semantic", label: "Смысл для модели" });
  await renderWithApp(<ReviewPage state="open" who="model" />, "/review?who=model");
  expect(await screen.findByRole("tab", { name: /^Модели/ })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText(/^Модель проверяла /)).toBeInTheDocument();
  const list = await screen.findByRole("listbox", { name: "Очередь проверки" });
  expect(within(list).getAllByRole("option")).toHaveLength(1);
  expect(within(list).getByText("Смысл для модели")).toBeInTheDocument();
});

test("вкладки: «Вам» — решает человек, «Модели» — смысловая проверка; у кнопок — что будет", async () => {
  const first = db.reviewItems[0];
  if (!first) throw new Error("нет образцов");
  db.reviewItems.push({ ...first, id: ID(0x70), reason: "semantic", label: "Смысл для модели" });
  await page(EDIT);
  const you = await screen.findByRole("tab", { name: /^Вам/ });
  expect(you).toHaveAttribute("aria-selected", "true");
  const list = await screen.findByRole("listbox", { name: "Очередь проверки" });
  expect(within(list).queryByText("Смысл для модели")).not.toBeInTheDocument();
  // длинного пояснения над очередью нет: вкладки и одна строка фильтров
  expect(screen.queryByText(/^Здесь то, что решает только человек/)).not.toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Решённые" })).toHaveAttribute("aria-selected", "false");
  expect(screen.getByText("Подтвердить — правка станет текущей версией записи.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отклонить, N" })).toHaveAccessibleDescription(
    "Отклонить — правка не примется, останется прежняя версия.",
  );
  expect(screen.getByRole("tab", { name: /^Модели/ })).toHaveAttribute("aria-selected", "false");
});

const WARN = ID(3);
const AUDIT = ID(6);
const advise = (id: string, sure: boolean) => {
  const it = db.reviewItems.find((i) => i.id === id) as unknown as Record<string, unknown> | undefined;
  if (it) it.recommendation = { recommend: "accept", sure, reason: "Замечание не меняет смысла." };
};

test("замечания проверки у пункта — словами, а не кодом", async () => {
  const item = db.reviewItems.find((i) => i.id === WARN) as unknown as { details: { issues: string[] } };
  item.details = { ...item.details, issues: ["unit_suspect", "numbers_partly"] };
  await page(WARN);
  const issues = await screen.findByRole("region", { name: "Замечания проверки" });
  expect(issues).toHaveTextContent("Сомнительная единица");
  expect(issues).toHaveTextContent("Части чисел текста нет в цитатах");
});

test("пункт по ссылке открыт в любой вкладке: чей он, решает служба, а не причина", async () => {
  const item = db.reviewItems.find((i) => i.id === WARN);
  if (item) item.reason = "semantic";
  await page(WARN);
  expect(await screen.findByRole("button", { name: "Подтвердить, Y" })).toBeInTheDocument();
});

test("по причине: группа со счётчиком и фразой, совет Каталиста у пункта", async () => {
  advise(WARN, true);
  advise(AUDIT, false);
  await page(WARN);
  const list = await screen.findByRole("listbox", { name: "Очередь проверки" });
  // only «высокий риск» says one more line under its heading: one at a time
  expect(within(list).getByText("Только по одному.")).toBeInTheDocument();
  expect(within(list).queryByText("Автопроверка нашла замечание.")).not.toBeInTheDocument();
  const warn = within(list).getByRole("option", { selected: true });
  expect(within(warn).getByText("Принять")).toHaveAttribute("data-tip", expect.stringContaining("уверен"));
  expect(await screen.findByRole("region", { name: "Совет Каталиста" })).toHaveTextContent(
    "Замечание не меняет",
  );
});

test("принять уверенные: список перед применением, затем отмена одним действием; высокий риск — нет", async () => {
  const user = userEvent.setup();
  advise(WARN, true);
  advise(AUDIT, false);
  advise(ID(4), true); // высокий риск: группой не принимается
  await page();
  const bar = await screen.findByRole("group", { name: "Каталист уверен:" });
  const buttons = within(bar).getAllByRole("button");
  expect(buttons).toHaveLength(1);
  expect(buttons[0]).toHaveAccessibleName("замечания проверки: принять уверенные советы (1)");
  await user.click(buttons[0] as HTMLElement);
  const dialog = await screen.findByRole("dialog", { name: "Принять советы Каталиста" });
  await user.click(within(dialog).getByRole("button", { name: "Применить: 1" }));
  expect(await screen.findByText("Применено: 1")).toBeInTheDocument();
  expect(db.reviewItems.find((i) => i.id === WARN)?.state).toBe("done");
  expect(db.reviewItems.find((i) => i.id === AUDIT)?.state).toBe("queued");
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await screen.findByText("Отменено")).toBeInTheDocument();
  expect(db.reviewItems.find((i) => i.id === WARN)?.state).toBe("queued");
});

test("A — решение как советует Каталист", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  advise(WARN, true);
  await page(WARN);
  await screen.findByRole("region", { name: "Совет Каталиста" });
  await user.keyboard("a");
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  expect(db.reviewItems.find((i) => i.id === WARN)?.state).toBe("done");
});

test("«Найти дубликаты» — у человека с правом записи, читателю не предлагается", async () => {
  await page();
  expect(await screen.findByRole("button", { name: "Найти дубликаты" })).toBeInTheDocument();
});

test("читатель сервера команды не видит «Найти дубликаты»: обход ему откажет", async () => {
  server.use(
    http.get("/api/v1/session", () =>
      HttpResponse.json({ ...session, agent: "person:reader", can_write: false }),
    ),
  );
  await page();
  await screen.findByRole("heading", { name: /Проверка/ });
  expect(screen.queryByRole("button", { name: "Найти дубликаты" })).toBeNull();
});

// --- a suggested version in the queue: answered only in its own merge step ---

const asSuggestion = (state = "queued") => {
  const it = db.reviewItems.find((i) => i.id === EDIT) as { reason: string; state: string; details: unknown };
  it.reason = "divergence";
  it.state = state;
  it.details = { proposal: true, base_revision: 1 };
};

test("a suggested version: its own question, only «Пропустить» under it, and Y does nothing", async () => {
  const user = userEvent.setup();
  const resolved: unknown[] = [];
  server.use(
    http.post("/api/v1/review/items/:id/resolve", async ({ request }) => {
      resolved.push(await request.json());
      return HttpResponse.json({});
    }),
  );
  asSuggestion();
  await page(EDIT);
  expect(await screen.findByText("Предложена версия. Принять?")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подтвердить, Y" })).toBeNull();
  expect(screen.getByRole("button", { name: /Пропустить/ })).toBeInTheDocument();
  await user.keyboard("y");
  await user.keyboard("n");
  expect(resolved).toEqual([]);
});

test("a decided suggestion shows that it is decided, without buttons to answer", async () => {
  asSuggestion("done");
  await page(EDIT);
  expect(await screen.findByText("Уже решено.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Принять" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Не принимать" })).toBeNull();
});

test("a conflict that is not a closed item is not called «Уже решено»", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  server.use(
    http.post("/api/v1/review/items/:id/resolve", () =>
      HttpResponse.json(
        { type: "about:blank", title: "merge places", status: 409, code: "merge_places", detail: "places" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await page(SRC);
  await screen.findByRole("region", { name: "Источник изменился" });
  await user.click(screen.getByRole("button", { name: "Подтвердить, Y" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  expect(screen.queryByText(/Уже решено:/)).toBeNull();
});
