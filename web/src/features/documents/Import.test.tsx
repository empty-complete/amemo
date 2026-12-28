import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { UndoToasts } from "../write/UndoToast";
import Import from "./Import";

const file = new File(["example"], "works.bib");

test("one press adds the new cards and links their files, with one undo", async () => {
  const calls: string[] = [];
  server.use(
    http.post("*/api/v1/references/import/inspect", () =>
      HttpResponse.json({ new: 12, entries: 12, known: 0, files_found: 5, unread_count: 0 }),
    ),
    http.post("*/api/v1/references/import", () => {
      calls.push("add");
      return HttpResponse.json({ id: "one", added: 12, files: 5, unread_count: 0 });
    }),
    http.post("*/api/v1/references/import/one/files", () => {
      calls.push("files");
      return HttpResponse.json({ linked: 5, count: 5, missing: 0 });
    }),
    http.post("*/api/v1/references/import/one/undo", () => {
      calls.push("undo");
      return HttpResponse.json({ undone: 12, skipped: 0 });
    }),
  );
  await renderWithApp(
    <>
      <Import initial={file} onClose={() => {}} />
      <UndoToasts />
    </>,
  );
  expect(await screen.findByText("12 · файлов 5")).toBeVisible();
  expect(calls).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Добавить 12" }));
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(calls).toEqual(["add", "files", "undo"]));
});

test.each([0, 3])("only new cards may be added (%i)", async (fresh) => {
  const asks: unknown[] = [];
  server.use(
    http.post("*/api/v1/references/import/inspect", () =>
      HttpResponse.json({ new: fresh, entries: 2 + fresh, known: 2, unread: [], unread_count: 0 }),
    ),
    http.post("*/api/v1/references/import", ({ request }) => {
      asks.push(new URL(request.url).searchParams.get("new_only"));
      return HttpResponse.json({ id: "one", added: fresh, unread_count: 0 });
    }),
  );
  const close = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(<Import initial={file} onClose={close} />);
  expect(await screen.findByText("Уже есть")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: fresh ? "Добавить 3" : "Готово" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(asks).toEqual(fresh ? ["1"] : []);
});
