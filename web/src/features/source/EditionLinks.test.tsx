import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { EditionLinks } from "./EditionLinks";

const ID = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";
const TICKET = "0193b7c2-5e1a-7d40-9f2e-0000000000ff";

afterEach(() => {
  delete (window as { __TAURI__?: unknown }).__TAURI__;
});

test("в браузере «Показать в папке» нет", async () => {
  await renderWithApp(<EditionLinks id={ID} version={1} name="a.pdf" />);
  expect(await screen.findByText("Открыть файл")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Показать в папке" })).toBeNull();
});

test("в приложении «Показать в папке» отдаёт приложению только билет службы", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/documents/:id/reveal", async ({ request, params }) => {
      asked.push({ id: params.id, body: await request.json() });
      return HttpResponse.json({ ticket: TICKET });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<EditionLinks id={ID} version={2} name="a.pdf" />);
  await user.click(await screen.findByRole("button", { name: "Показать в папке" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("show_document", { ticket: TICKET }));
  expect(asked).toEqual([{ id: ID, body: { version: 2 } }]);
});

test("нет файла этой редакции в папке документов — так и сказано, открыть и сохранить копию можно по-прежнему", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  server.use(
    http.post("/api/v1/documents/:id/reveal", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "edition not in documents",
          status: 409,
          code: "edition_not_in_documents",
        },
        { status: 409, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<EditionLinks id={ID} version={2} name="a.pdf" />);
  await user.click(await screen.findByRole("button", { name: "Показать в папке" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Файла этой редакции нет в папке документов");
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Открыть файл" })).toBeInTheDocument();
  expect(screen.getByText("Сохранить копию")).toBeInTheDocument();
});
