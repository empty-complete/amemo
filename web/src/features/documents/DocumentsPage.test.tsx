import { useRouterState } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { openHistory } from "../../app/tabs/history";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DocumentsPage } from "./DocumentsPage";
import CheckFiles from "./more/check";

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

test("a document added while the first list is still on its way stands in the list", async () => {
  mock([]);
  let answer = () => {};
  const late = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let asked = 0;
  server.use(
    http.get("/api/v1/documents", async () => {
      asked += 1;
      if (asked > 1) return undefined;
      await late;
      return HttpResponse.json({ items: [], cursor: null, no_card: 0 });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await waitFor(() => expect(asked).toBe(1));
  await user.type(await screen.findByLabelText("Путь"), "C:\\Docs\\статья.pdf");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("Добавлено: 1")).toBeInTheDocument();
  answer();
  expect(await screen.findByRole("link", { name: "Ветер в городе" })).toBeInTheDocument();
});

test("файл, который меняется или не скачан, назван по имени", async () => {
  mock([]);
  server.use(
    http.post("/api/v1/documents/add", () =>
      HttpResponse.json({
        added: [
          { id: ID, version: 1, name: "статья.pdf", created: true, changing: true, pages: null, card: CARD },
        ],
        refused: [{ name: "обзор.pdf", code: "not_downloaded" }],
      }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.type(await screen.findByLabelText("Путь"), "C:\\Docs\\статья.pdf");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(await screen.findByText("статья.pdf: Меняется")).toBeInTheDocument();
  expect(screen.getByText("обзор.pdf: Файл не скачан. Сначала откройте его.")).toBeInTheDocument();
});

test("«Искали не везде.»: предел остановил поиск выбранного или брошенного файла", async () => {
  mock([]);
  let cut = false;
  server.use(
    http.post("/api/v1/documents/add", () => {
      const file = { id: ID, version: 1, name: "статья.pdf", created: true, changing: false, pages: 14 };
      const added = [{ ...file, card: CARD, state: "no_place", ...(cut ? { cut } : {}) }];
      return HttpResponse.json({ added, refused: [] });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  const file = new File(["%PDF-1.4"], "статья.pdf");
  await user.upload(await screen.findByLabelText("Выбрать", { selector: "input" }), file);
  expect(await screen.findByText("Добавлено: 1")).toBeInTheDocument();
  cut = true;
  const drop = { dataTransfer: { types: ["Files"], files: [file] } };
  fireEvent.drop(screen.getByRole("region", { name: "Документы" }), drop);
  const partly = "Добавлено: 1 · Искали не везде.";
  expect(await screen.findByText(partly)).toBeInTheDocument();
  await user.upload(screen.getByLabelText("Выбрать", { selector: "input" }), file);
  await waitFor(() => expect(screen.getAllByText(partly)).toHaveLength(2));
});

test("«Проверить файлы»: искали не везде — строка говорит это", async () => {
  let cut = false;
  server.use(
    http.post("/api/v1/documents/check", () =>
      HttpResponse.json({ not_found: 3, changed: 1, ...(cut ? { cut } : {}) }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<CheckFiles />);
  await user.click(await screen.findByRole("button", { name: "Проверить файлы" }));
  expect(await screen.findByText("Не найдено: 3 · Изменилось: 1")).toBeInTheDocument();
  cut = true;
  await user.click(screen.getByRole("button", { name: "Проверить файлы" }));
  expect(await screen.findByText("Не найдено: 3 · Изменилось: 1 · Искали не везде.")).toBeInTheDocument();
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
        {
          type: "about:blank",
          title: "No",
          status: 422,
          code: "identifier_invalid",
          detail: "identifier invalid",
        },
        { status: 422, headers: { "content-type": "application/problem+json" } },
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

function DocumentsOrDrafts() {
  const drafts = useRouterState({ select: (s) => s.location.pathname === "/drafts" });
  return drafts ? <h1>Другая страница</h1> : <DocumentsPage />;
}

test("«назад» возвращает «Документы» с тем же фильтром и словами", async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, "", "/records");
  const { router } = await renderWithApp(<DocumentsOrDrafts />, "/records", openHistory());
  await user.click(await screen.findByRole("button", { name: "Не найдены" }));
  await user.type(screen.getByRole("searchbox", { name: "Поиск" }), "отчёт");
  await act(() => router.history.push("/drafts"));
  await screen.findByRole("heading", { name: "Другая страница" });
  await act(() => router.history.back());
  expect(await screen.findByRole("searchbox", { name: "Поиск" })).toHaveValue("отчёт");
  expect(screen.getByRole("button", { name: "Не найдены" })).toHaveAttribute("aria-pressed", "true");
  expect(await screen.findByText("Отчёт об испытаниях кронштейнов")).toBeInTheDocument();
  router.history.destroy();
  sessionStorage.clear();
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

test("«Все» берёт и те строки фильтра, что ещё не показаны; предел виден", async () => {
  mock([]);
  let total = 620;
  const checked: string[][] = [];
  server.use(
    http.get("/api/v1/documents", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const start = Number(query.get("cursor") ?? 0);
      const end = Math.min(total, start + Number(query.get("limit") ?? 50));
      const items = Array.from({ length: end - start }, (_, i) => {
        const id = `0193b7c2-5e1a-7d40-9f2e-${String(start + i).padStart(12, "0")}`;
        return { ...ROW, id, card: id, label: `Документ ${start + i}` };
      });
      return HttpResponse.json({ items, cursor: end < total ? String(end) : null, no_card: 0 });
    }),
    http.post("/api/v1/documents/status", async ({ request }) => {
      checked.push(((await request.json()) as { cards: string[] }).cards);
      return HttpResponse.json({ checked: 1 });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.click(await screen.findByRole("checkbox", { name: "Документ 0" }));
  await user.click(screen.getByRole("checkbox", { name: "Все" }));
  expect(await screen.findByText("Выбрано 500")).toBeInTheDocument();
  expect(screen.getByText("Не больше 500.")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Все" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "Все" }));
  expect(screen.queryByText(/^Выбран/)).toBeNull();
  total = 120;
  await user.click(screen.getByRole("button", { name: "Черновики" }));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Документ 0" })).not.toBeChecked());
  await user.click(screen.getByRole("checkbox", { name: "Документ 0" }));
  await user.click(screen.getByRole("checkbox", { name: "Все" }));
  expect(await screen.findByText("Выбрано 120")).toBeInTheDocument();
  expect(screen.queryByText("Не больше 500.")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Верно" }));
  await waitFor(() => expect(checked.map((cards) => cards.length)).toEqual([120]));
});

test("«Не найдены»: шаг, что ничего не нашёл, идёт дальше сам", async () => {
  mock([]);
  const steps: (string | null)[] = [];
  server.use(
    http.get("/api/v1/documents", ({ request }) => {
      const query = new URL(request.url).searchParams;
      if (query.get("filter") !== "not_found")
        return HttpResponse.json({ items: [], cursor: null, no_card: 2 });
      steps.push(query.get("cursor"));
      return steps.length < 3
        ? HttpResponse.json({ items: [], cursor: `c${steps.length}`, no_card: steps.length === 1 ? 2 : null })
        : HttpResponse.json({ items: [{ ...ROW, state: "not_found" }], cursor: null, no_card: null });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await user.click(await screen.findByRole("button", { name: "Не найдены" }));
  expect(await screen.findByRole("link", { name: "Ветер в городе" })).toBeInTheDocument();
  expect(steps).toEqual([null, "c1", "c2"]);
  expect(screen.getByText("Без карточки: 2")).toBeInTheDocument();
});

test("на облачном сервере страницы документов нет: адрес ведёт к записям", async () => {
  mock([]);
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  const { router } = await renderWithApp(<DocumentsPage />);
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(screen.queryByRole("heading", { name: "Документы" })).not.toBeInTheDocument();
});
