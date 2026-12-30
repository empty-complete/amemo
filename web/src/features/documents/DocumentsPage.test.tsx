import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import session from "../../mocks/fixtures/session.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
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

function mock(asked: unknown[], rows: (typeof ROW)[] = []) {
  server.use(
    http.get("/api/v1/documents", () => HttpResponse.json({ items: rows, cursor: null, no_card: 0 })),
    http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [] })),
    http.get("/api/v1/documents/care", () => HttpResponse.json(care([]))),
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
  resetQueue();
  delete (window as { __TAURI__?: unknown }).__TAURI__;
  localStorage.clear();
});

const care = (lines: unknown[]) => ({
  lines,
  filters: { all: 3, removed: 0, copy: 0, drafts: 0, proposals: 0 },
  jobs: [],
  checked_at: null,
  due: false,
  partial: false,
});

test.each(["", "/care"])("failed documents%s keeps search and can be retried", async (part) => {
  mock([]);
  let calls = 0;
  server.use(
    http.get(`/api/v1/documents${part}`, () => {
      if (++calls === 1) return problem(500, "Unavailable");
      return HttpResponse.json(part ? care([]) : { items: [], cursor: null, no_card: 0 });
    }),
  );
  await renderWithApp(<DocumentsPage />);
  expect(await screen.findByText("Не удалось прочитать")).toBeInTheDocument();
  expect(screen.getByRole("searchbox")).toBeInTheDocument();
  expect(screen.queryByText("Файлы останутся на своём месте")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Файлы останутся на своём месте")).toBeInTheDocument();
});

test("dropping a list over Export keeps the choice of paths underneath Import", async () => {
  mock([]);
  const read = { format: "bibtex", encoding: "UTF-8", entries: 0, new: 0, known: 0, first: [] };
  const none = { ...read, files: 0, files_found: 0, unread: [], unread_count: 0 };
  server.use(http.post("*/api/v1/references/import/inspect", () => HttpResponse.json(none)));
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await screen.findByText("Файлы останутся на своём месте");
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Экспорт…" }));
  const exporting = await screen.findByRole("dialog", { name: "Экспорт" });
  const paths = within(exporting).getByRole("switch", { name: "Пути к файлам" });
  await user.click(paths);
  expect(paths).toBeChecked();
  const file = new File(["example"], "works.bib");
  fireEvent.drop(exporting, { dataTransfer: { types: ["Files"], files: [file] } });
  const importing = await screen.findByRole("dialog", { name: "Импорт" });
  expect(exporting).toBeInTheDocument();
  await user.click(within(importing).getByRole("button", { name: "Закрыть" }));
  expect(await screen.findByRole("dialog", { name: "Экспорт" })).toBe(exporting);
  expect(paths).toBeChecked();
});

test("one add menu opens a browser folder field only on request", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  expect(await screen.findByText("Файлы останутся на своём месте")).toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Папку…" }));
  const dialog = await screen.findByRole("dialog");
  const leave = holdLeaving();
  await user.type(await screen.findByLabelText("Путь"), "/docs/article.pdf{Enter}");
  expect(await screen.findByRole("link", { name: ROW.label })).toBeInTheDocument();
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  expect(asked).toEqual([{ paths: ["/docs/article.pdf"] }]);
  expect(screen.queryByText("На месте")).toBeNull();
});

test("the desktop file chooser sends only its ticket", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const invoke = vi.fn().mockResolvedValue(TICKET);
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await screen.findByText("Файлы останутся на своём месте");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Файлы…" }));
  expect(await screen.findByText(ROW.label)).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("pick_documents", { kind: "files" });
  expect(asked).toEqual([{ ticket: TICKET }]);
  expect(screen.queryByLabelText("Путь")).toBeNull();
});

test("приложение без команды выбора: «Обновите приложение.», поля пути нет", async () => {
  const asked: unknown[] = [];
  mock(asked);
  const invoke = vi.fn().mockRejectedValue("Command pick_documents not found");
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  await renderWithApp(
    <>
      <DocumentsPage />
      <UndoToasts />
    </>,
  );
  await screen.findByText("Файлы останутся на своём месте");
  await userEvent.click(screen.getByRole("button", { name: "Добавить" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Файлы…" }));
  expect(await screen.findByText("Обновите приложение.")).toBeVisible();
  expect(screen.queryByLabelText("Путь")).toBeNull();
  expect(asked).toEqual([]);
});

test("a busy catalogue can be retried without an offline warning", async () => {
  mock([]);
  const user = userEvent.setup();
  let asked = 0;
  server.use(
    http.post("/api/v1/documents/add", () =>
      ++asked === 1
        ? HttpResponse.json(
            { type: "about:blank", title: "busy", status: 503, code: "lookup_busy" },
            { status: 503, headers: { "content-type": "application/problem+json" } },
          )
        : HttpResponse.json({ added: [], refused: [], preview: { known: CARD, line: ROW.label } }),
    ),
  );
  await renderWithApp(<DocumentsPage />);
  await screen.findByText("Файлы останутся на своём месте");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "По ссылке, DOI или ISBN…" }));
  await user.type(await screen.findByLabelText("Ссылка, DOI или ISBN"), "10.1234/abc");
  await user.click(screen.getByRole("button", { name: "Найти" }));
  expect(await screen.findByText("Сервис занят")).toBeVisible();
  expect(screen.getByLabelText("Ссылка, DOI или ISBN")).toHaveAccessibleDescription("Сервис занят");
  expect(screen.queryByText("Найти работу можно только через сеть.")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("link", { name: "Открыть" })).toBeVisible();
});

test.each(["10.1234/abc", "978-0-00-000000-2"])("preview %s only on Find and never add twice", async (id) => {
  mock([]);
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/documents/add", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ added: [], refused: [], preview: { known: CARD, line: ROW.label } });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await screen.findByText("Файлы останутся на своём месте");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "По ссылке, DOI или ISBN…" }));
  await user.type(await screen.findByLabelText("Ссылка, DOI или ISBN"), id);
  expect(asked).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Найти" }));
  expect(await screen.findByRole("link", { name: "Открыть" })).toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "Уже есть" })).toHaveTextContent(ROW.label);
  expect(asked).toEqual([{ identifier: id, preview: true }]);
});

test("the lookup wheel stays in Find and a reference becomes a title with publication details", async () => {
  mock([]);
  const bib = {
    title: ROW.label,
    author: [{ family: "Ветров", given: "А." }],
    issued: { "date-parts": [[2023]] },
    "container-title": "Погода",
  };
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  server.use(
    http.post("/api/v1/documents/add", async () => {
      await wait;
      return HttpResponse.json({ added: [], refused: [], preview: { line: "[1] Ветров", bib } });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  await screen.findByText("Файлы останутся на своём месте");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "По ссылке, DOI или ISBN…" }));
  await user.type(await screen.findByLabelText("Ссылка, DOI или ISBN"), "10.1234/abc");
  const find = screen.getByRole("button", { name: "Найти" });
  await user.click(find);
  await waitFor(() => expect(find.querySelector(".setwheel")).toBeInTheDocument());
  release();
  expect(await screen.findByText(ROW.label)).toBeVisible();
  expect(screen.getByText("Ветров А. · 2023 · Погода")).toBeVisible();
  expect(screen.queryByText(/\[1\]/)).toBeNull();
  expect(screen.getByRole("button", { name: "Отмена" })).toHaveClass("button--outline");
});

test("the empty page has no care row, even after a check", async () => {
  mock([]);
  const result = { ...care([]), checked_at: "2026-12-26T10:00:00Z" };
  server.use(http.get("/api/v1/documents/care", () => HttpResponse.json(result)));
  const { container } = await renderWithApp(<DocumentsPage />);
  await screen.findByText("Файлы останутся на своём месте");
  expect(container.querySelector(".docs-care")).toBeNull();
});

test("a folder being read takes precedence over an earlier all clear", async () => {
  mock([], [ROW]);
  const result = { ...care([]), checked_at: "2026-12-26T10:00:00Z" };
  const job = {
    id: ID,
    kind: "folder",
    state: "running",
    total: 3,
    done: 1,
    failed: 0,
    started_at: "2026-12-26T10:00:00Z",
    stopped_at: null,
    finished_at: null,
  };
  server.use(
    http.get("/api/v1/documents/care", () => HttpResponse.json(result)),
    http.get("/api/v1/documents/jobs", () => HttpResponse.json({ items: [job] })),
  );
  await renderWithApp(<DocumentsPage />);
  await screen.findByText(ROW.label);
  expect(await screen.findByRole("button", { name: "Остановить" })).toBeVisible();
  expect(screen.queryByText(/Всё в порядке/)).toBeNull();
});

test.each(["Повторить", "Показать ещё 40"])("retry a failed next page with «%s»", async (word) => {
  mock([]);
  let next = 0;
  server.use(
    http.get("/api/v1/documents", ({ request }) => {
      if (!new URL(request.url).searchParams.has("cursor"))
        return HttpResponse.json({ items: [ROW], cursor: "next", no_card: 0 });
      if (!next++) return HttpResponse.error();
      const second = { ...ROW, id: TICKET, card: TICKET, label: "Погода" };
      return HttpResponse.json({ items: [second], cursor: null, no_card: 0 });
    }),
  );
  const { container } = await renderWithApp(<DocumentsPage />);
  const docs = within(container);
  await userEvent.click(await docs.findByRole("button", { name: "Показать ещё 40" }));
  const fault = await docs.findByText("Нет связи с amemo");
  expect(fault).toBeVisible();
  const first = docs.getByRole("link", { name: ROW.label });
  expect(first).toBeVisible();
  expect(container.querySelectorAll(".docs-row")).toHaveLength(1);
  const retry = docs.getByRole("button", { name: "Повторить" });
  const more = docs.getByRole("button", { name: "Показать ещё 40" });
  expect(more).toBeVisible();
  expect(first.compareDocumentPosition(fault)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  expect(first.compareDocumentPosition(retry)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  expect(first.compareDocumentPosition(more)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await userEvent.click(docs.getByRole("button", { name: word }));
  expect(await docs.findByRole("link", { name: "Погода" })).toBeVisible();
  expect(docs.getByRole("link", { name: ROW.label })).toBeVisible();
  expect(container.querySelectorAll(".docs-row")).toHaveLength(2);
  expect(docs.queryByText("Нет связи с amemo")).toBeNull();
  expect(docs.queryByRole("button", { name: "Показать ещё 40" })).toBeNull();
  expect(next).toBe(2);
});

test("Russian job results agree with the singular form, including counts ending in 21", () => {
  expect(i18n.t("docs.care.read", { count: 1, lng: "ru" })).toBe("Прочитан 1 скан");
  expect(i18n.t("docs.care.made", { count: 1, lng: "ru" })).toBe("Создана 1 карточка");
  expect(i18n.t("docs.page.removed_many_docs", { count: 21, lng: "ru" })).toMatch(/^Убран 21 документ/);
});

test("care folds after the first of three, excludes requests and focuses the safe choice", async () => {
  mock([], [ROW]);
  server.use(
    http.get("/api/v1/documents/care", () =>
      HttpResponse.json(
        care([
          { code: "requests", count: 1 },
          { code: "not_found", count: 2 },
          { code: "duplicates", count: 3 },
          { code: "extra", count: 5, copies: 4, texts: 1, bytes: 8000, protected: 2 },
        ]),
      ),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<DocumentsPage />);
  expect(await screen.findByText("2 файла не найдены")).toBeInTheDocument();
  expect(screen.queryByText("3 повтора")).toBeNull();
  expect(i18n.t("docs.care.more", { count: 5, lng: "en" })).toBe("5 more");
  await user.click(screen.getByRole("button", { name: /Ещё 2 дела/ }));
  expect(screen.getByText("3 повтора")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Убрать" }));
  expect(screen.getByRole("button", { name: "Отмена" })).toHaveFocus();
  expect(screen.getByText("Уберём 4 копии и старый текст")).toBeInTheDocument();
});

test("a copy saved from Zotero trash is not offered for deletion", async () => {
  mock([], [ROW]);
  const job = {
    id: ID,
    kind: "care_keep",
    state: "done",
    total: 1,
    done: 1,
    failed: 0,
    started_at: "2026-12-26T10:00:00Z",
    stopped_at: null,
    finished_at: "2026-12-26T10:05:00Z",
  };
  const status = { checked_at: null, partial: false, due: false, jobs: [{ ...job, result: {} }] };
  server.use(
    http.get("/api/v1/documents/care", () => HttpResponse.json(care([{ code: "zotero_trash", count: 1 }]))),
    http.post("/api/v1/documents/care/keep", () => HttpResponse.json(job)),
    http.get("/api/v1/documents/care/jobs", () => HttpResponse.json(status)),
  );
  await renderWithApp(
    <>
      <DocumentsPage />
      <UndoToasts />
    </>,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Хранить копию" }));
  expect(await screen.findByText("Копии останутся в amemo")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
});

test("shift selects a range and cited rows stay when the others are removed and restored", async () => {
  mock([]);
  const asks: unknown[] = [];
  const id = (n: number) => `0193b7c2-5e1a-7d40-9f2e-00000000000${n}`;
  const items = [1, 2, 3].map((n) => ({
    ...ROW,
    id: id(n),
    card: id(n),
    label: String(n),
    records: n === 2 ? 14 : 0,
  }));
  server.use(
    http.get("/api/v1/documents", () => HttpResponse.json({ items, cursor: null, no_card: 0 })),
    http.post("/api/v1/documents/remove", async ({ request }) => {
      asks.push(await request.json());
      if (asks.length === 1) return problem(409, "Cited", "", "document_cited");
      return HttpResponse.json({ removed: 2, kept: { files: 1, copies: 0, waiting: 0 } });
    }),
    http.post("/api/v1/documents/restore", async ({ request }) => {
      asks.push(await request.json());
      return HttpResponse.json({ restored: 2 });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <UndoToasts />
      <DocumentsPage />
    </>,
  );
  await user.click(await screen.findByRole("checkbox", { name: "1" }));
  const all = screen.getByRole("checkbox", { name: "Выбран 1" });
  expect(all.closest(".uicheck")).toHaveAttribute("data-indeterminate");
  fireEvent.click(screen.getByRole("checkbox", { name: "3" }), { shiftKey: true });
  expect(all).toBeChecked();
  expect(all.closest(".uicheck")).not.toHaveAttribute("data-indeterminate");
  const bar = screen.getByRole("region", { name: "Выбрано 3" });
  await user.click(within(bar).getByRole("button", { name: "Убрать из списка" }));
  expect(await screen.findByText("Убрано 2. На 1 ссылаются записи")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  const ids = [id(1), id(3)];
  await waitFor(() => expect(asks).toEqual([{ ids: [id(1), id(2), id(3)] }, { ids }, { ids }]));
  expect(screen.getAllByText("14 записей")).toHaveLength(1);
});

test("на облачном сервере страницы документов нет: адрес ведёт к записям", async () => {
  mock([]);
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  const { router } = await renderWithApp(<DocumentsPage />);
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(screen.queryByRole("heading", { name: "Документы" })).not.toBeInTheDocument();
});
