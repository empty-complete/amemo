import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DocumentsPage } from "./DocumentsPage";

const ID = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";
const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c1";
const TICKET = "0193b7c2-5e1a-7d40-9f2e-0000000000ff";
// a card made on «Добавить» (lit-15): its title comes from the PDF properties, the file name stays beside it
const ROW = {
  id: CARD,
  card: CARD,
  object: ID,
  version: 1,
  label: "Ветер в городе",
  name: "статья.pdf",
  type: "document",
  author: null,
  year: null,
  status: "draft",
  state: "in_place",
  kind: "file",
  size: 2400000,
  pages: 14,
  records: 0,
  proposals: 0,
  digest: null as string | null,
};

function mock(asked: unknown[]) {
  let rows: (typeof ROW)[] = [];
  server.use(
    http.get("/api/v1/documents", () => HttpResponse.json({ items: rows, cursor: null, no_card: 0 })),
    http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [] })),
    http.get("/api/v1/documents/held", () => HttpResponse.json({ count: 0, size: 0 })),
    http.get("/api/v1/documents/requests", () => HttpResponse.json({ items: [] })),
    http.post("/api/v1/documents/add", async ({ request }) => {
      asked.push(await request.json());
      rows = [ROW];
      return HttpResponse.json({
        added: [
          { id: ID, version: 1, name: "статья.pdf", created: true, changing: false, pages: 14, card: CARD },
        ],
        refused: [],
      });
    }),
  );
}

afterEach(() => {
  delete (window as { __TAURI__?: unknown }).__TAURI__;
  localStorage.clear();
});

test("в браузере «Добавить» берёт путь, запоминает папку, строка документа приходит «На месте»", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  expect(await screen.findByText("Документов нет.")).toBeInTheDocument();
  await user.type(screen.getByLabelText("Путь"), "C:\\Docs\\статья.pdf");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Добавлено: 1")).toBeInTheDocument();
  expect(asked).toEqual([{ paths: ["C:\\Docs\\статья.pdf"] }]);
  expect(await screen.findByRole("link", { name: "Ветер в городе" })).toBeInTheDocument();
  expect(screen.getByText("На месте")).toBeInTheDocument();
  expect(localStorage.getItem("amemo.remember.docs-folder")).toBe("C:\\Docs\\");
});

test("в приложении поля пути нет: окно выбора отдаёт странице только билет", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const invoke = vi.fn().mockResolvedValue(TICKET);
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Добавлено: 1")).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("pick_documents", { kind: "files" });
  expect(asked).toEqual([{ ticket: TICKET }]);
  expect(screen.queryByLabelText("Путь")).toBeNull();
});

test("в приложении DOI из поля заводит карточку без файла, пустое поле открывает окно (5.6)", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const invoke = vi.fn().mockResolvedValue(TICKET);
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  localStorage.setItem("amemo.remember.docs-folder", "C:\\Docs\\");
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  const field = await screen.findByLabelText("DOI, ISBN");
  expect(field).toHaveValue("");
  await user.type(field, "978-5-02-038221-4{Enter}");
  await waitFor(() => expect(asked).toEqual([{ identifier: "978-5-02-038221-4" }]));
  await waitFor(() => expect(field).toHaveValue(""));
  expect(invoke).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(asked[1]).toEqual({ ticket: TICKET });
});

test("в приложении текст, который не DOI и не ISBN, остаётся в поле, причина сказана словами", async () => {
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke: vi.fn() } };
  server.use(
    http.post("/api/v1/documents/add", () =>
      HttpResponse.json(
        { title: "No", status: 422, code: "identifier_invalid", detail: "identifier invalid" },
        { status: 422 },
      ),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.type(await screen.findByLabelText("DOI, ISBN"), "ветер");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Это не DOI и не ISBN.")).toBeInTheDocument();
  expect(screen.getByLabelText("DOI, ISBN")).toHaveValue("ветер");
});

test("приложение без команды выбора: «Обновите приложение.», поля пути нет", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const invoke = vi.fn().mockRejectedValue("Command pick_documents not found");
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Обновите приложение.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Добавить" })).toBeDisabled());
  expect(screen.queryByLabelText("Путь")).toBeNull();
  expect(asked).toEqual([]);
});

test("список: документы любого рода, фильтр, поиск и «Создать» для старых файлов (lit-17a)", async () => {
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  for (const name of ["Метеостанции", "СП 20.13330.2016 Нагрузки и воздействия", "Письмо о сроках поставки"])
    expect(await screen.findByText(name)).toBeInTheDocument();
  expect(screen.getByText("Без файла")).toBeInTheDocument();
  expect(screen.getByText("Записи: 14")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Не найдены" }));
  expect(await screen.findByText("Отчёт об испытаниях кронштейнов")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Метеостанции")).toBeNull());
  expect(screen.getByRole("button", { name: "Не найдены" })).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "Все" }));
  await user.type(screen.getByRole("searchbox", { name: "Поиск" }), "метео");
  await waitFor(() => expect(screen.queryByText("Письмо о сроках поставки")).toBeNull());
  expect(await screen.findByText("Метеостанции")).toBeInTheDocument();
  await user.clear(screen.getByRole("searchbox", { name: "Поиск" }));
  expect(await screen.findByText("Без карточки: 1")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Создать" }));
  await waitFor(() => expect(screen.queryByText(/Без карточки/)).toBeNull());
});

test("в поле «Путь» DOI заводит карточку без файла, без пути (lit-17a)", async () => {
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/documents/add", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ added: [], refused: [], cards: [CARD] });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.clear(await screen.findByLabelText("Путь"));
  await user.type(screen.getByLabelText("Путь"), "10.1234/wind.2020.1");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Добавлено: 1")).toBeInTheDocument();
  expect(asked).toEqual([{ identifier: "10.1234/wind.2020.1" }]);
});

test("выбор строк: «Верно» у черновика, «Снять», и строка уходит после «Удалить» (lit-17b)", async () => {
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.click(await screen.findByRole("checkbox", { name: "Каталог анкеров 2024" }));
  expect(screen.getByText("Выбран 1")).toBeInTheDocument();
  const bar = screen.getByRole("region", { name: "Выбран 1" });
  await user.click(within(bar).getByRole("button", { name: "Удалить" }));
  await user.click(within(bar).getAllByRole("button", { name: "Удалить" }).at(-1) as HTMLElement);
  await waitFor(() => expect(screen.queryByText("Каталог анкеров 2024")).toBeNull());
  expect(screen.queryByText(/^Выбран/)).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Метеостанции" }));
  await user.click(screen.getByRole("button", { name: "Снять" }));
  expect(screen.queryByText(/^Выбран/)).toBeNull();
});

test("на облачном сервере страницы документов нет: адрес ведёт к записям", async () => {
  mock([]);
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  const { router } = await renderWithApp(<DocumentsPage />);
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(screen.queryByRole("heading", { name: "Документы" })).not.toBeInTheDocument();
});
