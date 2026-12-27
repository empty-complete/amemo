// lit-17b. The bar of chosen rows: П6.8 — «Удалить» only for rows «Без места», and in a mixed choice its question
// names their number; «Верно» only for drafts; «Убрать» asks first and names the records that stop it.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { expect, test, vi } from "vitest";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DocumentRow } from "./DocumentRow";
import { SelectionBar } from "./SelectionBar";
import type { DocumentRowData } from "./useDocuments";

const row = (n: number, more: Partial<DocumentRowData> = {}): DocumentRowData => ({
  id: `0193b7c2-5e1a-7d40-9f2e-${String(n).padStart(12, "0")}`,
  card: `0193b7c2-5e1a-7d40-9f2e-${String(n).padStart(12, "0")}`,
  object: null,
  version: null,
  label: `Документ ${n}`,
  name: null,
  type: "document",
  author: null,
  year: null,
  status: "checked",
  state: "in_place",
  kind: "file",
  size: null,
  pages: null,
  records: 0,
  proposals: 0,
  digest: null,
  ...more,
});

test("П6.8: «Удалить» нет без строк «Без места»; в смешанном выборе вопрос называет только их", async () => {
  const user = userEvent.setup();
  const view = await renderWithApp(<SelectionBar rows={[row(1), row(2)]} done={() => {}} clear={() => {}} />);
  expect(await screen.findByText("Выбрано 2")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Удалить" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Верно" })).toBeNull();
  view.unmount();
  const asked: string[] = [];
  server.use(
    http.delete("*/api/v1/documents/held/:digest", ({ params }) => {
      asked.push(String(params.digest));
      return HttpResponse.json({ deleted: 1 });
    }),
  );
  const done = vi.fn();
  const mixed = [
    row(1),
    row(2, { state: "no_place", digest: "a".repeat(64) }),
    row(3, { state: "no_place", digest: "b".repeat(64), status: "draft" }),
  ];
  await renderWithApp(<SelectionBar rows={mixed} done={done} clear={() => {}} />);
  expect(await screen.findByRole("button", { name: "Верно" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Удалить" }));
  expect(screen.getByText("Удалить 2 файла?")).toBeInTheDocument();
  const buttons = screen.getAllByRole("button", { name: "Удалить" });
  await user.click(buttons[buttons.length - 1] as HTMLElement);
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(asked).toEqual(["a".repeat(64), "b".repeat(64)]);
});

test("«Верно» не берёт облачную карточку: её статус ставит сервер; у строки значок облака", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/documents/status", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ checked: 1 });
    }),
  );
  const own = row(1, { status: "draft" });
  const cloud = row(2, { status: "draft", cloud: true });
  const done = vi.fn();
  const view = await renderWithApp(<SelectionBar rows={[own, cloud]} done={done} clear={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Верно" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(sent).toEqual([{ cards: [own.id] }]);
  view.unmount();
  const alone = await renderWithApp(<SelectionBar rows={[cloud]} done={done} clear={() => {}} />);
  expect(await screen.findByText("Выбран 1")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Верно" })).toBeNull();
  alone.unmount();
  await renderWithApp(<DocumentRow doc={cloud} />);
  expect(await screen.findByRole("img", { name: "В облачном кристалле" })).toBeInTheDocument();
});

test("«Убрать» спрашивает; отказ называет записи, и ничего не убрано", async () => {
  const user = userEvent.setup();
  const done = vi.fn();
  server.use(
    http.post("*/api/v1/documents/remove", () =>
      HttpResponse.json(
        { type: "about:blank", title: "cited", status: 409, code: "document_cited", records: 14 },
        { status: 409, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<SelectionBar rows={[row(1), row(2), row(3)]} done={done} clear={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Убрать" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("Убрать 3 документа?");
  expect(dialog).toHaveTextContent("Текст страниц забудется.");
  const buttons = screen.getAllByRole("button", { name: "Убрать" });
  await user.click(buttons[buttons.length - 1] as HTMLElement);
  expect(await screen.findByText("Записи: 14")).toBeInTheDocument();
  expect(done).not.toHaveBeenCalled();
});
