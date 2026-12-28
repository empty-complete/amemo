// lit-17b. The bar of chosen rows: П6.8 — «Удалить» only for rows «Без места», and in a mixed choice its question
// names their number; «Верно» only for drafts; «Убрать» asks first and names the records that stop it.
import { screen, waitFor, within } from "@testing-library/react";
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

test.each([14, 12])("отказ удаления заменяет прежнее число записей (%i) одним ответом", async (records) => {
  server.use(
    http.delete("*/api/v1/documents/held/:digest", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 409, code: "records", count: 14 },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const doc = row(1, { state: "no_place", digest: "a".repeat(64), records });
  await renderWithApp(<DocumentRow doc={doc} />);
  expect(await screen.findByText(`Записи: ${records}`)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Удалить" }));
  await userEvent.click(screen.getByText("Удалить"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Записи: 14");
  expect(screen.getAllByText(/^Записи:/)).toHaveLength(1);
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
      return HttpResponse.json({ deleted: 1, left: 0 });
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

test("«Экспорт» и «Список» называют выбранные строки без карточки и не отправляют их", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  const apa = { id: "apa", origin: "shipped", name: "APA 7", name_en: "APA 7", updated: "2026-12-26" };
  const list = { style: "apa", sorts: true, cyrillic: false, order: "cited", language: "en", missing: [] };
  server.use(
    http.get("*/api/v1/references/files", () => HttpResponse.json({ items: [] })),
    http.post("*/api/v1/references/export", async ({ request }) => {
      sent.push(((await request.json()) as { source: unknown }).source);
      return HttpResponse.json({ text: "", name: "references.bib", mime: "application/x-bibtex", count: 1 });
    }),
    http.get("*/api/v1/references/styles", () =>
      HttpResponse.json({ styles: [{ ...apa, purpose: null, sorts: true, own_locale: false }], last: "apa" }),
    ),
    http.post("*/api/v1/references/list", async ({ request }) => {
      sent.push(((await request.json()) as { refs: unknown }).refs);
      return HttpResponse.json({ ...list, left: ["proc.pdf"], lines: [], text: "", html: "", latex: "" });
    }),
  );
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  const own = row(1);
  const file = row(2, { card: null, type: null, label: "old-notes.pdf" });
  const old = row(3, { type: null, label: "Старый отчёт" }); // an older document: a record without fields
  await renderWithApp(<SelectionBar rows={[own, file, old]} done={() => {}} clear={() => {}} />);
  await user.click(await screen.findByRole("button", { name: "Экспорт" }));
  const dialog = await screen.findByRole("dialog", { name: "Экспорт" });
  await user.click(within(dialog).getByRole("button", { name: "Сохранить файл" }));
  expect(await screen.findByText("Не вошли: old-notes.pdf, Старый отчёт")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  await user.click(await screen.findByRole("button", { name: "Список" }));
  expect(await screen.findByText("Не в списке: old-notes.pdf, Старый отчёт, proc.pdf")).toBeInTheDocument();
  expect(sent).toEqual([{ refs: [`atm:${own.card}`] }, [`atm:${own.card}`]]);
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
