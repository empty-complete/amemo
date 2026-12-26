import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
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
