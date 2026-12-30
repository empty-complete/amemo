import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import Import from "./Import";

const file = new File(["example"], "works.bib");
const id = "0193b7c2-5e1a-7d40-9f2e-0000000000cc";
const common = { format: "bibtex", encoding: "UTF-8", known: 0, files: 0, unread: [], unread_count: 0 };
const preview = { ...common, first: [], files_found: 0 };
const added = { ...common, id, proposals: 0 };

function OpenImport() {
  const [open, setOpen] = useState(true);
  return (
    <>
      {open && <Import initial={file} onClose={() => setOpen(false)} />}
      <UndoToasts />
    </>
  );
}

afterEach(() => resetQueue());

test("an empty import cannot add a stale count of new cards", async () => {
  server.use(
    http.post("*/api/v1/references/import/inspect", () =>
      HttpResponse.json({ ...preview, entries: 0, new: 38 }),
    ),
  );
  const close = vi.fn();
  await renderWithApp(<Import initial={file} onClose={close} />);
  expect(await screen.findByText("Списка в нём нет")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Добавить/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Готово" }));
  expect(close).toHaveBeenCalledOnce();
});

test.each([5, 3])("one press adds cards and links %i of five files, with one undo", async (linked) => {
  const calls: string[] = [];
  server.use(
    http.post("*/api/v1/references/import/inspect", () =>
      HttpResponse.json({ ...preview, new: 12, entries: 12, files: 5, files_found: 5 }),
    ),
    http.post("*/api/v1/references/import", () => {
      calls.push("add");
      return HttpResponse.json({ ...added, added: 12, files: 5 });
    }),
    http.post(`*/api/v1/references/import/${id}/files`, () => {
      calls.push("files");
      return HttpResponse.json({ linked, count: 5, missing: 5 - linked });
    }),
    http.post(`*/api/v1/references/import/${id}/undo`, () => {
      calls.push("undo");
      return HttpResponse.json({ undone: 12, skipped: 0 });
    }),
  );
  await renderWithApp(<OpenImport />);
  expect(await screen.findByText("12 · файлов 5")).toBeVisible();
  expect(screen.getByText(file.name).closest(".setgroup__rows")).toHaveAttribute("data-dense");
  expect(calls).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Добавить 12" }));
  if (linked < 5) expect(await screen.findByText("Файлов привязано: 3 из 5")).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(calls).toEqual(["add", "files", "undo"]));
});

test.each([0, 3])("only new cards may be added (%i)", async (fresh) => {
  const asks: unknown[] = [];
  server.use(
    http.post("*/api/v1/references/import/inspect", () =>
      HttpResponse.json({ ...preview, new: fresh, entries: 2 + fresh, known: 2 }),
    ),
    http.post("*/api/v1/references/import", ({ request }) => {
      asks.push(new URL(request.url).searchParams.get("new_only"));
      return HttpResponse.json({ ...added, added: fresh });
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
